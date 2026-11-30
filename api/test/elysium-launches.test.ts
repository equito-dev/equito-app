// Montra launches on Elysium: the collector's read of TokenLaunched logs (readMontra), what the Worker stores
// (storeLaunches, POST /internal/elysium/launches) and GET /v1/elysium/launches. Real logs and real
// ERC-20 answers from 2026-11-30 (34 launches, quotes in HYPE, EQTSLA and KNTQ), served by a fake node; Node's SQLite with
// every real migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, multicall3Abi } from "viem";
import { Chain, MULTICALL3 } from "../src/chain.ts";
import { MONTRA_FACTORY, TOKEN_LAUNCHED, parseLaunches, readMontra, storeLaunches } from "../src/elysium-launches.ts";
import { collectElysium } from "../collector/elysium.ts";
import { ELYSIUM_RPC } from "../src/elysium-tokens.ts";
import { createApp, type Env } from "../src/worker.ts";
import type { D1Like } from "../src/store.ts";
import { fakeD1 } from "./fake-d1.ts";

type Log = { address: string; topics: string[]; data: string; blockNumber: string; blockTimestamp: string; transactionHash: string; removed: boolean };
const FIX = JSON.parse(readFileSync(new URL("./fixtures/elysium-montra-2026-11-30.json", import.meta.url), "utf8")) as {
  head: number; logs: Log[]; erc20: Record<string, { symbol: string | null; name: string | null; decimals: number | null }>;
};
const KEY = "ingest-test-key-0123456789abcdef0123456789";
const LAST_TS = Math.max(...FIX.logs.map((l) => parseInt(l.blockTimestamp, 16))) * 1000;
const NOW = LAST_TS + 60_000;


// An Elysium node: head block, the factory's logs in the asked range, and Multicall3 reads of symbol/name/decimals.
function fakeNode(opts: { head?: number; logs?: Log[]; failLogs?: boolean } = {}) {
  const ranges: [number, number][] = [];
  const state = { head: opts.head ?? FIX.head, logs: opts.logs ?? FIX.logs, failLogs: opts.failLogs ?? false };
  const answer = (c: { method: string; params: any[] }): unknown => {
    if (c.method === "eth_blockNumber") return "0x" + state.head.toString(16);
    if (c.method === "eth_getLogs") {
      const q = c.params[0];
      assert.equal(q.address, MONTRA_FACTORY);
      assert.deepEqual(q.topics, [TOKEN_LAUNCHED]);
      const [from, to] = [parseInt(q.fromBlock, 16), parseInt(q.toBlock, 16)];
      ranges.push([from, to]);
      if (state.failLogs) return undefined;
      return state.logs.filter((l) => parseInt(l.blockNumber, 16) >= from && parseInt(l.blockNumber, 16) <= to);
    }
    if (c.method === "eth_call" && c.params[0].to === MULTICALL3) {
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: c.params[0].data });
      const results = (args![0] as readonly { target: string; callData: `0x${string}` }[]).map(({ target, callData }) => {
        const { functionName } = decodeFunctionData({ abi: erc20Abi, data: callData });
        const v = FIX.erc20[target.toLowerCase()]?.[functionName as "symbol" | "name" | "decimals"];
        if (v === undefined || v === null) return { success: false, returnData: "0x" as const };
        return { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName: functionName as "symbol", result: v as string }) };
      });
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
    }
    throw new Error("unexpected call " + c.method);
  };
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== ELYSIUM_RPC) throw new Error("unexpected fetch " + String(input));
    const batch = JSON.parse(String(init?.body)) as { id: number; method: string; params: any[] }[];
    return Response.json(batch.map((c) => {
      const result = answer(c);
      return result === undefined ? { jsonrpc: "2.0", id: c.id, error: { code: -32000, message: "execution error" } } : { jsonrpc: "2.0", id: c.id, result };
    }));
  }) as typeof fetch;
  return { f, chain: new Chain(ELYSIUM_RPC, f, 1, "Elysium"), ranges, state };
}

// One collector step against the database directly: read after the stored cursor, store what was read.
async function scanMontra(d1: D1Like, chain: Chain, now: () => number) {
  const row = await d1.prepare("SELECT block FROM elysium_cursors WHERE name = 'montra'").first<{ block: number }>();
  const r = await readMontra(chain, row?.block ?? null);
  if (r.to >= r.from) await storeLaunches(d1, r.to, r.launches, now);
  return { from: r.from, to: r.to, launches: r.launches.length, behind: r.behind };
}

