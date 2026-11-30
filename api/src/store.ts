// D1 storage for collector snapshots: the latest stats per token and a price point per run for candles.
// Written only through POST /internal/snapshot (the GitHub Actions collector holds INGEST_KEY); read by /v1/stats and
// /v1/history. The interface is the small part of the D1 binding we use, so tests can hand in a fake.
import { ApiError, json } from "./http.ts";

export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
};
export type D1Like = { prepare(sql: string): D1Statement; batch(statements: D1Statement[]): Promise<unknown> };

export type StatsRow = {
  symbol: string;
  address: string | null;
  name: string | null;
  decimals: number | null;
  supply: number | null;
  tokenPrice: number | null;
  dexPrice: number | null;
  premiumPct: number | null;
  liquidityUsd: number | null;
  pools: unknown[];
};

const MAX_ROWS = 300;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = 200): string | null => (typeof v === "string" && v.length <= max ? v : null);

export function cleanRow(raw: unknown): StatsRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const symbol = text(r.symbol, 12);
  if (!symbol || !/^[A-Z][A-Z0-9.\-]{0,11}$/.test(symbol)) return null;
  const address = text(r.address, 42);
  return {
    symbol,
    address: address && /^0x[0-9a-fA-F]{40}$/.test(address) ? address : null,
    name: text(r.name),
    decimals: num(r.decimals),
    supply: num(r.supply),
    tokenPrice: num(r.tokenPrice),
    dexPrice: num(r.dexPrice),
    premiumPct: num(r.premiumPct),
    liquidityUsd: num(r.liquidityUsd),
    pools: Array.isArray(r.pools) ? r.pools.slice(0, 8) : [],
  };
}

// Constant-time comparison, so the key cannot be guessed one character at a time from response timing.
function sameKey(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 32) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function postSnapshot(db: D1Like | undefined, ingestKey: string | undefined, req: Request, now: () => number): Promise<Response> {
  if (!db || !ingestKey) throw new ApiError(503, "ingest_off", "Snapshots are not set up on this server.");
  const auth = req.headers.get("authorization") ?? "";
  if (!sameKey(auth.replace(/^Bearer\s+/i, ""), ingestKey)) throw new ApiError(401, "unauthorized", "Wrong or missing key.");
  const text = await req.text();
  if (text.length > 1_000_000) throw new ApiError(413, "body_too_large", "Send at most about 1 MB per snapshot chunk.");
  let body: { ts?: unknown; rows?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Send JSON: { ts, rows: [...] }.");
  }
  const ts = num(body.ts);
  // The run time must be recent: an old or future time would bend the candles.
  if (ts === null || Math.abs(now() - ts) > 6 * 3600_000) throw new ApiError(400, "invalid_ts", "ts must be the run time in unix ms, within 6 hours of now.");
  const rows = (Array.isArray(body.rows) ? body.rows : []).map(cleanRow).filter((r): r is StatsRow => r !== null);
  if (rows.length === 0 || rows.length > MAX_ROWS) throw new ApiError(400, "invalid_rows", `Send 1 to ${MAX_ROWS} rows.`);

  const upsert = db.prepare(
    `INSERT INTO token_stats (symbol, address, name, decimals, supply, token_price, dex_price, premium_pct, liquidity_usd, pools_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol) DO UPDATE SET address = excluded.address, name = excluded.name, decimals = excluded.decimals,
       supply = excluded.supply, token_price = excluded.token_price, dex_price = excluded.dex_price,
       premium_pct = excluded.premium_pct, liquidity_usd = excluded.liquidity_usd, pools_json = excluded.pools_json,
       updated_at = excluded.updated_at
     WHERE excluded.updated_at >= token_stats.updated_at`,
  );
  const point = db.prepare(
    `INSERT OR REPLACE INTO price_points (symbol, ts, token_price, dex_price, liquidity_usd) VALUES (?, ?, ?, ?, ?)`,
  );
  const statements = rows.flatMap((r) => [
    upsert.bind(r.symbol, r.address, r.name, r.decimals, r.supply, r.tokenPrice, r.dexPrice, r.premiumPct, r.liquidityUsd, JSON.stringify(r.pools), ts),
    point.bind(r.symbol, ts, r.tokenPrice, r.dexPrice, r.liquidityUsd),
  ]);
  await db.batch(statements);
  return json(200, { ok: true, rows: rows.length, ts });
}

type StatsDb = {
  symbol: string; address: string | null; name: string | null; decimals: number | null; supply: number | null;
  token_price: number | null; dex_price: number | null; premium_pct: number | null; liquidity_usd: number | null;
  pools_json: string | null; updated_at: number;
};

