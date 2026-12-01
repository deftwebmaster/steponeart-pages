import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import Stripe from 'stripe';
import { checkoutService } from '../functions/_shop/checkout.js';
import { soldFrontmatter, syncCmsSold } from '../functions/_shop/cms.js';
import { shopConfig } from '../functions/_shop/config.js';
import { checkoutStatus, donationLink, shopState, startCheckout, stripeWebhook } from '../functions/_shop/handlers.js';
import { inventory } from '../functions/_shop/inventory.js';

const migration = readFileSync(new URL('../migrations/0001_checkout.sql', import.meta.url), 'utf8');
const origin = 'https://payments-preview.example';
const webhookSecret = 'whsec_samplefixtureonly';
const artwork = 'ember-and-indigo';
const item = { title: 'Ember and Indigo', amount: 6500, image: '/assets/ember.jpg' };

function database(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(migration);
  t.after(() => db.close());
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async () => statement.get(...values) ?? null,
            all: async () => ({ results: statement.all(...values) }),
            run: async () => statement.run(...values),
          };
        },
      };
    },
  };
}

function makeSession(params, id = 'cs_test_art1') {
  const amount = params.line_items[0].price_data.unit_amount;
  return {
    id, object: 'checkout.session', mode: 'payment', livemode: false, payment_link: null,
    url: 'https://checkout.stripe.com/c/pay/' + id, status: 'open', payment_status: 'unpaid',
    client_reference_id: params.client_reference_id, metadata: params.metadata,
    amount_total: amount, amount_subtotal: amount, currency: 'usd',
  };
}

function fixture(t, { cms = null, cmsSync } = {}) {
  const db = database(t);
  const store = inventory(db, 'test');
  const config = { origin, imageOrigin: origin, cms };
  const sessions = new Map();
  const calls = [];
  let time = 10000;
  const clock = { advance: (seconds) => { time += seconds; } };
  const stripe = {
    checkout: {
      sessions: {
        create: async (params, opts) => {
          calls.push({ params, opts });
          if (!sessions.has(opts.idempotencyKey)) {
            sessions.set(opts.idempotencyKey, makeSession(params, 'cs_test_art' + (sessions.size + 1)));
          }
          return sessions.get(opts.idempotencyKey);
        },
        retrieve: async (id) => [...sessions.values()].find((session) => session.id === id),
        list: async () => ({ data: [...sessions.values()], has_more: false }),
        expire: async (id) => {
          const session = await stripe.checkout.sessions.retrieve(id);
          if (session.status !== 'open') throw new Error('Session no longer open');
          session.status = 'expired';
          return session;
        },
      },
    },
  };
  const service = checkoutService({ store, stripe, config, now: () => time, cmsSync });
  return { db, store, service, sessions, calls, stripe, clock };
}

test('concurrent buyers create one Session; its owner resumes at the stored price', async (t) => {
  const { service, calls, store } = fixture(t);
  const tokens = [crypto.randomUUID(), crypto.randomUUID()];
  const results = await Promise.all(tokens.map((token) => service.start(artwork, token, item)));
  assert.deepEqual(results.map(({ state }) => state).sort(), ['held', 'open']);
  assert.equal(calls.length, 1);
  const row = await store.active(artwork);
  const { params, opts } = calls[0];
  assert.equal(opts.idempotencyKey, 'stepone-artwork-' + row.id);
  assert.equal(params.line_items.length, 1);
  assert.equal(params.line_items[0].quantity, 1);
  assert.deepEqual(params.line_items[0].price_data, {
    currency: 'usd', unit_amount: 6500, product_data: { name: item.title, images: [origin + item.image] },
  });
  assert.match(params.cancel_url, /artwork=ember-and-indigo&reservation=/);
  assert.match(params.success_url, /session_id=\{CHECKOUT_SESSION_ID\}/);
  assert.equal(row.expires_at - row.created_at, 45 * 60);
  assert.equal((await service.start(artwork, row.owner_token, { ...item, amount: 8000 })).url, results.find((r) => r.url).url);
  assert.equal(calls.length, 1);
});

