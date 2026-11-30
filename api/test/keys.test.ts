// Prepaid keys: claim a USDC deposit on Elysium with a wallet signature, then spend the balance call by call.
// Real signatures (viem test wallets), Node's SQLite with the real migrations, and a fake Elysium node that answers
// receipts in the shape the public node gives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { privateKeyToAccount } from "viem/accounts";
import { createApp, FreeTier, type Env } from "../src/worker.ts";
import { depositMessage, depositsIn, rotateMessage } from "../src/deposits.ts";
import { ELYSIUM_RPC, ELYSIUM_USDC } from "../src/elysium-tokens.ts";
import type { D1Like, D1Statement } from "../src/store.ts";

const PAY_TO = "0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136";
const ALICE = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const BOB = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const NOW = 1_800_000_000_000;
const tx = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const word = (a: string) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");

function fakeD1(): D1Like {
  const db = new DatabaseSync(":memory:");
  for (const m of ["0001_market_data.sql", "0002_launches_alerts.sql", "0003_api_keys.sql", "0004_elysium_market.sql", "0005_elysium_launches.sql"]) db.exec(readFileSync(new URL("../migrations/" + m, import.meta.url), "utf8"));
  const stmt = (sql: string, params: unknown[] = []): D1Statement => ({
    bind: (...v) => stmt(sql, v),
    run: async () => db.prepare(sql).run(...(params as any[])),
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as any[])) as T[] }),
    first: async <T>() => (db.prepare(sql).get(...(params as any[])) as T) ?? null,
  });
  // D1 runs a batch as one transaction; so does this.
  return {
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      db.exec("BEGIN");
      try {
        for (const s of list) await s.run();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return [];
    },
  };
}

function freeNamespace() {
  const objects = new Map<string, FreeTier>();
  return {
    idFromName: (name: string) => name,
    get: (id: unknown) => {
      if (!objects.has(String(id))) {
        const store = new Map<string, unknown>();
        objects.set(String(id), new FreeTier({ storage: { get: (k: string) => store.get(k), put: (k: string, v: unknown) => void store.set(k, v) } }));
      }
      return objects.get(String(id))!;
    },
  };
}

type Log = { address: string; topics: string[]; data: string };
const usdc = (from: string, to: string, amount: bigint): Log => ({ address: ELYSIUM_USDC, topics: [TRANSFER, word(from), word(to)], data: "0x" + amount.toString(16).padStart(64, "0") });

