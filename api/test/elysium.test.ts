// Elysium data layer against real answers saved on 2026-11-30: DexScreener's token-pairs for seven listed tokens
// (wNVDAx alone sits in 23 pools, most of them memecoins or unnamed hooks) and five Hyperliquid xyz perps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAddress } from "viem";
import { ISSUERS, STOCK_TOKENS, tickers, tokenByAddress, tokensFor } from "../src/elysium-tokens.ts";
import { Hyperliquid, HL_INFO, parsePerps } from "../src/hyperliquid.ts";
import { ElysiumPools, trustedPools } from "../src/elysium-pools.ts";
import { allStocks, stockView } from "../src/elysium.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const HL = fixture("elysium-hl-xyz-2026-11-30.json");
const PAIRS = fixture("elysium-pairs-2026-11-30.json") as Record<string, unknown[]>;
const WNVDAX = "0x11265018bF2d5a99fb71EFaE73aD670203C1dF44";

type Calls = { hl: number; pools: string[] };
function fakeFetch(opts: { hlDown?: boolean; poolsDown?: string[] } = {}) {
  const calls: Calls = { hl: 0, pools: [] };
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === HL_INFO) {
      calls.hl++;
      assert.equal(init?.method, "POST");
      assert.deepEqual(JSON.parse(String(init?.body)), { type: "metaAndAssetCtxs", dex: "xyz" });
      return opts.hlDown ? new Response("busy", { status: 429 }) : Response.json(HL);
    }
    const m = url.match(/^https:\/\/api\.dexscreener\.com\/token-pairs\/v1\/elysium\/(0x[0-9a-fA-F]{40})$/);
    if (m) {
      calls.pools.push(m[1]);
      if (opts.poolsDown?.includes(m[1])) return new Response("", { status: 500 });
      // DexScreener answers [] for a token with no pools; tokens not in the fixture are treated the same.
      return Response.json(PAIRS[m[1]] ?? []);
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { f, calls };
}
const readers = (f: typeof fetch, now = () => 1_796_000_000_000) => ({ hl: new Hyperliquid(f, now), pools: new ElysiumPools(f, now), now });

test("the registry: 26 tokens, valid checksummed addresses, no duplicates, every perp is an xyz market", () => {
  assert.equal(STOCK_TOKENS.length, 26);
  const addrs = STOCK_TOKENS.map((t) => t.address.toLowerCase());
  assert.equal(new Set(addrs).size, addrs.length);
  assert.equal(new Set(STOCK_TOKENS.map((t) => t.symbol)).size, STOCK_TOKENS.length);
  for (const t of STOCK_TOKENS) {
    assert.ok(isAddress(t.address, { strict: true }), `${t.symbol} checksum`);
    assert.equal(t.backing, ISSUERS[t.issuer].backing);
    if (t.perp !== null) assert.equal(t.perp, `xyz:${t.ticker}`);
  }
  // Perp-backed issuers always have their perp; only the two ETF xStocks have none.
  assert.deepEqual(STOCK_TOKENS.filter((t) => t.perp === null).map((t) => t.symbol), ["wSPYx", "wQQQx"]);
});

test("lookups: a ticker gives every issuer, a symbol or address gives one token, case does not matter", () => {
  assert.deepEqual(tokensFor("nvda").map((t) => t.symbol), ["wNVDAx", "EQNVDA", "eNVDA", "scNVDA"]);
  assert.deepEqual(tokensFor("WNVDAX").map((t) => t.symbol), ["wNVDAx"]);
  assert.deepEqual(tokensFor(WNVDAX.toLowerCase()).map((t) => t.symbol), ["wNVDAx"]);
  assert.equal(tokenByAddress(WNVDAX.toUpperCase().replace("0X", "0x"))?.symbol, "wNVDAx");
  assert.deepEqual(tokensFor("TAPE"), []);
  assert.deepEqual(tokensFor("  "), []);
  assert.ok(tickers().includes("SPCX") && tickers().length === 16);
});

test("Hyperliquid's answer parses into marks keyed by market", () => {
  const perps = parsePerps(HL);
  assert.equal(perps.size, 5);
  const nvda = perps.get("xyz:NVDA")!;
  assert.equal(nvda.mark, 147.1);
  assert.ok(nvda.oracle! > 0 && nvda.volume24hUsd! > 0 && nvda.openInterestUsd! > 0);
  assert.equal(parsePerps({}).size, 0);
  assert.equal(parsePerps([{ universe: [{ name: "xyz:X" }] }, [{ markPx: "nope" }]]).size, 0);
});