test('only the reservation owner can cancel; a confirmed expiration permits a new Session', async (t) => {
  const { service, store, sessions } = fixture(t);
  const owner = crypto.randomUUID();
  await service.start(artwork, owner, item);
  const row = await store.active(artwork);
  assert.equal(await service.cancel(row.id, crypto.randomUUID()), 'unavailable');
  assert.equal((await store.active(artwork)).state, 'open');
  assert.equal(await service.cancel(row.id, owner), 'closed');
  assert.equal(await service.cancel(row.id, owner), 'closed');
  assert.equal((await service.start(artwork, crypto.randomUUID(), item)).state, 'open');
  assert.equal(sessions.size, 2);
});

test('a local deadline never frees a payable Session; the next buyer can recover a Stripe expiration', async (t) => {
  const { service, store, clock, sessions } = fixture(t);
  await service.start(artwork, crypto.randomUUID(), item);
  clock.advance(45 * 60 + 1);
  assert.equal((await service.start(artwork, crypto.randomUUID(), item)).state, 'pending');
  assert.equal((await store.active(artwork)).state, 'open');
  sessions.values().next().value.status = 'expired';
  assert.equal((await service.start(artwork, crypto.randomUUID(), item)).state, 'open');
  assert.equal(sessions.size, 2);
});

test('a lost Stripe create response is retried with the same key and exact parameters', async (t) => {
  const { service, store, clock, stripe, calls, sessions } = fixture(t);
  const create = stripe.checkout.sessions.create;
  stripe.checkout.sessions.create = async (...args) => {
    await create(...args);
    throw new Error('socket closed after Stripe accepted the request');
  };
  const token = crypto.randomUUID();
  await assert.rejects(service.start(artwork, token, item), /socket closed/);
  const row = await store.active(artwork);
  assert.equal(row.state, 'creating');
  assert.equal(row.stripe_session_id, null);
  assert.equal((await service.start(artwork, token, item)).state, 'pending');
  stripe.checkout.sessions.create = create;
  clock.advance(21);
  assert.equal((await service.start(artwork, token, { ...item, amount: 8000 })).state, 'open');
  assert.equal(sessions.size, 1);
  assert.deepEqual(calls[0], calls[1]);
});

test('an unknown create outcome stays held without positive Stripe evidence', async (t) => {
  const { service, stripe, store, clock } = fixture(t);
  stripe.checkout.sessions.create = async () => { throw new Error('timeout'); };
  await assert.rejects(service.start(artwork, crypto.randomUUID(), item), /timeout/);
  clock.advance(45 * 60 + 1);
  assert.equal((await service.start(artwork, crypto.randomUUID(), item)).state, 'pending');
  assert.equal((await store.active(artwork)).state, 'creating');
});

test('a definitive rejection of the first creation releases the hold', async (t) => {
  const { service, stripe, store } = fixture(t);
  stripe.checkout.sessions.create = async () => {
    throw Object.assign(new Error('invalid parameter'), { type: 'StripeInvalidRequestError', statusCode: 400 });
  };
  await assert.rejects(service.start(artwork, crypto.randomUUID(), item), /invalid parameter/);
  assert.equal(await store.active(artwork), null);
});

test('payment wins a cancellation race and duplicate or stale events never reopen sold stock', async (t) => {
  let syncs = 0;
  const { service, sessions, store, stripe } = fixture(t, {
    cms: { branch: 'test-payments' }, cmsSync: async () => { syncs += 1; },
  });
  const owner = crypto.randomUUID();
  await service.start(artwork, owner, item);
  const row = await store.active(artwork);
  const session = sessions.values().next().value;
  stripe.checkout.sessions.expire = async () => {
    Object.assign(session, { status: 'complete', payment_status: 'paid' });
    throw new Error('Stripe declined to expire a completed Session');
  };
  assert.equal(await service.cancel(row.id, owner), 'paid');
  await service.webhook('checkout.session.completed', session);
  await service.webhook('checkout.session.expired', { ...session, status: 'expired', payment_status: 'unpaid' });
  assert.equal(syncs, 1);
  assert.equal((await store.active(artwork)).state, 'paid');
  assert.equal((await service.start(artwork, crypto.randomUUID(), item)).state, 'paid');
});

