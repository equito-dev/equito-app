-- What the GitHub collector reads for the Worker, because DexScreener and the public Elysium node refuse Cloudflare
-- Workers (2026-11-30).

-- Each listed token's raw DexScreener token-pairs answer, replaced on every collector run. The Worker filters it with
-- the same code as before (elysium-pools.ts trustedPools) and stops serving it after 3 hours.
CREATE TABLE IF NOT EXISTS elysium_pairs (
  token       TEXT PRIMARY KEY,   -- lowercase 0x address of the stock token
  body        TEXT NOT NULL,      -- the JSON answer as DexScreener sent it
  fetched_at  INTEGER NOT NULL    -- unix ms
);

-- Uniswap v4 PoolKeys, read by the collector from the PoolManager's Initialize event. A key is stored only when it
-- hashes back to its pool id, so a wrong one can never be used for a swap.
CREATE TABLE IF NOT EXISTS elysium_pool_keys (
  pool_id       TEXT PRIMARY KEY,  -- lowercase 0x + 64 hex
  currency0     TEXT NOT NULL,
  currency1     TEXT NOT NULL,
  fee           INTEGER NOT NULL,
  tick_spacing  INTEGER NOT NULL,
  hooks         TEXT NOT NULL
);
