// Elysium swaps without the network: the v4 swap input layout this router reads, PoolKeys from real Initialize logs,
// and the trade-build checks. The live proof (eth_simulateV1 of every built transaction, recipient balance read after)
// is scripted outside the test suite because it needs the chain; results of 2026-11-30 are in the PR description.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeAbiParameters } from "viem";
import { Chain } from "../src/chain.ts";
import { POOL_MANAGER, poolKeyOf, storedKeys, v4SwapInput } from "../src/elysium-swap.ts";
import { fakeD1 } from "./fake-d1.ts";
import { ELYSIUM_RPC, ELYSIUM_USDC } from "../src/elysium-tokens.ts";
import { createApp } from "../src/worker.ts";

const W = "0x11265018bF2d5a99fb71EFaE73aD670203C1dF44";
const HYPE_POOL = "0x3c916432c8fe3ad1faaee2223e8d1e3fb3a3894ce93218a86e69884efcc229dc";
const USDC_POOL = "0x6547eea17cc285cac8310de7e87f41e0b172b8609c17e38fbfd81cd30c81f7bc";
const LOGS = JSON.parse(readFileSync(new URL("./fixtures/elysium-v4-initialize-2026-11-30.json", import.meta.url), "utf8")) as { topics: string[]; data: string }[];
const RECIPIENT = "0x00000000000000000000000000000000000e9018";

// A node that answers eth_getLogs for the PoolManager's Initialize event from the saved logs (optionally altered).
function logsChain(alter: (l: { topics: string[]; data: string }) => { topics: string[]; data: string } = (l) => l) {
  let calls = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), ELYSIUM_RPC);
    const batch = JSON.parse(String(init?.body)) as { id: number; method: string; params: any[] }[];
    return Response.json(batch.map((c) => {
      calls++;
      assert.equal(c.method, "eth_getLogs");
      assert.equal(c.params[0].address, POOL_MANAGER);
      return { jsonrpc: "2.0", id: c.id, result: LOGS.map(alter).filter((l) => l.topics[1] === c.params[0].topics[1]) };
    }));
  }) as typeof fetch;
  return { chain: new Chain(ELYSIUM_RPC, f, 1, "Elysium"), calls: () => calls };
}

test("the v4 swap input carries minHopPriceX36 before hookData, as this router reads it", () => {
  const key = { currency0: W, currency1: ELYSIUM_USDC, fee: 0x800000, tickSpacing: 50, hooks: "0xd4410c4cB192892320fA370367aF7A98510e3dE3" };
  const [actions, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], v4SwapInput(key, false, 100_000_000n, 665n, RECIPIENT));
  assert.equal(actions, "0x060c0e"); // swap exact in single, settle all, take
  // 12 words like the real USDC swap 0x92b659af…: offset, PoolKey (5), zeroForOne, amountIn, amountOutMinimum,
  // minHopPriceX36 = 0, hookData offset (0x140), hookData length 0. With 11 words every USDC swap reverted.
  const words = params[0].slice(2).match(/.{64}/g)!;
  assert.equal(words.length, 12);
  assert.equal(BigInt("0x" + words[9]), 0n);
  assert.equal(BigInt("0x" + words[10]), 0x140n);
  const [cin, max] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], params[1]);
  assert.equal(cin, ELYSIUM_USDC); // zeroForOne false: currency1 goes in
  assert.equal(max, 100_000_000n);
  const [cout, to, amount] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], params[2]);
  assert.deepEqual([cout, to.toLowerCase(), amount], [W, RECIPIENT, 0n]); // the whole output, to the recipient
});