test('unpaid, wrong amounts and unrelated Payment Links cannot mark an artwork sold', async (t) => {
  const { service, store, sessions } = fixture(t);
  await service.start(artwork, crypto.randomUUID(), item);
  const session = sessions.values().next().value;
  await service.webhook('checkout.session.completed', { ...session, status: 'complete' });
  assert.equal((await store.active(artwork)).state, 'open');
  await assert.rejects(service.webhook('checkout.session.completed', {
    ...session, status: 'complete', payment_status: 'paid', amount_total: 1,
  }), /did not match/);
  await service.webhook('checkout.session.completed', {
    ...session, status: 'complete', payment_status: 'paid', metadata: {}, payment_link: 'plink_donation',
  });
  assert.equal((await store.active(artwork)).state, 'open');
  await service.webhook('checkout.session.async_payment_failed', { ...session, status: 'complete' });
  assert.equal(await store.active(artwork), null);
});

test('a CMS outage leaves the item sold and a later delivery retries write-back', async (t) => {
  let syncs = 0;
  const { service, sessions, store } = fixture(t, {
    cms: { branch: 'test-payments' },
    cmsSync: async () => { if (++syncs === 1) throw new Error('GitHub unavailable'); },
  });
  await service.start(artwork, crypto.randomUUID(), item);
  const session = { ...sessions.values().next().value, status: 'complete', payment_status: 'paid' };
  await assert.rejects(service.webhook('checkout.session.completed', session), /GitHub unavailable/);
  assert.equal((await store.active(artwork)).state, 'paid');
  await service.webhook('checkout.session.completed', session);
  assert.notEqual((await store.active(artwork)).cms_synced_at, null);
  assert.equal(syncs, 2);
});

function envFor(t) {
  return {
    STRIPE_MODE: 'test', CHECKOUT_ORIGIN: origin, CHECKOUT_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_FixtureOnly', STRIPE_WEBHOOK_SECRET: webhookSecret,
    INVENTORY: database(t),
  };
}

