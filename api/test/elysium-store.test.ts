// What the GitHub collector feeds (POST /internal/elysium/pairs: snapshot + alerts) and what that feeds:
// /v1/elysium/history, POST /v1/elysium/alerts, /public/elysium-board. Real Hyperliquid and DexScreener answers from
// 2026-11-30, Node's SQLite with every real migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { safeWebhook } from "../src/alerts.ts";
import { createApp, type Env } from "../src/worker.ts";
import { HL_INFO } from "../src/hyperliquid.ts";
import { STOCK_TOKENS } from "../src/elysium-tokens.ts";
import { fakeD1 } from "./fake-d1.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const HL = fixture("elysium-hl-xyz-2026-11-30.json");
const PAIRS = fixture("elysium-pairs-2026-11-30.json") as Record<string, unknown[]>;
const T0 = Date.UTC(2026, 10, 30, 10, 0, 0);
const KEY = "ingest-test-key-0123456789abcdef0123456789"; // keys under 32 characters are refused
// One collector run's body: every listed token's DexScreener answer ([] when it has no pools).
const ALL_PAIRS = Object.fromEntries(STOCK_TOKENS.map((t) => [t.address, PAIRS[t.address] ?? []]));

function setup() {
  const hooks: { url: string; body: string; sig: string }[] = [];
  let t = T0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === HL_INFO) return Response.json(HL);
    if (url.startsWith("https://hooks.example.com/")) {
      hooks.push({ url, body: String(init?.body), sig: new Headers(init?.headers).get("equito-signature") ?? "" });
      return new Response("ok");
    }
    throw new Error("unexpected fetch " + url); // never DexScreener: the collector sends its answers
  }) as typeof fetch;
  const app = createApp({ fetch: f, now: () => t });
  const { d1, db } = fakeD1();
  const env: Env = { DB: d1, INGEST_KEY: KEY };
  const call = async (path: string, init?: RequestInit) => {
    const res = await app(new Request("https://api.equito.pro" + path, { ...init, headers: { "cf-connecting-ip": "203.0.113.5", ...(init?.headers ?? {}) } }), env);
    return { status: res.status, body: (await res.json()) as any };
  };
  const ingest = (pairs: unknown, key = KEY) =>
    call("/internal/elysium/pairs", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ pairs }) });
  // Each collector run happens 10 minutes after the last, past every reader cache.
  const cron = async () => {
    const r = await ingest(ALL_PAIRS);
    assert.equal(r.status, 200);
    t += 10 * 60_000;
    return r.body.snapshot;
  };
  return { call, cron, ingest, db, hooks };
}

test("a collector run stores every token's numbers and a point for each token that has a price or a perp mark", async () => {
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
  // The webhook is signed with the secret handed out once at creation.
  const [, ts, v1] = hooks[0].sig.match(/^t=(\d+),v1=([0-9a-f]{64})$/)!;
  assert.equal(v1, createHmac("sha256", created.body.webhookSecret).update(`${ts}.${hooks[0].body}`).digest("hex"));
  const read = await call(`/v1/alerts/${id}`);
  assert.equal(read.body.alert.met, true);
  assert.equal(read.body.alert.fired, 1);
  assert.equal((await call(`/v1/alerts/${id}`, { method: "DELETE" })).status, 200);
  assert.equal((await call(`/v1/alerts/${id}`)).status, 404);
});

test("safeWebhook takes public https host names only", () => {
  assert.ok(safeWebhook("https://hooks.example.com/equito"));
  for (const bad of ["http://hooks.example.com", "https://localhost/x", "https://10.0.0.1/x", "https://[::1]/x", "https://intranet/x", "https://user:pw@example.com/x", "nope"]) {
    assert.equal(safeWebhook(bad), null, bad);
  }
});

test("the pairs door: key checked, unlisted tokens ignored, stored answers served, v4 pools without a key named", async () => {
  const { call, ingest, db } = setup();
  assert.equal((await ingest(ALL_PAIRS, "wrong")).status, 401);
  assert.equal((await ingest({ "0x000000000000000000000000000000000000dEaD": [] })).body.error.code, "invalid_pairs");
  const r = await ingest(ALL_PAIRS);
  assert.equal(r.body.tokens, 26);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_pairs").get() as any).n, 26);
  // Every trusted v4 pool in the fixture still needs its PoolKey.
  assert.ok(r.body.missingKeys.includes("0x3c916432c8fe3ad1faaee2223e8d1e3fb3a3894ce93218a86e69884efcc229dc"));
  assert.ok(r.body.missingKeys.every((id: string) => /^0x[0-9a-f]{64}$/.test(id)));
  // The live endpoints now read these stored answers.
  const s = await call("/v1/elysium/stats/wNVDAx");
  assert.equal(s.body.tokens[0].priceUsd, 147.91);
  const off = await createApp({ fetch: (async () => { throw new Error("no network"); }) as typeof fetch })(
    new Request("https://api.equito.pro/internal/elysium/pairs", { method: "POST", body: "{}" }), {},
  );
  assert.equal(off.status, 503);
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

test("the site's Elysium stats page: every priced token deepest first, median premium from $1K pools, Montra launches", async () => {
  const { call, cron, db } = setup();
  await cron();
  const insert = db.prepare(
    "INSERT INTO elysium_launches (token, pool_id, creator, quote, quote_symbol, block, created_at, tx, symbol, name, fee_locked, seen_at) VALUES (?, '0x', '0xc', '0x0', 'HYPE', 1, ?, '0x', ?, ?, 0, 0)",
  );
  insert.run("0xnew", T0 - 3600_000, "NEW", "Newest");
  insert.run("0xmid", T0 - 5 * 3600_000, "MID", null);
  insert.run("0xold", T0 - 30 * 3600_000, "OLD", "Too old for the 24h count");
  const o = await call("/public/elysium-overview");
  assert.equal(o.status, 200);
  // Fixture pools: 6 priced tokens from 3 issuers. Premiums of the 4 pools with $1K+ depth: 0.302, 0.367, 0.467, 0.551
  // -> median 0.417. scNVDA ($71 deep, +1.067%) stays out of the median but in the list.
  assert.deepEqual(o.body.totals, { tokens: 26, tokensWithPool: 6, issuersWithPool: 3, liquidityUsd: 126813, medianPremiumPct: 0.417, premiumPools: 4, launches24h: 2 });
  assert.deepEqual(o.body.pools.map((p: any) => p.symbol), ["wSPYx", "wNVDAx", "EQNVDA", "EQSPCX", "EQTSLA", "scNVDA"]);
  assert.deepEqual(o.body.pools[2], { symbol: "EQNVDA", ticker: "NVDA", name: "NVIDIA", issuer: "EQX Labs", priceUsd: 147.64, perpMark: 147.1, premiumPct: 0.367, liquidityUsd: 27848.66 });
  assert.deepEqual(o.body.newestLaunches.map((l: any) => l.symbol), ["NEW", "MID", "OLD"]);
  assert.equal(o.body.newestLaunches[0].createdAt, "2026-11-30T09:00:00.000Z");
  assert.equal(o.body.updatedAt, "2026-11-30T10:00:00.000Z");
});
