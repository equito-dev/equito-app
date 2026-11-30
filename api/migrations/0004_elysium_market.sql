-- Elysium market data, written by the Worker's own cron (every 10 minutes) from Hyperliquid and DexScreener, and read
-- by /v1/elysium/history and the Elysium alerts. Keyed by the token's own symbol (wNVDAx, EQNVDA...), which is
-- case-sensitive and never clashes with a Robinhood ticker because it lives in its own tables.

-- The latest numbers per token, replaced on every run.
CREATE TABLE IF NOT EXISTS elysium_stats (
  symbol         TEXT PRIMARY KEY,
  ticker         TEXT NOT NULL,
  price_usd      REAL,   -- the deepest trusted pool; null when the token has none
  perp_mark      REAL,   -- the Hyperliquid xyz perp it is compared with; null when it has none
  premium_pct    REAL,   -- price_usd vs perp_mark, in percent
  liquidity_usd  REAL,   -- every trusted pool
  volume_24h_usd REAL,
  updated_at     INTEGER NOT NULL  -- unix ms of the run
);

-- One point per token per run: the source for candles. Rows with neither a pool price nor a perp mark are not stored.
CREATE TABLE IF NOT EXISTS elysium_points (
  symbol         TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  price_usd      REAL,
  perp_mark      REAL,
  liquidity_usd  REAL,
  PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS elysium_points_ts ON elysium_points (ts);

-- Which chain's numbers an alert watches. Existing alerts are Robinhood Chain ones.
ALTER TABLE alerts ADD COLUMN chain TEXT NOT NULL DEFAULT 'robinhood';