test('HTTP checkout takes price only from its bound artifact and rejects cross-origin posts', async (t) => {
  const env = envFor(t);
  env.ASSETS = {
    fetch: async (url) => {
      assert.equal(url.href, origin + '/checkout-catalog.json');
      return Response.json({ [artwork]: item });
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://api.stripe.com/v1/checkout/sessions');
    const body = new URLSearchParams(options.body);
    assert.equal(body.get('line_items[0][price_data][unit_amount]'), '6500');
    assert.equal(body.get('line_items[0][quantity]'), '1');
    assert.equal(body.get('allowed_payment_method_types[0]'), 'card');
    assert.equal(body.has('payment_method_types[0]'), false);
    const id = body.get('client_reference_id');
    return Response.json(makeSession({
      client_reference_id: id, metadata: { stepone_reservation: id, stepone_artwork: artwork },
      line_items: [{ price_data: { unit_amount: item.amount } }],
    }));
  });
  const params = { artwork, token: crypto.randomUUID(), price: 1, amount: 1, currency: 'eur' };
  const post = (from, body) => startCheckout({
    env, request: new Request(origin + '/api/checkout', {
      method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  });
  assert.equal((await post('https://other.example', params)).status, 400);
  assert.equal((await post(origin, { ...params, artwork: 'bearded-portrait' })).status, 404);
  const buy = await post(origin, params);
  assert.equal(buy.status, 200);
  assert.equal((await buy.json()).state, 'open');
});

test('real Stripe signature verification rejects tampering and exposes confirmation only after payment', async (t) => {
  const { db, store, service, sessions } = fixture(t);
  const env = { ...envFor(t), INVENTORY: db, CHECKOUT_ENABLED: 'false' };
  await service.start(artwork, crypto.randomUUID(), item);
  const session = { ...sessions.values().next().value, status: 'complete', payment_status: 'paid' };
  const payload = JSON.stringify({
    id: 'evt_testfixture', livemode: false, type: 'checkout.session.completed', data: { object: session },
  });
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
  const webhook = (body, signature) => stripeWebhook({
    env, request: new Request(origin + '/api/stripe-webhook', {
      method: 'POST', headers: { 'Stripe-Signature': signature }, body,
    }),
  });
  const status = async () => (await checkoutStatus({
    env, request: new Request(origin + '/api/checkout/status?session_id=' + session.id),
  })).json();
  assert.equal((await status()).state, 'pending');
  assert.equal((await webhook(payload + ' ', header)).status, 400);
  const stale = Stripe.webhooks.generateTestHeaderString({
    payload, secret: webhookSecret, timestamp: Math.floor(Date.now() / 1000) - 900,
  });
  assert.equal((await webhook(payload, stale)).status, 400);
  assert.equal((await status()).state, 'pending');
  assert.equal((await webhook(payload, header)).status, 200);
  assert.equal((await webhook(payload, header)).status, 200);
  assert.deepEqual(await status(), { state: 'paid', test: true });
  assert.deepEqual(await (await shopState({ env, request: new Request(origin + '/api/shop') })).json(), {
    checkout: false, donations: false, test: true, items: { [artwork]: 'sold' },
  });
  assert.equal((await store.active(artwork)).state, 'paid');
});

test('payments are off by default; mode gates protect the production host and donation URL', (t) => {
  const env = envFor(t);
  const request = new Request(origin + '/api/shop');
  assert.equal(shopConfig({}, request).checkoutEnabled, false);
  assert.equal(shopConfig({ ...env, CMS_GITHUB_TOKEN: 'fixture', CMS_SYNC_BRANCH: 'main' }, request).cms, null);
  const production = 'https://steponeart24.com';
  assert.equal(shopConfig({ ...env, CHECKOUT_ORIGIN: production }, new Request(production)).checkoutEnabled, false);
  assert.equal(shopConfig({ ...env, STRIPE_MODE: 'live' }, request).checkoutEnabled, false);
  const stripeLink = 'https://buy.stripe.com/test_fixture';
  assert.equal(donationLink({ env: { ...env, DONATIONS_ENABLED: 'true', STRIPE_DONATION_LINK: stripeLink }, request }).headers.get('Location'), stripeLink);
  for (const link of ['https://buy.stripe.com/fixture', 'https://buy.stripe.com.evil.example/test_fixture']) {
    assert.equal(donationLink({ env: { ...env, DONATIONS_ENABLED: 'true', STRIPE_DONATION_LINK: link }, request }).status, 404);
  }
});

test('CMS synchronization preserves prose and concurrent editor changes using the latest GitHub SHA', async () => {
  const original = "---\r\ntitle: 'L’été'\r\navailability: 'Available' # comment\r\n---\r\navailability: Available\r\n";
  const sold = original.replace("'Available'", 'Sold');
  assert.equal(soldFrontmatter(original), sold);
  assert.equal(soldFrontmatter(sold), sold);
  assert.equal(soldFrontmatter('---\ntitle: Old\n---\n'), '---\ntitle: Old\navailability: Sold\n---\n');
  const edited = original.replace('L’été', 'A new title');
  let reads = 0;
  const writes = [];
  await syncCmsSold({ token: 'fixture', branch: 'test-payments' }, artwork, async (url, options) => {
    assert.match(url, /\/ember-and-indigo\.md/);
    if (options.method === 'PUT') {
      writes.push(JSON.parse(options.body));
      return new Response(null, { status: writes.length === 1 ? 409 : 200 });
    }
    assert.match(url, /\?ref=test-payments$/);
    reads += 1;
    return Response.json({
      type: 'file', encoding: 'base64', sha: 'sha' + reads,
      content: Buffer.from(reads === 1 ? original : edited).toString('base64'),
    });
  });
  assert.deepEqual(writes.map(({ sha, branch }) => [sha, branch]), [['sha1', 'test-payments'], ['sha2', 'test-payments']]);
  assert.equal(Buffer.from(writes[1].content, 'base64').toString(), soldFrontmatter(edited));
});
