-- 0012_writer_tokens.sql — bearer token persistence for the apps/writer HTTP
-- boundary (FR-008 / D-003). Only SHA-256 digests of tokens are stored
-- (NFR-004); the plaintext is returned exactly once at mint time and never
-- persisted. Additive only: no DROP, no ALTER on existing tables.
CREATE TABLE writer_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  sha256_prefix TEXT(8) NOT NULL,
  store_ids_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT NULL
);
-- Lookup path for authentication: index on the 8-hex-char prefix narrows the
-- candidate set before the constant-time full-hash compare (D-003).
CREATE INDEX idx_writer_tokens_prefix ON writer_tokens(sha256_prefix);
