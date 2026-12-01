CREATE TABLE checkout_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  artwork TEXT NOT NULL,
  owner_token TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'creating' CHECK (state IN ('creating', 'open', 'paid', 'closed')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 50 AND 99999999),
  stripe_params TEXT NOT NULL,
  stripe_session_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  create_attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER,
  cms_synced_at INTEGER
);

-- The same index arbitrates concurrent holds and permanently protects sold pieces.
CREATE UNIQUE INDEX checkout_one_active_per_piece
  ON checkout_attempts (mode, artwork) WHERE state IN ('creating', 'open', 'paid');
