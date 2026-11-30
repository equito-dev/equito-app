// The Elysium cron (snapshot + alerts) and what it feeds: /v1/elysium/history and POST /v1/elysium/alerts.
// Real Hyperliquid and DexScreener answers from 2026-11-30, Node's SQLite with every real migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createApp, type Env } from "../src/worker.ts";
import { HL_INFO } from "../src/hyperliquid.ts";
import type { D1Like, D1Statement } from "../src/store.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const HL = fixture("elysium-hl-xyz-2026-11-30.json");
const PAIRS = fixture("elysium-pairs-2026-11-30.json") as Record<string, unknown[]>;
const T0 = Date.UTC(2026, 10, 30, 10, 0, 0);
const MIGRATIONS = ["0001_market_data.sql", "0002_launches_alerts.sql", "0003_api_keys.sql", "0004_elysium_market.sql", "0005_elysium_launches.sql"];

function fakeD1(): { d1: D1Like; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  for (const m of MIGRATIONS) db.exec(readFileSync(new URL("../migrations/" + m, import.meta.url), "utf8"));
  const stmt = (sql: string, params: unknown[] = []): D1Statement => ({
    bind: (...v) => stmt(sql, v),
    run: async () => db.prepare(sql).run(...(params as any[])),
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as any[])) as T[] }),
    first: async <T>() => (db.prepare(sql).get(...(params as any[])) as T) ?? null,
  });
  return { db, d1: { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); return []; } } };
}

function setup() {
  const hooks: { url: string; body: string }[] = [];
  let t = T0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === HL_INFO) return Response.json(HL);
    const m = url.match(/\/token-pairs\/v1\/elysium\/(0x[0-9a-fA-F]{40})$/);
    if (m) return Response.json(PAIRS[m[1]] ?? []);
    if (url.startsWith("https://hooks.example.com/")) {
      hooks.push({ url, body: String(init?.body) });
      return new Response("ok");
    }
    throw new Error("unexpected fetch " + url);
  }) as typeof fetch;
  const app = createApp({ fetch: f, now: () => t });
  const { d1, db } = fakeD1();
  const env: Env = { DB: d1 };
  const call = async (path: string, init?: RequestInit) => {
    const res = await app(new Request("https://api.equito.pro" + path, { ...init, headers: { "cf-connecting-ip": "203.0.113.5", ...(init?.headers ?? {}) } }), env);
    return { status: res.status, body: (await res.json()) as any };
  };
  // Each cron run happens 10 minutes after the last, past every reader cache.
  const cron = async () => {
    const r = await app.cron(env);
    t += 10 * 60_000;
    return r!.snapshot!; // the Montra scan has no node here and fails on its own; launches have their own tests
  };
  return { call, cron, db, hooks };
}

