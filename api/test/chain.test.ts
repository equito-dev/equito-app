// The JSON-RPC client's failover: a node that is busy or cannot serve a call is skipped, and its answer is never read
// as a revert or an empty result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Chain } from "../src/chain.ts";

test("a node that answers 429 is skipped: the same batch goes to the next node", async () => {
  let busyHits = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const batch = JSON.parse(String(init!.body)) as { id: number }[];
    if (String(input) === "https://rpc.busy") {
      busyHits++;
      return Response.json({ jsonrpc: "2.0", error: { code: 429, message: "Too Many Requests" } });
    }
    return Response.json(batch.map((c) => ({ jsonrpc: "2.0", id: c.id, result: "0x10" })));
  }) as typeof fetch;
  const chain = new Chain(["https://rpc.busy", "https://rpc.test"], f, 1);
  for (let i = 0; i < 2; i++) assert.deepEqual(await chain.rpc([{ method: "eth_blockNumber", params: [] }]), ["0x10"]);
  assert.ok(busyHits >= 1);
});

// The real answers of the free Chainstack and Alchemy plans and of a node a few blocks behind (2026-11-29), inside a
// 200 batch. Four calls in a row start on each of the four nodes once, so every refusal is hit whatever the shared
// rotation counter is.
test("a node that cannot serve a call is skipped: the batch goes to the next node, never read as a revert", async () => {
  const LOGS = [{ address: "0x" + "e".repeat(40), topics: [], blockNumber: "0x10" }];
  const refusal: Record<string, { code: number; message: string }> = {
    "https://chainstack.test": { code: -32002, message: "Archive, Debug and Trace requests are not available on your current plan. Visit https://chainstack.com/pricing to upgrade.." },
    "https://alchemy.test": { code: -32600, message: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range. Upgrade to PAYG for expanded block range." },
    "https://behind.test": { code: -32602, message: "block range extends beyond current head block" },
  };
  const hits: Record<string, number> = {};
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    hits[url] = (hits[url] ?? 0) + 1;
    const batch = JSON.parse(String(init!.body)) as { id: number }[];
    const error = refusal[url];
    return Response.json(batch.map((c) => (error ? { jsonrpc: "2.0", id: c.id, error } : { jsonrpc: "2.0", id: c.id, result: LOGS })));
  }) as typeof fetch;
  const chain = new Chain(["https://chainstack.test", "https://alchemy.test", "https://behind.test", "https://public.test"], f);
  for (let i = 0; i < 4; i++) {
    const [logs] = await chain.rpc([{ method: "eth_getLogs", params: [{ fromBlock: "0x1", toBlock: "latest" }] }]);
    assert.deepEqual(logs, LOGS);
  }
  assert.ok(Object.keys(refusal).every((u) => hits[u] >= 1));
});

test("a batch where some calls hit a rate limit is retried elsewhere, never read as an empty answer", async () => {
  let partialHits = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const batch = JSON.parse(String(init!.body)) as { id: number }[];
    if (String(input) === "https://rpc.partial") {
      partialHits++;
      // first call fine, the rest refused for capacity (the shape some providers use)
      return Response.json(batch.map((c, i) => (i === 0 ? { jsonrpc: "2.0", id: c.id, result: "0x1" } : { jsonrpc: "2.0", id: c.id, error: { code: -32005, message: "request rate exceeded" } })));
    }
    return Response.json(batch.map((c) => ({ jsonrpc: "2.0", id: c.id, result: "0x2" })));
  }) as typeof fetch;
  const chain = new Chain(["https://rpc.partial", "https://rpc.test"], f, 1);
  for (let i = 0; i < 2; i++) {
    const answers = await chain.rpc([{ method: "eth_blockNumber", params: [] }, { method: "eth_chainId", params: [] }]);
    assert.ok(answers.every((a) => a === "0x1" || a === "0x2"), JSON.stringify(answers));
    assert.notEqual(answers[1], null);
  }
  assert.ok(partialHits >= 1);
});

test("a Chain needs at least one node", () => {
  assert.throws(() => new Chain([], fetch));
});