test("the first scan reads ~3 hours back, names every launch and stores what the launch buy spent", async () => {
  const { d1, db } = fakeD1();
  const node = fakeNode();
  const r = await scanMontra(d1, node.chain, () => NOW);
  const head = FIX.head - 3; // a few blocks behind head
  assert.deepEqual(node.ranges, [[head - 100_000 + 1, head]]);
  const inRange = FIX.logs.filter((l) => parseInt(l.blockNumber, 16) <= head).length;
  assert.deepEqual(r, { from: head - 100_000 + 1, to: head, launches: inRange, behind: 0 });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_launches").get() as any).n, inRange);

  const tensiq = db.prepare("SELECT * FROM elysium_launches WHERE token = '0xc45eeafb1ed4a662ef2456121a2c81be7c7190b4'").get() as any;
  assert.deepEqual(
    [tensiq.symbol, tensiq.name, tensiq.quote_symbol, tensiq.first_buy_in, tensiq.first_buy_supply_pct, tensiq.fee_locked, tensiq.creator, tensiq.block],
    ["TENSIQ", "Tensiq", "HYPE", 1, 2.2658, 0, "0x6411365e5508c56381221282afdfba6ef6a4f269", 0xd13f74],
  );
  assert.equal(tensiq.created_at, 0x6b0d7af2 * 1000);
  // An ERC-20 quote: its own symbol, and the buy scaled by its decimals (EQTSLA has 8).
  const eqtsla = db.prepare("SELECT * FROM elysium_launches WHERE quote = '0x7559191f12413d122493fe43de6d0b4544c6579f'").get() as any;
  assert.equal(eqtsla.quote_symbol, "EQTSLA");
  const log = FIX.logs.find((l) => parseLaunches([l])[0]?.token === eqtsla.token)!;
  assert.equal(eqtsla.first_buy_in, Number(parseLaunches([log])[0].firstBuyIn) / 1e8);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_launches WHERE quote_symbol = 'KNTQ'").get() as any).n, 5);
});

test("later scans start after the cursor, store nothing twice, and a failed read leaves the cursor alone", async () => {
  const { d1, db } = fakeD1();
  const node = fakeNode({ head: FIX.head - 2000 });
  const first = await scanMontra(d1, node.chain, () => NOW);
  const again = await scanMontra(d1, node.chain, () => NOW);
  assert.deepEqual(again, { from: first.to + 1, to: first.to, launches: 0, behind: 0 });
  node.state.head = FIX.head + 10;
  const next = await scanMontra(d1, node.chain, () => NOW);
  assert.deepEqual(node.ranges.at(-1), [first.to + 1, FIX.head + 7]);
  assert.equal(first.launches + next.launches, FIX.logs.length);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_launches").get() as any).n, FIX.logs.length);

  node.state.head += 500;
  node.state.failLogs = true;
  await assert.rejects(scanMontra(d1, node.chain, () => NOW), /logs unavailable/);
  assert.equal((db.prepare("SELECT block FROM elysium_cursors WHERE name = 'montra'").get() as any).block, next.to);
});

test("a run far behind catches up 100,000 blocks at a time instead of skipping the gap", async () => {
  const { d1, db } = fakeD1();
  db.prepare("INSERT INTO elysium_cursors (name, block, updated_at) VALUES ('montra', ?, 0)").run(FIX.head - 250_000);
  const node = fakeNode();
  const r = await scanMontra(d1, node.chain, () => NOW);
  assert.deepEqual([r.from, r.to, r.behind], [FIX.head - 250_000 + 1, FIX.head - 150_000, 150_000 - 3]);
});

test("only the factory's own TokenLaunched logs count; removed or foreign logs are skipped", () => {
  const real = FIX.logs[0];
  assert.equal(parseLaunches([real]).length, 1);
  assert.equal(parseLaunches([{ ...real, address: "0x000000000000000000000000000000000000dead" }]).length, 0);
  assert.equal(parseLaunches([{ ...real, removed: true }]).length, 0);
  assert.equal(parseLaunches([{ ...real, topics: ["0x" + "11".repeat(32), ...real.topics.slice(1)] }]).length, 0);
  assert.equal(parseLaunches([{ ...real, data: "0x1234" }]).length, 0);
  assert.equal(parseLaunches(null).length, 0);
});

test("old launches are pruned after 8 days", async () => {
  const { d1, db } = fakeD1();
  db.prepare("INSERT INTO elysium_launches (token, pool_id, creator, quote, block, created_at, tx, fee_locked, seen_at) VALUES ('0xold', '0x', '0xc', '0x0', 1, ?, '0x', 0, 0)").run(NOW - 9 * 86_400_000);
  await scanMontra(d1, fakeNode().chain, () => NOW);
  assert.equal(db.prepare("SELECT token FROM elysium_launches WHERE token = '0xold'").get(), undefined);
});