test("only real pools count: memecoins, unnamed hooks and odd quotes are dropped", () => {
  const p = trustedPools(WNVDAX, PAIRS[WNVDAX]);
  // 23 listed: 13 memecoins quoted in wNVDAx, 2 unnamed hook contracts, 1 NEST pool, 1 DEATH pool with no price.
  assert.equal(p.pools.length, 6);
  assert.ok(p.pools.every((x) => ["HYPE", "USDC", "WHYPE"].includes(x.quote)));
  assert.ok(p.pools.every((x) => /^(uniswap|ramses) v\d$/.test(x.dex)));
  assert.equal(p.priceUsd, 147.91); // the $21.9K HYPE pool, not the $18.3K NEST one at 144.89
  assert.equal(Math.round(p.liquidityUsd * 100) / 100, 32702.06);
  assert.equal(Math.round(p.volume24hUsd * 100) / 100, 16376.88);
  assert.deepEqual(trustedPools("0x9dAe1f59AA4A4b2352D7EA26e6d19455a380Eb82", []), { priceUsd: null, liquidityUsd: 0, volume24hUsd: 0, pools: [] });
  assert.equal(trustedPools(WNVDAX, { error: "x" }).pools.length, 0);
});

test("NVDA on Elysium: four issuers, deepest first, premium against the xyz:NVDA mark", async () => {
  const { f } = fakeFetch();
  const v = (await stockView("NVDA", readers(f)))!;
  assert.equal(v.ticker, "NVDA");
  assert.equal(v.perp?.mark, 147.1);
  assert.deepEqual(v.unavailable, []);
  assert.deepEqual(v.tokens.map((t) => t.symbol), ["wNVDAx", "EQNVDA", "scNVDA", "eNVDA"]);
  const [w, eq, sc, e] = v.tokens;
  assert.equal(w.premiumPct, 0.551); // 147.91 vs 147.10
  assert.equal(eq.priceUsd, 147.64);
  assert.equal(eq.liquidityUsd, 27848.66);
  assert.equal(sc.liquidityUsd, 71.25);
  assert.equal(sc.volume24hUsd, 0); // DexScreener gives no volume for it
  assert.equal(e.priceUsd, null); // Tape's eNVDA has no pool at all
  assert.equal(e.premiumPct, null);
  assert.equal(e.liquidityUsd, 0);
  assert.equal(w.issuerName, "xStocks");
  assert.equal(e.backing, "perp");
  assert.equal(v.readAt, "2026-11-30T00:53:20.000Z");
});

test("a token without a perp has a price but no premium; SPCX compares to xyz:SPCX", async () => {
  const { f } = fakeFetch();
  const spy = (await stockView("wSPYx", readers(f)))!;
  assert.equal(spy.perp, null);
  assert.equal(spy.tokens[0].priceUsd, 737.47);
  assert.equal(spy.tokens[0].premiumPct, null);
  const spcx = (await stockView("SPCX", readers(f)))!;
  assert.equal(spcx.tokens[0].priceUsd, 131.18);
  assert.equal(spcx.tokens[0].premiumPct, 0.467); // 131.18 vs 130.57; the DEATH-quoted pool is ignored
  assert.equal(await stockView("TAPE", readers(f)), null);
});

test("one source down does not hide the rest", async () => {
  const hlDown = (await stockView("NVDA", readers(fakeFetch({ hlDown: true }).f)))!;
  assert.deepEqual(hlDown.unavailable, ["hyperliquid"]);
  assert.equal(hlDown.perp, null);
  assert.equal(hlDown.tokens.find((t) => t.symbol === "wNVDAx")!.priceUsd, 147.91);
  assert.ok(hlDown.tokens.every((t) => t.premiumPct === null));

  const poolDown = (await stockView("NVDA", readers(fakeFetch({ poolsDown: [WNVDAX] }).f)))!;
  assert.deepEqual(poolDown.unavailable, ["pools:wNVDAx"]);
  const w = poolDown.tokens.find((t) => t.symbol === "wNVDAx")!;
  assert.equal(w.priceUsd, null);
  assert.equal(w.pools, null);
  assert.equal(poolDown.tokens[0].symbol, "EQNVDA"); // the unread token sorts last
  assert.equal(poolDown.tokens.at(-1)!.symbol, "wNVDAx");
});

test("reads are cached: Hyperliquid 15 s, pools 30 s", async () => {
  const { f, calls } = fakeFetch();
  let t = 1_796_000_000_000;
  const r = readers(f, () => t);
  await stockView("NVDA", r);
  await stockView("wNVDAx", r);
  assert.equal(calls.hl, 1);
  assert.equal(calls.pools.length, 4);
  t += 16_000;
  await stockView("wNVDAx", r);
  assert.equal(calls.hl, 2);
  assert.equal(calls.pools.length, 4);
  t += 15_000;
  await stockView("wNVDAx", r);
  assert.equal(calls.pools.length, 5);
});

test("the full board groups all 26 tokens under 16 tickers with one Hyperliquid read", async () => {
  const { f, calls } = fakeFetch();
  const all = await allStocks(readers(f));
  assert.equal(all.length, 16);
  assert.equal(all.reduce((n, v) => n + v.tokens.length, 0), 26);
  assert.equal(calls.hl, 1);
  assert.equal(calls.pools.length, 26);
  assert.deepEqual(all.find((v) => v.ticker === "NVDA")!.tokens.length, 4);
});