const toApi = (r: StatsDb, withPools: boolean) => ({
  symbol: r.symbol,
  name: r.name,
  address: r.address,
  supply: r.supply,
  tokenPrice: r.token_price,
  dexPrice: r.dex_price,
  premiumPct: r.premium_pct,
  liquidityUsd: r.liquidity_usd,
  ...(withPools ? { pools: r.pools_json ? JSON.parse(r.pools_json) : [] } : {}),
  updatedAt: new Date(r.updated_at).toISOString(),
});

export async function storedStats(db: D1Like, symbol: string) {
  const r = await db.prepare("SELECT * FROM token_stats WHERE symbol = ?").bind(symbol).first<StatsDb>();
  return r ? { ...toApi(r, true), updatedAtMs: r.updated_at } : null;
}

// GET /v1/stats: every token at the last collector run, sorted by sort= (liquidity, premium, symbol).
export async function listStats(db: D1Like | undefined, url: URL): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const sort = url.searchParams.get("sort") ?? "liquidity";
  const order = sort === "premium" ? "ABS(premium_pct) DESC" : sort === "symbol" ? "symbol ASC" : "liquidity_usd DESC";
  const { results } = await db.prepare(`SELECT * FROM token_stats ORDER BY ${order} NULLS LAST, symbol ASC`).all<StatsDb>();
  const updated = results.reduce((m, r) => Math.max(m, r.updated_at), 0);
  return json(200, {
    count: results.length,
    updatedAt: updated ? new Date(updated).toISOString() : null,
    tokens: results.map((r) => toApi(r, false)),
  });
}

const INTERVALS: Record<string, number> = { "1h": 3600_000, "4h": 4 * 3600_000, "1d": 86_400_000 };

// interval and days from ?interval=1h|4h|1d&days=1..90, as a bucket length and a start time.
export function historyWindow(url: URL, now: () => number): { interval: string; step: number; days: number; from: number } {
  const interval = url.searchParams.get("interval") ?? "1h";
  const step = INTERVALS[interval];
  if (!step) throw new ApiError(400, "invalid_interval", "interval must be 1h, 4h or 1d.");
  const days = Number(url.searchParams.get("days") ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, "invalid_days", "days must be a whole number from 1 to 90.");
  return { interval, step, days, from: now() - days * 86_400_000 };
}

export type Candle<X> = { t: string; open: number; high: number; low: number; close: number; points: number } & X;

