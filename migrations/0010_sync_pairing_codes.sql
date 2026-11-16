-- One-time pairing codes for the first Windows Sync client.
-- Only a SHA-256 hash is stored; the plaintext code is returned once to the authenticated web client.

CREATE TABLE sync_pairing_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX idx_sync_pairing_codes_user_created
  ON sync_pairing_codes(user_id, created_at DESC);

CREATE INDEX idx_sync_pairing_codes_expiry
  ON sync_pairing_codes(expires_at)
  WHERE used_at IS NULL;