test("GET /v1/elysium/launches: newest first, ticker and creator counts over the window, input checked", async () => {
  const { d1 } = fakeD1();
  const node = fakeNode({ head: FIX.head + 3 }); // every fixture log in range
  const app = createApp({ fetch: node.f, now: () => NOW });
  const env: Env = { DB: d1, INGEST_KEY: KEY };
  // The whole collector run, end to end: DexScreener (no pools here), the API's own doors, the fake Elysium node.
  const router = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.dexscreener.com/")) return Response.json([]);
    if (url.startsWith("https://api.equito.pro/")) return app(new Request(url, init), env);
    return node.f(input, init);
  }) as typeof fetch;
  const run = await collectElysium({ fetch: router, rpcUrls: [], apiBase: "https://api.equito.pro", ingestKey: KEY, log: () => {} });
  assert.deepEqual(run, { pairs: 26, keys: 0, launches: FIX.logs.length, errors: [] });

  const get = async (q: string) => {
    const res = await app(new Request("https://api.equito.pro/v1/elysium/launches" + q, { headers: { "cf-connecting-ip": "203.0.113.9" } }), env);
    return { status: res.status, body: (await res.json()) as any };
  };
  const all = await get("?hours=168&limit=200");
  assert.equal(all.status, 200);
  assert.equal(all.body.total, FIX.logs.length);
  assert.equal(all.body.lastBlock, FIX.head);
  const times = all.body.launches.map((l: any) => l.createdAt);
  assert.deepEqual(times, [...times].sort().reverse());
  const launches = parseLaunches(FIX.logs);
  const symbols = launches.map((l) => FIX.erc20[l.token].symbol?.toUpperCase());
  for (const l of all.body.launches) {
    assert.equal(l.sameTickerInWindow, symbols.filter((s) => s === l.symbol.toUpperCase()).length);
    assert.equal(l.creatorLaunchesInWindow, launches.filter((x) => x.creator === l.creator).length);
  }
  // Three launches in this real window are all called TENSIQ: the copy signal the counts are for.
  assert.equal(all.body.launches.filter((l: any) => l.symbol === "TENSIQ").every((l: any) => l.sameTickerInWindow === 3), true);
  const tensiq = all.body.launches.find((l: any) => l.token === "0xc45eeafb1ed4a662ef2456121a2c81be7c7190b4");
  assert.deepEqual(
    { quote: tensiq.quote, quoteAddress: tensiq.quoteAddress, firstBuyIn: tensiq.firstBuyIn, firstBuySupplyPct: tensiq.firstBuySupplyPct, feeLocked: tensiq.feeLocked },
    { quote: "HYPE", quoteAddress: "0x0000000000000000000000000000000000000000", firstBuyIn: 1, firstBuySupplyPct: 2.2658, feeLocked: false },
  );
  // limit caps the rows, not the counts; a window with nothing in it is empty.
  const two = await get("?hours=168&limit=2");
  assert.deepEqual([two.body.launches.length, two.body.total], [2, FIX.logs.length]);
  const later = createApp({ fetch: node.f, now: () => NOW + 30 * 86_400_000 });
  const empty = await later(new Request("https://api.equito.pro/v1/elysium/launches", { headers: { "cf-connecting-ip": "203.0.113.9" } }), env);
  assert.deepEqual((((await empty.json()) as any)).total, 0);
  assert.equal((await get("?hours=0")).body.error.code, "invalid_hours");
  assert.equal((await get("?limit=500")).body.error.code, "invalid_limit");
  const off = await app(new Request("https://api.equito.pro/v1/elysium/launches"), {});
  assert.equal(off.status, 503);
});

test("the launches door checks the key and every field, and stores nothing from a bad batch", async () => {
  const { d1, db } = fakeD1();
  const app = createApp({ fetch: fakeNode().f, now: () => NOW });
  const env: Env = { DB: d1, INGEST_KEY: KEY };
  const post = async (body: unknown, key = KEY) => {
    const res = await app(new Request("https://api.equito.pro/internal/elysium/launches", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: (await res.json()) as any };
  };
  const { launches } = await readMontra(fakeNode().chain, FIX.head - 3000);
  assert.ok(launches.length > 0);
  assert.equal((await post({ to: FIX.head, launches }, "wrong-key-0123456789abcdef0123456789xx")).status, 401);
  assert.equal((await post({ to: 0, launches })).body.error.code, "invalid_to");
  const bad = [...launches, { ...launches[0], token: "not an address" }];
  assert.equal((await post({ to: FIX.head, launches: bad })).body.error.code, "invalid_launches");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM elysium_launches").get() as any).n, 0);
  const ok = await post({ to: FIX.head, launches });
  assert.deepEqual([ok.status, ok.body.launches], [200, launches.length]);
  const cursor = await app(new Request("https://api.equito.pro/internal/elysium/cursor", { headers: { authorization: `Bearer ${KEY}` } }), env);
  assert.deepEqual(await cursor.json(), { lastBlock: FIX.head });
});