// Points (oldest first) into OHLC candles of `price`; points without a price are skipped. `extra` adds end-of-bucket
// fields: each keeps the last non-null value seen in the bucket.
export function toCandles<P extends { ts: number }, X extends Record<string, number | null>>(points: P[], step: number, price: (p: P) => number | null, extra: (p: P) => X): Candle<X>[] {
  const out: Candle<X>[] = [];
  let cur: Candle<X> | null = null;
  let curStart = -1;
  for (const p of points) {
    const v = price(p);
    if (v === null) continue;
    const start = Math.floor(p.ts / step) * step;
    const x = extra(p);
    if (start !== curStart) {
      if (cur) out.push(cur);
      curStart = start;
      cur = { t: new Date(start).toISOString(), open: v, high: v, low: v, close: v, ...x, points: 1 };
    } else if (cur) {
      cur.high = Math.max(cur.high, v);
      cur.low = Math.min(cur.low, v);
      cur.close = v;
      for (const k of Object.keys(x) as (keyof X)[]) (cur as X)[k] = (x[k] ?? (cur as X)[k]) as X[keyof X];
      cur.points++;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// GET /v1/history/{symbol}?interval=1h|4h|1d&days=1..90: candles of Robinhood's token price from the collector's points,
// with the DEX close and liquidity at the end of each bucket. A run lands about once an hour, so 1h is the finest.
export async function getHistory(db: D1Like | undefined, symbol: string, url: URL, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { interval, step, days, from } = historyWindow(url, now);
  const { results } = await db
    .prepare("SELECT ts, token_price, dex_price, liquidity_usd FROM price_points WHERE symbol = ? AND ts >= ? ORDER BY ts ASC")
    .bind(symbol, from)
    .all<{ ts: number; token_price: number | null; dex_price: number | null; liquidity_usd: number | null }>();
  const candles = toCandles(results, step, (p) => p.token_price, (p) => ({ dexClose: p.dex_price, liquidityUsd: p.liquidity_usd }));
  return json(200, { symbol, interval, days, count: candles.length, candles, source: "equito collector (Robinhood price, Uniswap v3 pools)" });
}

// ---- Pons launches (POST /internal/launches from the collector, GET /v1/markets) ----

const ADDR = /^0x[0-9a-f]{40}$/;
const cleanText = (v: unknown) => (typeof v === "string" && v.length <= 64 ? v : null);

// The database behind a collector door, once the request carries the right INGEST_KEY.
export function ingestDb(db: D1Like | undefined, ingestKey: string | undefined, req: Request): D1Like {
  if (!db || !ingestKey) throw new ApiError(503, "ingest_off", "Snapshots are not set up on this server.");
  if (!sameKeyOk(req, ingestKey)) throw new ApiError(401, "unauthorized", "Wrong or missing key.");
  return db;
}
export function sameKeyOk(req: Request, ingestKey: string | undefined): boolean {
  const auth = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!ingestKey && sameKey(auth, ingestKey);
}

export async function postLaunches(db: D1Like | undefined, ingestKey: string | undefined, req: Request, now: () => number): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  const raw = await req.text();
  if (raw.length > 1_000_000) throw new ApiError(413, "body_too_large", "Send at most about 1 MB per chunk.");
  let body: { launches?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "invalid_json", "Send JSON: { launches: [...] }.");
  }
  const list = (Array.isArray(body.launches) ? body.launches : [])
    .map((l: any) => {
      const token = typeof l?.token === "string" ? l.token.toLowerCase() : "";
      const pool = typeof l?.pool === "string" ? l.pool.toLowerCase() : "";
      const creator = typeof l?.creator === "string" ? l.creator.toLowerCase() : "";
      const block = Number(l?.block);
      const createdAt = Number(l?.createdAt);
      if (!ADDR.test(token) || !ADDR.test(pool) || !ADDR.test(creator) || !Number.isSafeInteger(block) || !Number.isSafeInteger(createdAt)) return null;
      return { token, pool, creator, block, createdAt, symbol: cleanText(l.symbol), name: cleanText(l.name) };
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);
  if (list.length === 0 || list.length > 500) throw new ApiError(400, "invalid_launches", "Send 1 to 500 launches.");
  const stmt = d1.prepare(
    `INSERT INTO launches (token, pool, creator, block, created_at, symbol, name, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET symbol = COALESCE(excluded.symbol, launches.symbol), name = COALESCE(excluded.name, launches.name)`,
  );
  const seen = now();
  await d1.batch(list.map((l) => stmt.bind(l.token, l.pool, l.creator, l.block, l.createdAt, l.symbol, l.name, seen)));
  return json(200, { ok: true, launches: list.length });
}

// GET /internal/launches: the newest launch block already stored. The collector scans only the blocks after it, so a
// run looks up block times and names for new launches only; rescanning the whole 26-hour window every run was about
// 1,400 chain calls and hit every node's rate limit (2026-11-29).
export async function getLaunchCursor(db: D1Like | undefined, ingestKey: string | undefined, req: Request): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  const row = await d1.prepare("SELECT MAX(block) AS block FROM launches").first<{ block: number | null }>();
  return json(200, { lastBlock: row?.block ?? null });
}

type LaunchDb = { token: string; pool: string; creator: string; block: number; created_at: number; symbol: string | null; name: string | null };

// GET /v1/markets?hours=1..168&limit=1..200: newest Pons launches, each with how many launches in the window share its
// ticker (a reused ticker is the usual sign of a copy), plus counts per creator.
export async function getMarkets(db: D1Like | undefined, url: URL, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const hours = Number(url.searchParams.get("hours") ?? "24");
  const limit = Number(url.searchParams.get("limit") ?? "50");
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new ApiError(400, "invalid_hours", "hours must be a whole number from 1 to 168.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ApiError(400, "invalid_limit", "limit must be a whole number from 1 to 200.");
  const since = now() - hours * 3600_000;
  const { results } = await db.prepare("SELECT * FROM launches WHERE created_at >= ? ORDER BY created_at DESC").bind(since).all<LaunchDb>();
  const tickers = new Map<string, number>();
  const creators = new Map<string, number>();
  for (const r of results) {
    if (r.symbol) tickers.set(r.symbol.toUpperCase(), (tickers.get(r.symbol.toUpperCase()) ?? 0) + 1);
    creators.set(r.creator, (creators.get(r.creator) ?? 0) + 1);
  }
  const last = await db.prepare("SELECT MAX(seen_at) AS seen FROM launches").first<{ seen: number | null }>();
  return json(200, {
    hours,
    total: results.length,
    updatedAt: last?.seen ? new Date(last.seen).toISOString() : null,
    launches: results.slice(0, limit).map((r) => ({
      token: r.token,
      symbol: r.symbol,
      name: r.name,
      pool: r.pool,
      creator: r.creator,
      createdAt: new Date(r.created_at).toISOString(),
      block: r.block,
      sameTickerInWindow: r.symbol ? tickers.get(r.symbol.toUpperCase()) ?? 1 : null,
      creatorLaunchesInWindow: creators.get(r.creator) ?? 1,
    })),
    source: "Pons launcher events on Robinhood Chain",
  });
}

// ---- GET /public/board: the website's market table and ticker tape. Free, not metered, cached 5 minutes. ----
// The top tokens by pool depth (with a working DEX price) from the last collector run, each with up to 24 hourly
// Robinhood prices for a sparkline. One read for the site, so visitors never spend their own free calls on it.
// Sparkline points per symbol: one per hour, the last of each hour. Rows must be sorted by time.
export function hourlySpark(rows: { symbol: string; ts: number; price: number }[]): Map<string, number[]> {
  const spark = new Map<string, number[]>();
  const lastHour = new Map<string, number>();
  for (const r of rows) {
    const list = spark.get(r.symbol) ?? [];
    const hour = Math.floor(r.ts / 3600_000);
    if (list.length && lastHour.get(r.symbol) === hour) list[list.length - 1] = r.price;
    else list.push(r.price);
    lastHour.set(r.symbol, hour);
    spark.set(r.symbol, list);
  }
  return spark;
}

export async function getBoard(db: D1Like | undefined, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { results: top } = await db
    .prepare("SELECT * FROM token_stats WHERE dex_price IS NOT NULL AND token_price IS NOT NULL ORDER BY liquidity_usd DESC LIMIT 12")
    .all<StatsDb>();
  const since = now() - 26 * 3600_000;
  let spark = new Map<string, number[]>();
  if (top.length) {
    const marks = top.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT symbol, ts, token_price AS price FROM price_points WHERE ts >= ? AND token_price IS NOT NULL AND symbol IN (${marks}) ORDER BY ts ASC`)
      .bind(since, ...top.map((t) => t.symbol))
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
          symbol: r.symbol,
          name: r.name,
          tokenPrice: r.token_price,
          dexPrice: r.dex_price,
          premiumPct: r.premium_pct,
          liquidityUsd: r.liquidity_usd,
          changePct: first && r.token_price ? Math.round((r.token_price / first - 1) * 10000) / 100 : null, // over the sparkline window
          spark: pts,
        };
      }),
    },
    { "cache-control": "public, max-age=300" },
  );
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ---- GET /public/overview: the website's /stats page. Free, not metered, cached 5 minutes. ----
// Totals and short top lists from the last collector run and the stored launches; the full per-token table stays a
// paid call (/v1/stats).
export async function getOverview(db: D1Like | undefined, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { results: all } = await db.prepare("SELECT * FROM token_stats").all<StatsDb>();
  // A pool counts and ranks by depth on its own; only the premium needs Robinhood's price, which is missing while its
  // bid/ask is too wide (outside US market hours).
  const pooled = all.filter((r) => r.dex_price !== null);
  const priced = pooled.filter((r) => r.token_price !== null && r.premium_pct !== null);
  const liquidity = all.reduce((s, r) => s + (r.liquidity_usd ?? 0), 0);
  const deep = priced.filter((r) => (r.liquidity_usd ?? 0) >= 10_000); // premiums of thin pools say little
  const brief = (r: StatsDb) => ({ symbol: r.symbol, name: r.name, tokenPrice: r.token_price, dexPrice: r.dex_price, premiumPct: r.premium_pct, liquidityUsd: r.liquidity_usd });
  const byPremium = [...deep].sort((a, b) => (b.premium_pct ?? 0) - (a.premium_pct ?? 0));
  const since = now() - 24 * 3600_000;
  const launches = await db.prepare("SELECT COUNT(*) AS n FROM launches WHERE created_at >= ?").bind(since).first<{ n: number }>();
  const { results: newest } = await db
    .prepare("SELECT token, symbol, name, created_at FROM launches ORDER BY created_at DESC LIMIT 8")
    .all<{ token: string; symbol: string | null; name: string | null; created_at: number }>();
  const updated = all.reduce((m, r) => Math.max(m, r.updated_at), 0);
  const round = (n: number | null, dp: number) => (n === null ? null : Math.round(n * 10 ** dp) / 10 ** dp);
  return json(
    200,
    {
      updatedAt: updated ? new Date(updated).toISOString() : null,
      totals: {
        tokens: all.length,
        tokensWithPool: pooled.length,
        liquidityUsd: Math.round(liquidity),
        medianPremiumPct: round(median(deep.map((r) => r.premium_pct!)), 4),
        launches24h: launches?.n ?? 0,
      },
      deepest: [...pooled].sort((a, b) => (b.liquidity_usd ?? 0) - (a.liquidity_usd ?? 0)).slice(0, 8).map(brief),
      premiums: byPremium.slice(0, 5).map(brief),
      discounts: byPremium.slice(-5).reverse().map(brief),
      newestLaunches: newest.map((l) => ({ token: l.token, symbol: l.symbol, name: l.name, createdAt: new Date(l.created_at).toISOString() })),
      note: "Premium and discount lists count only pools with at least $10,000 of depth.",
    },
    { "cache-control": "public, max-age=300" },
  );
}
