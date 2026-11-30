// Elysium data layer against real answers saved on 2026-11-30: DexScreener's token-pairs for seven listed tokens
// (wNVDAx alone sits in 23 pools, most of them memecoins or unnamed hooks) and five Hyperliquid xyz perps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ISSUERS, STOCK_TOKENS, tickers, tokenByAddress, tokensFor } from "../src/elysium-tokens.ts";
import { Hyperliquid, HL_INFO, parsePerps } from "../src/hyperliquid.ts";
import { ElysiumPools, dexscreenerPairs, trustedPools } from "../src/elysium-pools.ts";
import { allStocks, stockView } from "../src/elysium.ts";
import { createApp } from "../src/worker.ts";
import { ELYSIUM_RPC, ELYSIUM_USDC } from "../src/elysium-tokens.ts";
import { MULTICALL3 } from "../src/chain.ts";
import { fakeD1, seedPairs } from "./fake-d1.ts";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, isAddress, multicall3Abi } from "viem";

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
const readers = (f: typeof fetch, now = () => 1_796_000_000_000) => ({ hl: new Hyperliquid(f, now), pools: new ElysiumPools({ source: dexscreenerPairs(f), now }), now });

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

// ---- /v1/elysium/... through the real worker (no free tier bound, so calls run unmetered as in local dev) ----
// The Worker reads pools from D1 (what the collector stored), never from DexScreener: its fetch refuses that address.

const HOLDER = "0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136";
const ENVDA = "0x9dAe1f59AA4A4b2352D7EA26e6d19455a380Eb82";
// A fake Elysium node that answers Multicall3 aggregate3 like the real one: balanceOf per token from `balances`,
// getEthBalance = 1 HYPE. `drop` makes that token's call fail inside the multicall (success: false).
function elysiumApp(balances: Record<string, bigint>, opts: { drop?: string; pairsAt?: number } = {}) {
  const { f: market } = fakeFetch();
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("dexscreener")) throw new Error("the Worker must not call DexScreener");
    if (String(input) !== ELYSIUM_RPC) return market(input, init);
    const batch = JSON.parse(String(init?.body)) as { id: number; method: string; params: any[] }[];
    return Response.json(batch.map((c) => {
      assert.equal(c.method, "eth_call");
      assert.equal(String(c.params[0].to).toLowerCase(), MULTICALL3.toLowerCase());
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: c.params[0].data });
      const out = (args[0] as readonly { target: string; callData: `0x${string}` }[]).map(({ target, callData }) => {
        const t = target.toLowerCase();
        if (t === opts.drop?.toLowerCase()) return { success: false, returnData: "0x" as const };
        const v = t === MULTICALL3.toLowerCase() ? 10n ** 18n : Object.entries(balances).find(([a]) => a.toLowerCase() === t)?.[1] ?? 0n;
        assert.ok(callData.length > 10);
        return { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [v]) };
      });
      return { jsonrpc: "2.0", id: c.id, result: encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: out }) };
    }));
  }) as typeof fetch;
  const app = createApp({ fetch: f, now: () => 1_796_000_000_000 });
  const { d1, db } = fakeD1();
  seedPairs(db, PAIRS, opts.pairsAt ?? 1_796_000_000_000 - 60_000);
  return async (path: string) => {
    const res = await app(new Request("https://api.equito.pro" + path), { DB: d1 });
    return { status: res.status, body: (await res.json()) as any };
  };
}

test("elysium assets: the whole list, one ticker, unknown and malformed queries", async () => {
  const get = elysiumApp({});
  const all = await get("/v1/elysium/assets");
  assert.equal(all.body.count, 26);
  assert.equal(all.body.assets[0].issuerName, "xStocks");
  assert.deepEqual((await get("/v1/elysium/assets/nvda")).body.assets.map((a: any) => a.symbol), ["wNVDAx", "EQNVDA", "eNVDA", "scNVDA"]);
  assert.equal((await get("/v1/elysium/assets/TAPE")).status, 404);
  assert.equal((await get("/v1/elysium/assets/%3Cx%3E")).status, 400);
  assert.equal((await get("/v1/elysium/nope")).status, 404);
});

test("elysium prices and stats: perp mark, 24h change, premium per token, sorted board", async () => {
  const get = elysiumApp({});
  const p = (await get("/v1/elysium/prices/NVDA")).body;
  assert.equal(p.perp.market, "xyz:NVDA");
  assert.equal(p.perp.mark, 147.1);
  assert.equal(typeof p.perp.change24hPct, "number");
  assert.deepEqual(p.tokens.map((t: any) => [t.symbol, t.premiumPct]), [["wNVDAx", 0.551], ["EQNVDA", 0.367], ["scNVDA", 1.067], ["eNVDA", null]]);
  const s = (await get("/v1/elysium/stats/wNVDAx")).body;
  assert.equal(s.tokens.length, 1);
  assert.equal(s.tokens[0].pools.length, 6);
  const board = (await get("/v1/elysium/stats?sort=premium")).body;
  assert.equal(board.count, 26);
  const prem = board.rows.filter((r: any) => r.premiumPct !== null).map((r: any) => Math.abs(r.premiumPct));
  assert.deepEqual(prem, [...prem].sort((a, b) => b - a));
  assert.equal(typeof board.rows[0].pools, "number"); // a count, not the pool list
  assert.equal((await get("/v1/elysium/stats?sort=volume")).status, 400);
});

test("elysium portfolio: pool price when there is a pool, perp mark when not, USDC counted, HYPE listed", async () => {
  const get = elysiumApp({ "0x11265018bF2d5a99fb71EFaE73aD670203C1dF44": 2n * 10n ** 18n, [ENVDA]: 10n ** 18n, [ELYSIUM_USDC]: 5_000_000n });
  const r = await get(`/v1/elysium/portfolio/${HOLDER}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.holdings.map((h: any) => [h.symbol, h.balance, h.price, h.priceSource, h.valueUsd]), [
    ["wNVDAx", 2, 147.91, "pool", 295.82],
    ["eNVDA", 1, 147.1, "perp", 147.1],
  ]);
  assert.equal(r.body.usdc, 5);
  assert.equal(r.body.hype, 1);
  assert.equal(r.body.totalUsd, 447.92);
  assert.equal((await get("/v1/elysium/portfolio/0x123")).status, 400);
});

test("elysium portfolio: a balance the node did not answer fails loudly instead of reading as zero", async () => {
  const get = elysiumApp({ [ENVDA]: 10n ** 18n }, { drop: ENVDA });
  const r = await get(`/v1/elysium/portfolio/${HOLDER}`);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "chain_unavailable");
});

test("elysium research maps a token to its company ticker (503 here: no SEC contact set)", async () => {
  const get = elysiumApp({});
  assert.equal((await get("/v1/elysium/research/wNVDAx")).body.error.code, "research_off");
  assert.equal((await get("/v1/elysium/research/TAPE")).status, 404);
});

test("stored pool answers older than 3 hours are not served as current prices", async () => {
  const get = elysiumApp({}, { pairsAt: 1_796_000_000_000 - 3 * 3600_000 - 1 });
  const s = (await get("/v1/elysium/stats/wNVDAx")).body;
  assert.deepEqual(s.unavailable, ["pools:wNVDAx"]);
  assert.equal(s.tokens[0].priceUsd, null);
  assert.equal(s.perp.mark, 147.1); // Hyperliquid is still read live
});