test("the cron stores every token's numbers and a point for each token that has a price or a perp mark", async () => {
  const { cron, db } = setup();
  const r = await cron();
  assert.equal(r.tokens, 26);
  // The fixture has pools for 6 tokens and perps for NVDA, TSLA, MU, SP500 and SPCX: 13 tokens with a mark, plus
  // wSPYx (a pool, no perp). wQQQx and the tickers without a perp in the fixture have nothing to store.
  assert.equal(r.points, 14);
  assert.deepEqual(r.unavailable, []);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_stats").get() as any).n, 26);
  const w = db.prepare("SELECT * FROM elysium_stats WHERE symbol = 'wNVDAx'").get() as any;
  assert.deepEqual([w.ticker, w.price_usd, w.perp_mark, w.premium_pct, w.liquidity_usd], ["NVDA", 147.91, 147.1, 0.551, 32702.06]);
  const spy = db.prepare("SELECT * FROM elysium_stats WHERE symbol = 'wSPYx'").get() as any;
  assert.equal(spy.perp_mark, null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_points WHERE symbol = 'wQQQx'").get() as any).n, 0);
});

test("history: candles of one token from the cron's points; a ticker with several issuers names them", async () => {
  const { call, cron } = setup();
  await cron();
  await cron();
  await cron();
  const h = await call("/v1/elysium/history/wNVDAx?interval=1h&days=1");
  assert.equal(h.status, 200);
  assert.equal(h.body.count, 1);
  assert.deepEqual(h.body.candles[0], { t: "2026-11-30T10:00:00.000Z", open: 147.91, high: 147.91, low: 147.91, close: 147.91, perpClose: 147.1, liquidityUsd: 32702.06, points: 3 });
  const nvda = await call("/v1/elysium/history/NVDA");
  assert.equal(nvda.status, 400);
  assert.match(nvda.body.error.message, /wNVDAx, EQNVDA, eNVDA, scNVDA/);
  // eSNDK is the only SNDK token: fine, just no pool price to draw.
  assert.equal((await call("/v1/elysium/history/SNDK")).body.count, 0);
  assert.equal((await call("/v1/elysium/history/TAPE")).status, 404);
  assert.equal((await call("/v1/elysium/history/wNVDAx?interval=5m")).status, 400);
});

test("elysium alerts: created on a token symbol, fired once by the cron when crossed, read at /v1/alerts/{id}", async () => {
  const { call, cron, hooks } = setup();
  const make = (body: Record<string, unknown>) => call("/v1/elysium/alerts", { method: "POST", body: JSON.stringify({ op: "above", webhookUrl: "https://hooks.example.com/eq", ...body }) });
  const created = await make({ symbol: "wNVDAx", metric: "premium_pct", value: 0.5 });
  assert.equal(created.status, 201);
  assert.equal(created.body.alert.chain, "elysium");
  const id = created.body.alert.id;
  // Not a token symbol, or a Robinhood metric: refused.
  assert.equal((await make({ symbol: "NVDA", metric: "premium_pct", value: 1 })).body.error.code, "unknown_symbol");
  assert.equal((await make({ symbol: "wnvdax", metric: "premium_pct", value: 1 })).body.error.code, "unknown_symbol");
  assert.equal((await make({ symbol: "wNVDAx", metric: "dex_price", value: 1 })).body.error.code, "invalid_metric");

  const first = await cron();
  assert.deepEqual(first.alerts, { checked: 1, fired: 1 }); // premium 0.551% is above 0.5%
  assert.equal(hooks.length, 1);
  assert.equal(JSON.parse(hooks[0].body).value, 0.551);
  const second = await cron();
  assert.deepEqual(second.alerts, { checked: 1, fired: 0 }); // still above: no second webhook
  const read = await call(`/v1/alerts/${id}`);
  assert.equal(read.body.alert.met, true);
  assert.equal(read.body.alert.fired, 1);
});

test("without a database the cron does nothing and history answers 503", async () => {
  const app = createApp({ fetch: (async () => { throw new Error("no network"); }) as typeof fetch });
  assert.equal(await app.cron({}), null);
  assert.equal((await app(new Request("https://api.equito.pro/v1/elysium/history/wNVDAx"), {})).status, 503);
});

test("the site's Elysium board: priced tokens deepest first, hourly sparkline, free and cached", async () => {
  const { call, cron } = setup();
  await cron();
  await cron();
  const b = await call("/public/elysium-board");
  assert.equal(b.status, 200);
  // Only tokens with a pool price; the fixture prices 6 tokens.
  assert.equal(b.body.tokens.length, 6);
  const depths = b.body.tokens.map((t: any) => t.liquidityUsd);
  assert.deepEqual(depths, [...depths].sort((x: number, y: number) => y - x));
  const w = b.body.tokens.find((t: any) => t.symbol === "wNVDAx");
  assert.deepEqual(
    { ticker: w.ticker, issuer: w.issuer, priceUsd: w.priceUsd, perpMark: w.perpMark, premiumPct: w.premiumPct, spark: w.spark, changePct: w.changePct },
    { ticker: "NVDA", issuer: "xStocks", priceUsd: 147.91, perpMark: 147.1, premiumPct: 0.551, spark: [147.91], changePct: 0 },
  );
  assert.equal(b.body.updatedAt, "2026-11-30T10:10:00.000Z");
});
