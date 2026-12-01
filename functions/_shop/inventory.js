const ACTIVE = "state IN ('creating', 'open', 'paid')";

export function inventory(db, mode) {
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();

  return {
    async active(artwork) {
      return first('SELECT * FROM checkout_attempts WHERE mode = ? AND artwork = ? AND ' + ACTIVE, mode, artwork);
    },
    async statuses() {
      const { results } = await db.prepare(
        'SELECT artwork, state, expires_at FROM checkout_attempts WHERE mode = ? AND ' + ACTIVE,
      ).bind(mode).all();
      return results;
    },
    async byId(id) {
      return first('SELECT * FROM checkout_attempts WHERE mode = ? AND id = ?', mode, id);
    },
    async bySession(sessionId) {
      return first(
        'SELECT artwork, state FROM checkout_attempts WHERE mode = ? AND stripe_session_id = ?',
        mode, sessionId,
      );
    },
    async reserve({ id, artwork, token, amount, params, now, expiresAt }) {
      return first(
        'INSERT INTO checkout_attempts (id, mode, artwork, owner_token, amount_cents, stripe_params, created_at, expires_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *',
        id, mode, artwork, token, amount, JSON.stringify(params), now, expiresAt,
      );
    },
    async leaseCreation(id, now, leaseUntil, cutoff) {
      return first(
        "UPDATE checkout_attempts SET lease_until = ?, create_attempts = create_attempts + 1 " +
        "WHERE id = ? AND mode = ? AND state = 'creating' AND lease_until <= ? AND expires_at >= ? RETURNING *",
        leaseUntil, id, mode, now, cutoff,
      );
    },
    async attach(id, sessionId) {
      return first(
        "UPDATE checkout_attempts SET state = 'open', stripe_session_id = ?, lease_until = 0 " +
        "WHERE id = ? AND mode = ? AND state = 'creating' AND stripe_session_id IS NULL RETURNING *",
        sessionId, id, mode,
      );
    },
    async closeUnstarted(id) {
      return first(
        "UPDATE checkout_attempts SET state = 'closed' WHERE id = ? AND mode = ? " +
        "AND state = 'creating' AND create_attempts = 0 RETURNING *",
        id, mode,
      );
    },
    async closeRejectedFirstAttempt(id, leaseUntil) {
      return first(
        "UPDATE checkout_attempts SET state = 'closed' WHERE id = ? AND mode = ? " +
        "AND state = 'creating' AND create_attempts = 1 AND lease_until = ? RETURNING *",
        id, mode, leaseUntil,
      );
    },
    async closeStripeSession(id, sessionId) {
      return first(
        "UPDATE checkout_attempts SET state = 'closed', stripe_session_id = ? WHERE id = ? AND mode = ? " +
        "AND state IN ('creating', 'open') AND (stripe_session_id IS NULL OR stripe_session_id = ?) RETURNING *",
        sessionId, id, mode, sessionId,
      );
    },
    async markPaid(id, sessionId, now) {
      return first(
        "UPDATE checkout_attempts SET state = 'paid', stripe_session_id = ?, paid_at = ? WHERE id = ? AND mode = ? " +
        "AND state IN ('creating', 'open') AND (stripe_session_id IS NULL OR stripe_session_id = ?) RETURNING *",
        sessionId, now, id, mode, sessionId,
      );
    },
    async markCmsSynced(id, now) {
      await db.prepare(
        "UPDATE checkout_attempts SET cms_synced_at = ? WHERE id = ? AND mode = ? AND state = 'paid'",
      ).bind(now, id, mode).run();
    },
  };
}