test("PoolKeys come from the real Initialize log, are checked against the pool id, and are cached", async () => {
  const { chain, calls } = logsChain();
  const hype = (await poolKeyOf(chain, HYPE_POOL))!;
  assert.deepEqual(hype, { currency0: "0x0000000000000000000000000000000000000000", currency1: W, fee: 3000, tickSpacing: 60, hooks: "0x0000000000000000000000000000000000000000" });
  const usdc = (await poolKeyOf(chain, USDC_POOL))!;
  assert.equal(usdc.fee, 0x800000); // dynamic fee, set by the hook
  assert.equal(usdc.tickSpacing, 50);
  assert.equal(usdc.hooks.toLowerCase(), "0xd4410c4cb192892320fa370367af7a98510e3de3");
  await poolKeyOf(chain, HYPE_POOL);
  assert.equal(calls(), 2); // the second read of the same pool came from the cache
  assert.equal(await poolKeyOf(chain, "0x" + "ab".repeat(32)), null);
});

test("a log whose fields do not hash back to the pool id is not trusted", async () => {
  // A log that claims a pool id its fields do not hash to (here: the HYPE pool's key under another id).
  const tampered = logsChain((l) => ({ ...l, topics: [l.topics[0], "0x" + "cd".repeat(31) + "00", l.topics[2], l.topics[3]] }));
  assert.equal(await poolKeyOf(tampered.chain, "0x" + "cd".repeat(31) + "00"), null);
});

test("trade build refuses what it cannot route before touching the network", async () => {
  const app = createApp({ fetch: (async () => { throw new Error("no network in this test"); }) as typeof fetch });
  const post = async (body: unknown) => {
    const res = await app(new Request("https://api.equito.pro/v1/elysium/trade/build", { method: "POST", body: JSON.stringify(body) }), {});
    return `${res.status} ${((await res.json()) as any).error.code}`;
  };
  const base = { symbol: "wNVDAx", side: "buy", amount: "10", recipient: RECIPIENT };
  assert.equal(await post({ ...base, symbol: "NVDA" }), "400 pick_token");
  assert.equal(await post({ ...base, symbol: "TAPE" }), "404 unknown_symbol");
  assert.equal(await post({ ...base, with: "ETH" }), "400 invalid_with");
  assert.equal(await post({ ...base, side: "hold" }), "400 invalid_side");
  assert.equal(await post({ ...base, amount: "-1" }), "400 invalid_amount");
  assert.equal(await post({ ...base, recipient: "0x12" }), "400 invalid_recipient");
  assert.equal(await post({ ...base, slippageBps: 900 }), "400 invalid_slippage");
});

test("the pool-keys door stores only keys that hash to their pool id, and reads them back from D1", async () => {
  const usdc = (await poolKeyOf(logsChain().chain, USDC_POOL))!;
  const { d1, db } = fakeD1();
  const stored = () => (db.prepare("SELECT COUNT(*) AS n FROM elysium_pool_keys").get() as any).n;
  const KEY = "ingest-test-key-0123456789abcdef0123456789";
  const app = createApp({ fetch: (async () => { throw new Error("no network in this test"); }) as typeof fetch });
  const post = async (keys: unknown[]) => {
    const res = await app(new Request("https://api.equito.pro/internal/elysium/pool-keys", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ keys }) }), { DB: d1, INGEST_KEY: KEY });
    return { status: res.status, body: (await res.json()) as any };
  };
  // A key under another pool's id (a wrong fee here) is refused, and so is the whole batch it came in.
  const bad = await post([{ poolId: USDC_POOL, ...usdc }, { poolId: HYPE_POOL, ...usdc }]);
  assert.equal(bad.body.error.code, "invalid_keys");
  assert.equal(stored(), 0);
  assert.deepEqual((await post([{ poolId: USDC_POOL, ...usdc }])).body, { ok: true, keys: 1 });
  assert.equal(stored(), 1);
  // Read back from D1. (Keys are hash-checked, so the per-isolate cache is shared with chain lookups; the row matters.)
  const row = db.prepare("SELECT * FROM elysium_pool_keys").get() as any;
  assert.deepEqual([row.currency0, row.fee, row.tick_spacing, row.hooks], [usdc.currency0, usdc.fee, usdc.tickSpacing, usdc.hooks]);
  assert.deepEqual(await storedKeys(d1)(USDC_POOL), usdc);
  assert.equal(await storedKeys(d1)("0x" + "ab".repeat(32)), null);
});
