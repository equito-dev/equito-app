-- Prepaid API keys funded by USDC deposits on Elysium (POST /v1/keys). The balance never expires and is not refunded:
-- it is used until empty.

-- One key per depositing wallet. Only the SHA-256 of the key is stored, so a database leak gives no working key.
CREATE TABLE IF NOT EXISTS api_keys (
  key_hash    TEXT PRIMARY KEY,           -- sha256 hex of the key
  owner       TEXT NOT NULL UNIQUE,       -- lowercase address that sent the USDC and signed the claim
  balance     INTEGER NOT NULL,           -- USDC base units (6 decimals) left
  deposited   INTEGER NOT NULL,           -- USDC base units ever credited
  calls       INTEGER NOT NULL DEFAULT 0, -- paid calls charged to the key
  created_at  INTEGER NOT NULL,           -- unix ms
  last_used   INTEGER,                    -- unix ms of the last charged call
  rotated_at  INTEGER                     -- unix ms in the last key-rotation message; a newer one is needed to rotate again
);

-- Every credited transfer, so one transaction is never credited twice.
CREATE TABLE IF NOT EXISTS deposits (
  tx_hash     TEXT PRIMARY KEY,           -- lowercase
  owner       TEXT NOT NULL,
  amount      INTEGER NOT NULL,           -- USDC base units
  block       INTEGER NOT NULL,
  credited_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deposits_owner ON deposits (owner);
