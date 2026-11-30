// Elysium market history. Each GitHub collector run (every 15 minutes, often later) posts every listed token's
// DexScreener answer to /internal/elysium/pairs; the Worker then reads Hyperliquid itself, stores the latest numbers
// and one point per token, and checks the Elysium alerts. D1 cost: about 78 rows a run, under 250K writes a month. A
// run where Hyperliquid or a pool read failed still stores what it got; the missing fields stay null rather than
// being guessed.
import { checkAlerts } from "./alerts.ts";
import { allStocks, type Readers } from "./elysium.ts";
import { ElysiumPools, trustedPools } from "./elysium-pools.ts";
import { poolIdOf, type PoolKey } from "./elysium-swap.ts";
import { ISSUERS, tokensFor } from "./elysium-tokens.ts";
import { ApiError, json } from "./http.ts";
import { historyWindow, hourlySpark, ingestDb, median, toCandles, type D1Like } from "./store.ts";

export async function snapshotElysium(db: D1Like, r: Readers, f: typeof fetch, now: () => number) {
  const ts = now();
  const all = await allStocks(r);
  const rows = all.flatMap((v) => v.tokens.map((t) => ({ t, mark: t.perp ? v.perp?.mark ?? null : null })));
  const statements = rows.flatMap(({ t, mark }) => {
    const upsert = db
      .prepare(
        `INSERT INTO elysium_stats (symbol, ticker, price_usd, perp_mark, premium_pct, liquidity_usd, volume_24h_usd, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(symbol) DO UPDATE SET ticker = excluded.ticker, price_usd = excluded.price_usd, perp_mark = excluded.perp_mark,
           premium_pct = excluded.premium_pct, liquidity_usd = excluded.liquidity_usd, volume_24h_usd = excluded.volume_24h_usd, updated_at = excluded.updated_at`,
      )
      .bind(t.symbol, t.ticker, t.priceUsd, mark, t.premiumPct, t.liquidityUsd, t.volume24hUsd, ts);
    if (t.priceUsd === null && mark === null) return [upsert];
    const point = db.prepare("INSERT OR REPLACE INTO elysium_points (symbol, ts, price_usd, perp_mark, liquidity_usd) VALUES (?, ?, ?, ?, ?)").bind(t.symbol, ts, t.priceUsd, mark, t.liquidityUsd);
    return [upsert, point];
  });
  await db.batch(statements);
  const alerts = await checkAlerts(db, f, now, "elysium");
  return { ts, tokens: rows.length, points: statements.length - rows.length, unavailable: all[0]?.unavailable ?? [], alerts };
}

// GET /v1/elysium/history/{token}?interval=1h|4h|1d&days=1..90: candles of one token's pool price, with the perp mark and
// liquidity at the end of each bucket. A ticker with several issuers is ambiguous here, so it names the choices.
export async function getElysiumHistory(db: D1Like | undefined, raw: string, url: URL, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const tokens = tokensFor(decodeURIComponent(raw).trim());
  if (tokens.length === 0) throw new ApiError(404, "unknown_symbol", `${raw} is not a stock token Equito lists on Elysium. GET /v1/elysium/assets lists them all.`);
  if (tokens.length > 1) throw new ApiError(400, "pick_token", `${tokens[0].ticker} has several Elysium tokens: ${tokens.map((t) => t.symbol).join(", ")}. Ask for one.`);
  const token = tokens[0];
  const { interval, step, days, from } = historyWindow(url, now);
  const { results } = await db
    .prepare("SELECT ts, price_usd, perp_mark, liquidity_usd FROM elysium_points WHERE symbol = ? AND ts >= ? ORDER BY ts ASC")
    .bind(token.symbol, from)
    .all<{ ts: number; price_usd: number | null; perp_mark: number | null; liquidity_usd: number | null }>();
  const candles = toCandles(results, step, (p) => p.price_usd, (p) => ({ perpClose: p.perp_mark, liquidityUsd: p.liquidity_usd }));
  return json(200, { symbol: token.symbol, ticker: token.ticker, interval, days, count: candles.length, candles, source: "equito collector about every 15 minutes (deepest trusted pool, Hyperliquid xyz perp)" });
}

// Alerts take one token's own symbol exactly as listed (wNVDAx), never a ticker: a ticker can mean several tokens.
export async function elysiumAlertSymbol(s: string): Promise<boolean> {
  return tokensFor(s).some((t) => t.symbol === s);
}

type StatsRow = { symbol: string; ticker: string; price_usd: number | null; perp_mark: number | null; premium_pct: number | null; liquidity_usd: number | null; updated_at: number };

const listedToken = (symbol: string) => tokensFor(symbol).find((t) => t.symbol === symbol);