function chain(receipts: Record<string, { status: string; logs: Log[] } | null>, holderBalance = 0n) {
  const rpcCalls: string[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === ELYSIUM_RPC) {
      const batch = JSON.parse(String(init?.body)) as { id: number; method: string; params: string[] }[];
      return Response.json(batch.map((c) => {
        rpcCalls.push(c.method);
        const r = receipts[c.params[0]];
        return { jsonrpc: "2.0", id: c.id, result: r ? { ...r, blockNumber: "0x10" } : null };
      }));
    }
    if (url === "https://rh-rpc.test") return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" + holderBalance.toString(16) });
    if (url.startsWith("https://api.robinhood.com/rhj")) {
      if (url.endsWith("/assets")) return Response.json({ assets: [{ tokenSymbol: "NVDA", tokenName: "NVIDIA", deployments: [{ contractAddress: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", chainId: 4663 }], currentMultiplier: "1" }] });
      return new Response("not found", { status: 404 });
    }
    throw new Error("unexpected fetch " + url);
  }) as typeof fetch;
  return { f, rpcCalls };
}

const env = (extra: Partial<Env> = {}): Env => ({ FREE: freeNamespace(), DB: fakeD1(), X402_PAY_TO: PAY_TO, ...extra });
const req = (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  new Request("https://api.equito.pro" + path, {
    method: init.method ?? "GET",
    headers: { "cf-connecting-ip": "203.0.113.9", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
const claim = async (hash: string, who = ALICE) => req("/v1/keys", { method: "POST", body: { txHash: hash, signature: await who.signMessage({ message: depositMessage(hash) }) } });

test("a deposit becomes a key once; the key pays for calls without touching the free tier", async () => {
  const { f } = chain({ [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] } });
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env();
  const res = await app(await claim(tx(1)), e);
  assert.equal(res.status, 201);
  const body = (await res.json()) as any;
  assert.match(body.key, /^eq_[0-9a-f]{64}$/);
  assert.equal(body.owner, ALICE.address.toLowerCase());
  assert.equal(body.balance, "1000000");
  assert.equal(body.balanceUsd, 1);

  const again = await app(await claim(tx(1)), e);
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as any).error.code, "already_credited");

  const call = await app(req("/v1/assets", { headers: { "x-api-key": body.key } }), e);
  assert.equal(call.status, 200);
  assert.equal(call.headers.get("x-balance-usd"), "0.98");
  assert.equal(call.headers.get("x-free-calls-left"), null);
  // Bearer works the same; the free tier is still whole.
  const bearer = await app(req("/v1/assets", { headers: { authorization: `Bearer ${body.key}` } }), e);
  assert.equal(bearer.headers.get("x-balance-usd"), "0.96");
  assert.equal((await app(req("/v1/assets"), e)).headers.get("x-free-calls-left"), "49");

  const me = (await (await app(req("/v1/keys/me", { headers: { "x-api-key": body.key } }), e)).json()) as any;
  assert.deepEqual([me.balance, me.calls, me.deposited], ["960000", 2, "1000000"]);
});

test("a later deposit from the same wallet tops up the same key and shows no new key", async () => {
  const { f } = chain({
    [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] },
    // Two transfers to us in one transaction add up; a transfer to someone else does not count.
    [tx(2)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 300_000n), usdc(ALICE.address, PAY_TO, 200_000n), usdc(ALICE.address, BOB.address, 9_000_000n)] },
  });
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env();
  const { key } = (await (await app(await claim(tx(1)), e)).json()) as any;
  const top = await app(await claim(tx(2)), e);
  assert.equal(top.status, 200);
  const b = (await top.json()) as any;
  assert.equal(b.key, undefined);
  assert.equal(b.credited, "500000");
  assert.equal(b.balance, "1500000");
  assert.equal((await app(req("/v1/assets", { headers: { "x-api-key": key } }), e)).headers.get("x-balance-usd"), "1.48");
});

test("claims that must fail: wrong signer, no transfer to us, failed or unknown tx, bad input", async () => {
  const { f, rpcCalls } = chain({
    [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] },
    [tx(2)]: { status: "0x1", logs: [usdc(ALICE.address, BOB.address, 1_000_000n), { ...usdc(ALICE.address, PAY_TO, 5n), address: "0x0000000000000000000000000000000000000001" }] },
    [tx(3)]: { status: "0x0", logs: [] },
    [tx(4)]: null,
  });
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env();
  const code = async (r: Request) => {
    const res = await app(r, e);
    return `${res.status} ${((await res.json()) as any).error?.code}`;
  };
  // Bob watched the chain and tries to claim Alice's transfer: his signature is not the sender's.
  assert.equal(await code(await claim(tx(1), BOB)), "403 not_sender");
  assert.equal(await code(await claim(tx(2))), "400 no_deposit"); // sent elsewhere, or not Elysium USDC
  assert.equal(await code(await claim(tx(3))), "400 tx_failed");
  assert.equal(await code(await claim(tx(4))), "404 tx_not_found");
  assert.equal(await code(req("/v1/keys", { method: "POST", body: { txHash: "0x12", signature: "0x" } })), "400 invalid_tx");
  assert.equal(await code(req("/v1/keys", { method: "POST", body: { txHash: tx(1), signature: "0x1234" } })), "400 invalid_signature");
  assert.equal(await code(req("/v1/keys", { method: "POST", body: "[]" })), "400 invalid_json");
  assert.equal(rpcCalls.length, 4); // bad input never reaches the chain
  // Alice can still claim her own transfer after Bob's attempt.
  assert.equal((await app(await claim(tx(1)), e)).status, 201);
  // Without a DB or a payTo wallet the door is closed.
  assert.equal((await app(await claim(tx(1)), { X402_PAY_TO: PAY_TO })).status, 503);
});

test("a failed call is refunded, an empty balance is a 402, a malformed key is never mistaken for no key", async () => {
  const { f } = chain({ [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 30_000n)] } });
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env();
  const { key } = (await (await app(await claim(tx(1)), e)).json()) as any;
  const miss = await app(req("/v1/prices/ZZZZ", { headers: { "x-api-key": key } }), e);
  assert.equal(miss.status, 404);
  assert.equal(miss.headers.get("x-balance-usd"), "0.03");
  assert.equal((await app(req("/v1/assets", { headers: { "x-api-key": key } }), e)).headers.get("x-balance-usd"), "0.01");
  const empty = await app(req("/v1/assets", { headers: { "x-api-key": key } }), e);
  assert.equal(empty.status, 402);
  const err = ((await empty.json()) as any).error;
  assert.equal(err.code, "balance_low");
  assert.match(err.message, /\$0\.01 left.*costs \$0\.02.*Top up/);
  const me = (await (await app(req("/v1/keys/me", { headers: { "x-api-key": key } }), e)).json()) as any;
  assert.deepEqual([me.balance, me.calls], ["10000", 1]);

  const typo = await app(req("/v1/assets", { headers: { "x-api-key": "eq_123" } }), e);
  assert.equal(typo.status, 401);
  assert.equal(((await typo.json()) as any).error.code, "invalid_key");
  const unknown = await app(req("/v1/assets", { headers: { "x-api-key": "eq_" + "0".repeat(64) } }), e);
  assert.equal(unknown.status, 401);
});

