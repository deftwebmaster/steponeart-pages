import Stripe from 'stripe';
import { SESSION_ID } from './http.js';

export function stripeClient(key) {
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 0,
    timeout: 8000,
  });
}

export function verifyEvent(stripe, body, signature, secret) {
  return stripe.webhooks.constructEventAsync(body, signature, secret, undefined, Stripe.createSubtleCryptoProvider());
}

export function sessionParams(config, item, artwork, id, expiresAt) {
  const cancel = new URL('/checkout/cancel/', config.origin);
  cancel.search = new URLSearchParams({ artwork, reservation: id }).toString();
  return {
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    adaptive_pricing: { enabled: false },
    automatic_tax: { enabled: false },
    client_reference_id: id,
    metadata: { stepone_artwork: artwork, stepone_reservation: id },
    payment_intent_data: { metadata: { stepone_artwork: artwork, stepone_reservation: id } },
    success_url: config.origin + '/checkout/success/?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: cancel.href,
    expires_at: expiresAt,
    custom_text: {
      submit: { message: 'Dallas pickup. John will email you to arrange a time after payment.' },
    },
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: item.amount,
        product_data: { name: item.title, images: [new URL(item.image, config.imageOrigin).href] },
      },
    }],
  };
}

export function matchesSession(row, session) {
  return session?.object === 'checkout.session' && SESSION_ID.test(session.id) &&
    session.id.startsWith('cs_' + row.mode + '_') && session.livemode === (row.mode === 'live') &&
    session.mode === 'payment' && !session.payment_link && session.client_reference_id === row.id &&
    session.metadata?.stepone_reservation === row.id && session.metadata?.stepone_artwork === row.artwork &&
    session.currency === 'usd' && session.amount_subtotal === row.amount_cents &&
    session.amount_total === row.amount_cents &&
    (!row.stripe_session_id || row.stripe_session_id === session.id);
}

export function hostedCheckoutUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin === 'https://checkout.stripe.com' && !url.username && !url.password) return url.href;
  } catch {
    // No usable Stripe Checkout URL.
  }
  return null;
}
