-- Montra launches on Elysium, written by the Worker's cron from the factory's TokenLaunched events and read by
-- /v1/elysium/launches. Rows older than 8 days are deleted by the cron.
CREATE TABLE IF NOT EXISTS elysium_launches (
  token                 TEXT PRIMARY KEY,   -- lowercase 0x address
  pool_id               TEXT NOT NULL,      -- the Uniswap v4 pool id
  creator               TEXT NOT NULL,
  quote                 TEXT NOT NULL,      -- lowercase; 0x000...0 is native HYPE
  quote_symbol          TEXT,
  block                 INTEGER NOT NULL,
  created_at            INTEGER NOT NULL,   -- unix ms, the block time
  tx                    TEXT NOT NULL,
  symbol                TEXT,
  name                  TEXT,
  first_buy_in          REAL,               -- what the launch transaction's own buy spent, in quote units
  first_buy_supply_pct  REAL,               -- the share of supply that buy got
  fee_locked            INTEGER NOT NULL,
  seen_at               INTEGER NOT NULL    -- unix ms of the cron run that stored it
);
CREATE INDEX IF NOT EXISTS elysium_launches_created ON elysium_launches (created_at);

-- Where each chain scan stopped: the last block read, and when.
CREATE TABLE IF NOT EXISTS elysium_cursors (
  name        TEXT PRIMARY KEY,
  block       INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
