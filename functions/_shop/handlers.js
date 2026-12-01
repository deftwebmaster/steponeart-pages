import { checkoutService } from './checkout.js';
import { shopConfig } from './config.js';
import { json, readText, redirect, sameOriginJson, SESSION_ID, SLUG, UUID } from './http.js';
import { inventory } from './inventory.js';
import { stripeClient, verifyEvent } from './stripe.js';

const SESSION_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.expired',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
]);

const isStringMatch = (value, pattern, max = 200) =>
  typeof value === 'string' && value.length <= max && pattern.test(value);

function logFailure(operation, error) {
  // Errors from payment and CMS providers can contain request data.
  console.error(JSON.stringify({
    operation, name: error?.name ?? 'Error', status: error?.statusCode ?? null,
    code: error?.code ?? null, requestId: error?.requestId ?? null,
  }));
}

async function catalogItem(context, artwork) {
  const asset = await context.env.ASSETS.fetch(new URL('/checkout-catalog.json', context.request.url));
  if (!asset.ok) throw new Error('Checkout catalog is unavailable');
  const catalog = await asset.json();
  if (!Object.hasOwn(catalog, artwork)) return null;
  const item = catalog[artwork];
  if (!isStringMatch(item.title, /\S/, 120) || !Number.isInteger(item.amount) ||
      item.amount < 50 || item.amount > 99999999 ||
      !isStringMatch(item.image, /^\/assets\/[A-Za-z0-9_.-]+\.jpe?g$/i)) {
    throw new Error('Invalid entry in checkout catalog');
  }
  return item;
}

function service(context, config, stripe = stripeClient(config.key)) {
  return checkoutService({ store: inventory(context.env.INVENTORY, config.mode), stripe, config });
}

export async function shopState(context) {
  const config = shopConfig(context.env, context.request);
  const settings = {
    checkout: config.checkoutEnabled,
    donations: Boolean(config.donationUrl),
    test: config.onOrigin && !config.live,
  };
  if (!config.onOrigin || !context.env.INVENTORY) return json({ ...settings, items: {} });
  try {
    const rows = await inventory(context.env.INVENTORY, config.mode).statuses();
    const now = Math.floor(Date.now() / 1000);
    const items = Object.fromEntries(rows.map((row) => [
      row.artwork, row.state === 'paid' ? 'sold' : row.expires_at <= now ? 'checking' : 'reserved',
    ]));
    return json({ ...settings, items });
  } catch (error) {
    logFailure('shop-state', error);
    return json({ ...settings, error: 'temporary' }, 503);
  }
}

export async function startCheckout(context) {
  const config = shopConfig(context.env, context.request);
  if (!config.checkoutEnabled) return json({ state: 'offline' }, 503);
  const input = await sameOriginJson(context.request, config.origin);
  if (!input || !isStringMatch(input.artwork, SLUG, 120) || !isStringMatch(input.token, UUID)) {
    return json({ state: 'invalid' }, 400);
  }
  try {
    const item = await catalogItem(context, input.artwork);
    const result = await service(context, config).start(input.artwork, input.token, item);
    return json(result, result.state === 'open' ? 200 : result.state === 'unavailable' ? 404 : 409);
  } catch (error) {
    logFailure('start-checkout', error);
    return json({ state: 'temporary' }, 503);
  }
}

export async function cancelCheckout(context) {
  const config = shopConfig(context.env, context.request);
  if (!config.stripeReady) return json({ state: 'offline' }, 503);
  const input = await sameOriginJson(context.request, config.origin);
  if (!input || !isStringMatch(input.reservation, UUID) || !isStringMatch(input.token, UUID)) {
    return json({ state: 'invalid' }, 400);
  }
  try {
    return json({ state: await service(context, config).cancel(input.reservation, input.token) });
  } catch (error) {
    logFailure('cancel-checkout', error);
    return json({ state: 'temporary' }, 503);
  }
}

export async function checkoutStatus(context) {
  const config = shopConfig(context.env, context.request);
  if (!config.stripeReady) return json({ state: 'offline' }, 503);
  const id = new URL(context.request.url).searchParams.get('session_id');
  if (!isStringMatch(id, SESSION_ID) || !id.startsWith('cs_' + config.mode + '_')) {
    return json({ state: 'invalid' }, 400);
  }
  try {
    const row = await inventory(context.env.INVENTORY, config.mode).bySession(id);
    const state = row?.state === 'paid' ? 'paid' : row?.state === 'closed' ? 'closed' : 'pending';
    return json({ state, test: !config.live });
  } catch (error) {
    logFailure('checkout-status', error);
    return json({ state: 'temporary' }, 503);
  }
}

export async function stripeWebhook(context) {
  const config = shopConfig(context.env, context.request);
  if (!config.stripeReady) return json({ error: 'offline' }, 503);
  const signature = context.request.headers.get('Stripe-Signature');
  if (!signature || signature.length > 4096) return json({ error: 'invalid signature' }, 400);
  const stripe = stripeClient(config.key);
  let event;
  try {
    const body = await readText(context.request, 512 * 1024);
    if (body === null) return json({ error: 'invalid body' }, 400);
    event = await verifyEvent(stripe, body, signature, config.webhookSecret);
  } catch {
    return json({ error: 'invalid signature' }, 400);
  }
  if (event.livemode !== config.live) return json({ error: 'incorrect Stripe mode' }, 400);
  if (SESSION_EVENTS.has(event.type)) {
    try {
      await service(context, config, stripe).webhook(event.type, event.data.object);
    } catch (error) {
      logFailure('stripe-webhook-' + event.type, error);
      return json({ error: 'processing failed' }, 500);
    }
  }
  return json({ received: true });
}

export function donationLink(context) {
  const { donationUrl } = shopConfig(context.env, context.request);
  return donationUrl ? redirect(donationUrl) : json({ error: 'donations unavailable' }, 404);
}
