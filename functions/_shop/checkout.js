import { matchesSession, hostedCheckoutUrl, sessionParams } from './stripe.js';
import { syncCmsSold } from './cms.js';
import { SLUG, UUID } from './http.js';

const HOLD_SECONDS = 45 * 60;
const MIN_CREATE_WINDOW = 31 * 60;
const CREATE_LEASE = 20;
const seconds = () => Math.floor(Date.now() / 1000);
const definiteRejection = (error) =>
  (error?.statusCode === 400 && error.type === 'StripeInvalidRequestError' && error.code !== 'idempotency_key_in_use') ||
  [401, 403].includes(error?.statusCode);

export function checkoutService({ store, stripe, config, now = seconds, cmsSync = syncCmsSold }) {
  async function sync(row) {
    if (!config.cms || row.cms_synced_at !== null) return;
    await cmsSync(config.cms, row.artwork);
    await store.markCmsSynced(row.id, now());
  }

  async function applySession(row, session, asyncFailed = false) {
    if (!matchesSession(row, session)) throw new Error('Checkout Session did not match the stored reservation');

    if (session.status === 'complete' && session.payment_status === 'paid') {
      const updated = await store.markPaid(row.id, session.id, now());
      const paid = updated ?? await store.byId(row.id);
      if (paid?.state !== 'paid' || paid.stripe_session_id !== session.id) {
        throw new Error('Payment arrived for a closed or mismatched reservation');
      }
      await sync(paid);
      return 'paid';
    }
    const failed = asyncFailed && session.status === 'complete' && session.payment_status === 'unpaid';
    if ((session.status === 'expired' && session.payment_status === 'unpaid') || failed) {
      const closed = await store.closeStripeSession(row.id, session.id);
      if (closed) return 'closed';
      return (await store.byId(row.id))?.state ?? 'closed';
    }
    return session.status === 'open' ? 'open' : 'pending';
  }

  async function webhook(type, session) {
    const id = session?.metadata?.stepone_reservation;
    if (!id) return; // Includes the separate Stripe Payment Link for giving.
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid checkout reservation identifier');
    const row = await store.byId(id);
    if (!row) throw new Error('Checkout reservation not found');
    if (type === 'checkout.session.expired' && session.status !== 'expired') {
      throw new Error('Unexpected status for an expired Session event');
    }
    await applySession(row, session, type === 'checkout.session.async_payment_failed');
  }

  async function recover(row) {
    if (row.stripe_session_id) return stripe.checkout.sessions.retrieve(row.stripe_session_id);
    if (!row.create_attempts) return null;
    // Recover a Session whose API response was lost before its ID could be stored.
    // A missing list match never proves that a payment could not have happened.
    let startingAfter;
    for (let page = 0; page < 3; page += 1) {
      const result = await stripe.checkout.sessions.list({
        created: { gte: row.created_at - 60, lte: row.expires_at },
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      const match = result.data.find((session) => session.client_reference_id === row.id);
      if (match) return match;
      if (!result.has_more || !result.data.length) break;
      startingAfter = result.data.at(-1).id;
    }
    return null;
  }

  async function existingSession(row, session) {
    const state = await applySession(row, session);
    if (state !== 'open') return { state };
    if (!row.stripe_session_id) {
      const attached = await store.attach(row.id, session.id);
      const current = attached ?? await store.byId(row.id);
      if (current?.state !== 'open' || current.stripe_session_id !== session.id) return { state: current?.state ?? 'pending' };
    }
    const url = hostedCheckoutUrl(session.url);
    if (!url) throw new Error('Stripe did not supply a hosted Checkout URL');
    return { state: 'open', url };
  }

  async function createFor(row) {
    const started = now();
    const leaseUntil = started + CREATE_LEASE;
    const lease = await store.leaseCreation(row.id, started, leaseUntil, started + MIN_CREATE_WINDOW);
    if (!lease) return { state: 'pending' };
    let session;
    try {
      session = await stripe.checkout.sessions.create(JSON.parse(lease.stripe_params), {
        idempotencyKey: 'stepone-artwork-' + lease.id,
      });
    } catch (error) {
      if (lease.create_attempts === 1 && definiteRejection(error)) {
        await store.closeRejectedFirstAttempt(lease.id, leaseUntil);
      }
      throw error;
    }
    return existingSession(lease, session);
  }

  async function start(artwork, token, item) {
    if (!SLUG.test(artwork) || !UUID.test(token) || !item) return { state: 'unavailable' };
    // One retry is enough after the previous Stripe Session is confirmed closed.
    for (let turn = 0; turn < 2; turn += 1) {
      let row = await store.active(artwork);
      if (!row) {
        const at = now();
        const id = crypto.randomUUID();
        const expiresAt = at + HOLD_SECONDS;
        row = await store.reserve({
          id, artwork, token, amount: item.amount, now: at, expiresAt,
          params: sessionParams(config, item, artwork, id, expiresAt),
        }) ?? await store.active(artwork);
      }
      if (!row) continue;
      if (row.state === 'paid') return { state: 'paid' };

      if (row.expires_at <= now()) {
        if (!row.create_attempts) {
          if (await store.closeUnstarted(row.id)) continue;
          return { state: 'pending' };
        }
        const session = await recover(row);
        if (!session) return { state: 'pending' };
        const state = await applySession(row, session);
        if (state === 'closed') continue;
        return { state: state === 'paid' ? 'paid' : 'pending' };
      }

      if (row.owner_token !== token) return { state: 'held' };
      const result = row.stripe_session_id
        ? await existingSession(row, await stripe.checkout.sessions.retrieve(row.stripe_session_id))
        : await createFor(row);
      if (result.state === 'closed') continue;
      return result;
    }
    return { state: 'pending' };
  }

  async function cancel(id, token) {
    const row = await store.byId(id);
    if (!row || row.owner_token !== token) return 'unavailable';
    if (row.state === 'paid' || row.state === 'closed') return row.state;
    if (!row.create_attempts && await store.closeUnstarted(row.id)) return 'closed';
    let session = await recover(row);
    if (!session) return 'pending';
    if (!matchesSession(row, session)) throw new Error('Cancel target did not match the stored reservation');
    if (session.status === 'open') {
      try {
        session = await stripe.checkout.sessions.expire(session.id, {}, { idempotencyKey: 'stepone-expire-' + row.id });
      } catch {
        // Checkout could have finished while we tried to expire it.
        session = await stripe.checkout.sessions.retrieve(session.id);
      }
    }
    return applySession(row, session);
  }

  return { start, cancel, webhook };
}