test("a lost key is replaced by a fresh signature; each timestamp works once", async () => {
  const { f } = chain({ [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] } });
  let t = NOW;
  const app = createApp({ fetch: f, now: () => t });
  const e = env();
  const { key: oldKey } = (await (await app(await claim(tx(1)), e)).json()) as any;
  const rotate = async (ts: number, who = ALICE) => app(req("/v1/keys/rotate", { method: "POST", body: { timestamp: ts, signature: await who.signMessage({ message: rotateMessage(ts) }) } }), e);

  const r = await rotate(t);
  assert.equal(r.status, 201);
  const { key: newKey, balance } = (await r.json()) as any;
  assert.equal(balance, "1000000");
  assert.notEqual(newKey, oldKey);
  assert.equal((await app(req("/v1/assets", { headers: { "x-api-key": oldKey } }), e)).status, 401);
  assert.equal((await app(req("/v1/assets", { headers: { "x-api-key": newKey } }), e)).status, 200);

  assert.equal((await rotate(t)).status, 409); // the same signed message again
  assert.equal((await rotate(t - 60_000)).status, 409); // an older one
  assert.equal((await rotate(t - 11 * 60_000)).status, 400); // outside the window
  assert.equal((await rotate(t, BOB)).status, 404); // Bob never deposited
  t += 1000;
  assert.equal((await rotate(t)).status, 201);
});

test("holders pay half with a key, checked on the depositing wallet", async () => {
  const { f } = chain({ [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] } }, 5n);
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env({ HOLDER_TOKEN: "0x2222222222222222222222222222222222222222", HOLDER_MIN: "5", RPC_URL: "https://rh-rpc.test" });
  const { key } = (await (await app(await claim(tx(1)), e)).json()) as any;
  assert.equal((await app(req("/v1/assets", { headers: { "x-api-key": key } }), e)).headers.get("x-balance-usd"), "0.99");
});

test("MCP passes api_key through, and pricing names the deposit terms", async () => {
  const { f } = chain({ [tx(1)]: { status: "0x1", logs: [usdc(ALICE.address, PAY_TO, 1_000_000n)] } });
  const app = createApp({ fetch: f, now: () => NOW });
  const e = env();
  const { key } = (await (await app(await claim(tx(1)), e)).json()) as any;
  const rpc = (body: unknown) => req("/mcp", { method: "POST", headers: { accept: "application/json, text/event-stream" }, body });
  const r = (await (await app(rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_assets", arguments: { api_key: key } } }), e)).json()) as any;
  assert.equal(r.result.isError, undefined);
  const me = (await (await app(req("/v1/keys/me", { headers: { "x-api-key": key } }), e)).json()) as any;
  assert.equal(me.calls, 1);

  const p = (await (await app(req("/v1/pricing"), e)).json()) as any;
  assert.equal(p.deposit.network, "eip155:99901");
  assert.equal(p.deposit.asset, ELYSIUM_USDC);
  assert.equal(p.deposit.sendTo, PAY_TO);
  assert.match(p.deposit.rules, /never expires and is not refunded/);
  assert.equal(p.keyHeader, "x-api-key");
});

test("depositsIn reads only Elysium USDC transfers to us, summed per sender", () => {
  const m = depositsIn({ logs: [usdc(ALICE.address, PAY_TO, 7n), usdc(ALICE.address, PAY_TO, 3n), usdc(BOB.address, PAY_TO, 1n), usdc(BOB.address, ALICE.address, 100n), { address: ELYSIUM_USDC, topics: [TRANSFER], data: "0x1" }] }, PAY_TO);
  assert.deepEqual([...m.entries()], [[ALICE.address.toLowerCase(), 10n], [BOB.address.toLowerCase(), 1n]]);
});