// One elysium_stats row as the site's board and stats page show it.
function poolRow<P extends number | null>(r: StatsRow & { price_usd: P }) {
  const token = listedToken(r.symbol);
  return {
    symbol: r.symbol,
    ticker: r.ticker,
    name: token?.name ?? null,
    issuer: token ? ISSUERS[token.issuer].name : null,
    priceUsd: r.price_usd,
    perpMark: r.perp_mark,
    premiumPct: r.premium_pct,
    liquidityUsd: r.liquidity_usd,
  };
}

// GET /public/elysium-board: the website's market table and ticker tape. Free, not metered, cached 5 minutes. The deepest
// Elysium tokens that have a pool price, from the last collector run, each with up to 24 hourly prices for a sparkline. One
// read for the site, so visitors never spend their own free calls on it.
export async function getElysiumBoard(db: D1Like | undefined, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { results: top } = await db
    .prepare("SELECT * FROM elysium_stats WHERE price_usd IS NOT NULL ORDER BY liquidity_usd DESC LIMIT 12")
    .all<StatsRow & { price_usd: number }>();
  let spark = new Map<string, number[]>();
  if (top.length) {
    const marks = top.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT symbol, ts, price_usd AS price FROM elysium_points WHERE ts >= ? AND price_usd IS NOT NULL AND symbol IN (${marks}) ORDER BY ts ASC`)
      .bind(now() - 26 * 3600_000, ...top.map((t) => t.symbol))
      .all<{ symbol: string; ts: number; price: number }>();
    spark = hourlySpark(results);
  }
  const updated = top.reduce((m, r) => Math.max(m, r.updated_at), 0);
  return json(
    200,
    {
      updatedAt: updated ? new Date(updated).toISOString() : null,
      tokens: top.map((r) => {
        const pts = spark.get(r.symbol) ?? [];
        const first = pts[0];
        return {
          ...poolRow(r),
          changePct: first ? Math.round((r.price_usd / first - 1) * 10000) / 100 : null, // over the sparkline window
          spark: pts,
        };
      }),
    },
    { "cache-control": "public, max-age=300" },
  );
}

// The Elysium market is small (about $200K across every pool on 2026-11-30), so the median premium counts pools from
// $1,000 of depth; the Robinhood overview uses $10,000.
const MEDIAN_MIN_DEPTH_USD = 1_000;

// GET /public/elysium-overview: the website's /stats page. Free, not metered, cached 5 minutes. Every token with a pool
// price from the last collector run, deepest first, plus Montra launches.
export async function getElysiumOverview(db: D1Like | undefined, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { results: all } = await db
    .prepare("SELECT symbol, ticker, price_usd, perp_mark, premium_pct, liquidity_usd, updated_at FROM elysium_stats")
    .all<StatsRow>();
  const pooled = all.filter((r) => r.price_usd !== null).sort((a, b) => (b.liquidity_usd ?? 0) - (a.liquidity_usd ?? 0));
  const premiums = pooled.filter((r) => r.premium_pct !== null && (r.liquidity_usd ?? 0) >= MEDIAN_MIN_DEPTH_USD).map((r) => r.premium_pct!);
  const mid = median(premiums);
  const launches = await db.prepare("SELECT COUNT(*) AS n FROM elysium_launches WHERE created_at >= ?").bind(now() - 24 * 3600_000).first<{ n: number }>();
  const { results: newest } = await db
    .prepare("SELECT token, symbol, name, quote_symbol, created_at FROM elysium_launches ORDER BY created_at DESC LIMIT 8")
    .all<{ token: string; symbol: string | null; name: string | null; quote_symbol: string | null; created_at: number }>();
  const updated = all.reduce((m, r) => Math.max(m, r.updated_at), 0);
  return json(
    200,
    {
      updatedAt: updated ? new Date(updated).toISOString() : null,
      totals: {
        tokens: all.length,
        tokensWithPool: pooled.length,
        issuersWithPool: new Set(pooled.map((r) => listedToken(r.symbol)?.issuer).filter(Boolean)).size,
        liquidityUsd: Math.round(pooled.reduce((s, r) => s + (r.liquidity_usd ?? 0), 0)),
        medianPremiumPct: mid === null ? null : Math.round(mid * 10_000) / 10_000,
        premiumPools: premiums.length,
        launches24h: launches?.n ?? 0,
      },
      pools: pooled.map(poolRow),
      newestLaunches: newest.map((l) => ({ token: l.token, symbol: l.symbol, name: l.name, quoteSymbol: l.quote_symbol, createdAt: new Date(l.created_at).toISOString() })),
      note: `Premium: the deepest trusted pool's price against the stock's Hyperliquid perp. The median counts pools with at least $${MEDIAN_MIN_DEPTH_USD.toLocaleString("en-US")} of depth.`,
    },
    { "cache-control": "public, max-age=300" },
  );
}

// ---- The collector's doors for Elysium pools, guarded by INGEST_KEY ----

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const POOL_ID = /^0x[0-9a-fA-F]{64}$/;

// POST /internal/elysium/pairs {pairs: {tokenAddress: <DexScreener token-pairs answer>}}: stores each listed token's
// raw answer (the Worker's pool readers use it for 3 hours), then runs the snapshot (stats, history points, alerts) on
// exactly these answers. Answers the v4 pool ids whose PoolKey is not stored yet, for the collector to resolve.
export async function postElysiumPairs(db: D1Like | undefined, ingestKey: string | undefined, req: Request, r: Readers, f: typeof fetch, now: () => number): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  const raw = await req.text();
  if (raw.length > 4_000_000) throw new ApiError(413, "body_too_large", "Send at most about 4 MB per run.");
  let body: { pairs?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "invalid_json", "Send JSON: { pairs: { tokenAddress: answer } }.");
  }
  const posted = body.pairs && typeof body.pairs === "object" ? Object.entries(body.pairs as Record<string, unknown>) : [];
  const listed = posted.filter(([addr, answer]) => ADDRESS.test(addr) && tokensFor(addr).length === 1 && Array.isArray(answer));
  if (listed.length === 0) throw new ApiError(400, "invalid_pairs", "Send at least one listed token's DexScreener answer.");
  const ts = now();
  const answers = new Map(listed.map(([addr, answer]) => [addr.toLowerCase(), answer]));
  const store = d1.prepare(
    "INSERT INTO elysium_pairs (token, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at",
  );
  await d1.batch([...answers].map(([addr, answer]) => store.bind(addr, JSON.stringify(answer), ts)));

  // The snapshot reads these answers directly; a token not posted this run counts as unavailable, as before.
  const pools = new ElysiumPools({
    source: async (token) => {
      const answer = answers.get(token.toLowerCase());
      if (answer === undefined) throw new ApiError(502, "upstream_unavailable", "Not collected this run.");
      return answer;
    },
    now,
  });
  const snapshot = await snapshotElysium(d1, { ...r, pools }, f, now);

  const v4 = [...new Set([...answers].flatMap(([addr, answer]) => trustedPools(addr, answer).pools.filter((p) => p.dex.startsWith("uniswap v4")).map((p) => p.pair.toLowerCase())))];
  const known = new Set<string>();
  if (v4.length) {
    const { results } = await d1.prepare(`SELECT pool_id FROM elysium_pool_keys WHERE pool_id IN (${v4.map(() => "?").join(",")})`).bind(...v4).all<{ pool_id: string }>();
    for (const row of results) known.add(row.pool_id);
  }
  return json(200, { ok: true, tokens: answers.size, snapshot, missingKeys: v4.filter((id) => !known.has(id)) });
}

// POST /internal/elysium/pool-keys {keys: [{poolId, currency0, currency1, fee, tickSpacing, hooks}]}: stores each key
// that hashes back to its pool id; any other is refused, so a wrong key can never reach a swap.
export async function postElysiumPoolKeys(db: D1Like | undefined, ingestKey: string | undefined, req: Request): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  let body: { keys?: unknown };
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Send JSON: { keys: [...] }.");
  }
  const list = Array.isArray(body.keys) ? (body.keys as Record<string, unknown>[]) : [];
  if (list.length === 0 || list.length > 500) throw new ApiError(400, "invalid_keys", "Send 1 to 500 keys.");
  const keys = list.map((k) => {
    const ok =
      typeof k?.poolId === "string" && POOL_ID.test(k.poolId) &&
      [k.currency0, k.currency1, k.hooks].every((a) => typeof a === "string" && ADDRESS.test(a)) &&
      Number.isInteger(k.fee) && Number.isInteger(k.tickSpacing);
    if (!ok) return null;
    const key: PoolKey = { currency0: k.currency0 as string, currency1: k.currency1 as string, fee: k.fee as number, tickSpacing: k.tickSpacing as number, hooks: k.hooks as string };
    return poolIdOf(key).toLowerCase() === (k.poolId as string).toLowerCase() ? { id: (k.poolId as string).toLowerCase(), key } : null;
  });
  if (keys.some((k) => k === null)) throw new ApiError(400, "invalid_keys", "A key is malformed or does not hash to its pool id; nothing was stored.");
  const insert = d1.prepare("INSERT OR IGNORE INTO elysium_pool_keys (pool_id, currency0, currency1, fee, tick_spacing, hooks) VALUES (?, ?, ?, ?, ?, ?)");
  await d1.batch(keys.map((k) => insert.bind(k!.id, k!.key.currency0, k!.key.currency1, k!.key.fee, k!.key.tickSpacing, k!.key.hooks)));
  return json(200, { ok: true, keys: keys.length });
}
