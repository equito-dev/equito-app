// Elysium market history. The Worker's cron (wrangler.jsonc "triggers", every 10 minutes) reads every listed token once
// (1 Hyperliquid call + 26 DexScreener calls, all cached), stores the latest numbers and one point per token, then checks
// the Elysium alerts. D1 cost: about 52 rows a run, ~225K writes a month. A run where Hyperliquid or a pool read failed
// still stores what it got; the missing fields stay null rather than being guessed.
import { checkAlerts } from "./alerts.ts";
import { allStocks, type Readers } from "./elysium.ts";
import { ISSUERS, tokensFor } from "./elysium-tokens.ts";
import { ApiError, json } from "./http.ts";
import { historyWindow, hourlySpark, toCandles, type D1Like } from "./store.ts";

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
  return json(200, { symbol: token.symbol, ticker: token.ticker, interval, days, count: candles.length, candles, source: "equito cron every 10 minutes (deepest trusted pool, Hyperliquid xyz perp)" });
}

// Alerts take one token's own symbol exactly as listed (wNVDAx), never a ticker: a ticker can mean several tokens.
export async function elysiumAlertSymbol(s: string): Promise<boolean> {
  return tokensFor(s).some((t) => t.symbol === s);
}

// GET /public/elysium-board: the website's market table and ticker tape. Free, not metered, cached 5 minutes. The deepest
// Elysium tokens that have a pool price, from the last cron run, each with up to 24 hourly prices for a sparkline. One
// read for the site, so visitors never spend their own free calls on it.
export async function getElysiumBoard(db: D1Like | undefined, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Market data is not set up on this server.");
  const { results: top } = await db
    .prepare("SELECT * FROM elysium_stats WHERE price_usd IS NOT NULL ORDER BY liquidity_usd DESC LIMIT 12")
    .all<{ symbol: string; ticker: string; price_usd: number; perp_mark: number | null; premium_pct: number | null; liquidity_usd: number | null; updated_at: number }>();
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
        const token = tokensFor(r.symbol).find((t) => t.symbol === r.symbol);
        const pts = spark.get(r.symbol) ?? [];
        const first = pts[0];
        return {
          symbol: r.symbol,
          ticker: r.ticker,
          name: token?.name ?? null,
          issuer: token ? ISSUERS[token.issuer].name : null,
          priceUsd: r.price_usd,
          perpMark: r.perp_mark,
          premiumPct: r.premium_pct,
          liquidityUsd: r.liquidity_usd,
          changePct: first ? Math.round((r.price_usd / first - 1) * 10000) / 100 : null, // over the sparkline window
          spark: pts,
        };
      }),
    },
    { "cache-control": "public, max-age=300" },
  );
}
