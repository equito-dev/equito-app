// The SDK against the real API code in this repo (api/src), with fake upstreams: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp, FreeTier, type Env } from "../../api/src/worker.ts";
import { DEFAULT_BASE_URL, Equito, EquitoError, depositMessage, rotateMessage, verifyWebhook } from "../src/index.ts";

const PAY_TO = "0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136";
const PAYER = "0x1111111111111111111111111111111111111111";

// The Elysium asset list is built into the API, so these calls need no upstream; only the facilitator is faked.
const upstream = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith("/verify")) return Response.json({ isValid: true, payer: PAYER });
  if (url.endsWith("/settle")) return Response.json({ success: true, transaction: "0xfeed", network: "eip155:4663", payer: PAYER });
  return new Response("nf", { status: 404 });
}) as typeof fetch;

function freeNamespace() {
  const objects = new Map<string, FreeTier>();
  return {
    idFromName: (n: string) => n,
    get: (id: unknown) => {
      const k = String(id);
      if (!objects.has(k)) {
        const store = new Map<string, unknown>();
        objects.set(k, new FreeTier({ storage: { get: (x: string) => store.get(x), put: (x: string, v: unknown) => void store.set(x, v) } }));
      }
      return objects.get(k)!;
    },
  };
}

function client(opts: ConstructorParameters<typeof Equito>[0] = {}) {
  const env: Env = { FREE: freeNamespace(), X402_PAY_TO: PAY_TO, PRIORS_API_KEY: "k", FACILITATOR_URL: "https://facilitator.test" };
  const app = createApp({ fetch: upstream });
  const viaApp = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    req.headers.set("cf-connecting-ip", "203.0.113.50");
    return app(req, env);
  }) as typeof fetch;
  return new Equito({ baseUrl: "https://api.equito.pro", fetch: viaApp, ...opts });
}

test("reads the Elysium tokens and tracks the free calls left", async () => {
  const eq = client();
  const list = await eq.elysium.assets();
  assert.equal(list.chainId, 99901);
  assert.ok(list.assets.some((a) => a.symbol === "wNVDAx"));
  assert.equal(eq.last.freeCallsLeft, 49);
  const nvda = await eq.elysium.asset("NVDA");
  assert.ok(nvda.assets.length > 1 && nvda.assets.every((a) => a.ticker === "NVDA"));
  assert.equal(eq.last.freeCallsLeft, 48);
});

test("API errors become EquitoError with the API's code", async () => {
  const eq = client();
  await assert.rejects(eq.elysium.asset("ZZZZ"), (e: unknown) => e instanceof EquitoError && e.status === 404 && e.code === "unknown_symbol");
  assert.throws(() => eq.elysium.price("<bad>"), TypeError);
});

test("past the free calls: EquitoError 402 with the terms when no pay function is given", async () => {
  const eq = client();
  for (let i = 0; i < 50; i++) await eq.elysium.assets();
  await assert.rejects(eq.elysium.assets(), (e: unknown) => e instanceof EquitoError && e.status === 402 && e.paymentRequired?.accepts[0].amount === "20000");
});

test("with pay, the SDK signs through your function and retries once; the answer carries the payment receipt", async () => {
  const seen: string[] = [];
  const eq = client({
    pay: async (req) => {
      seen.push(req.amount);
      // what an x402 client would build after signing with the wallet: the accepted terms plus the signed authorization
      return btoa(JSON.stringify({ x402Version: 2, accepted: req, payload: { authorization: { from: PAYER } } }));
    },
  });
  for (let i = 0; i < 50; i++) await eq.elysium.assets();
  const list = await eq.elysium.assets();
  assert.ok(list.assets.length > 0);
  assert.deepEqual(seen, ["20000"]);
  assert.ok(eq.last.paymentResponse);
  assert.equal(JSON.parse(atob(eq.last.paymentResponse!)).transaction, "0xfeed");
});

test("verifyWebhook accepts Equito's signature and rejects a changed body or an old timestamp", async () => {
  const secret = "s".repeat(64);
  const body = JSON.stringify({ type: "equito.alert", value: 1.5 });
  const t = 1_800_000_000;
  const sig = `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  assert.equal(await verifyWebhook(body, sig, secret, 300, t * 1000), true);
  assert.equal(await verifyWebhook(body + " ", sig, secret, 300, t * 1000), false);
  assert.equal(await verifyWebhook(body, sig, secret, 300, (t + 3600) * 1000), false);
});

test("the published package points at the live API and quotes the API's own prices", async () => {
  const { API_URL } = await import("../../api/src/hosts.ts");
  const { callPrice, FREE_CALLS_PER_DAY } = await import("../../api/src/x402.ts");
  const { readFileSync } = await import("node:fs");
  assert.equal(DEFAULT_BASE_URL, API_URL);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes(`${FREE_CALLS_PER_DAY} calls a day per IP are free`));
  assert.ok(readme.includes(`costs ${callPrice()} in USDC on Base or USDG on Robinhood Chain`));
  assert.ok(readme.includes(`(${callPrice(2)} for\n\`buildTrade\`)`));
  assert.ok(readme.includes(`MCP: ${API_URL}/mcp`));
});

test("0.2.0: the Robinhood Chain data methods are gone; alerts, pricing and keys stay on the top-level class", () => {
  const eq = new Equito() as unknown as Record<string, unknown>;
  for (const m of ["assets", "asset", "price", "stats", "history", "quote", "buildTrade", "portfolio", "corporateActions", "research", "markets", "createAlert"]) {
    assert.equal(eq[m], undefined, m);
  }
  for (const m of ["pricing", "alert", "deleteAlert", "claimKey", "rotateKey", "keyInfo"]) assert.equal(typeof eq[m], "function", m);
});

test("alert(id) and deleteAlert(id) hit the shared alert paths", async () => {
  const { seen, f } = recorder(() => Response.json({ alert: { id: "a1" } }));
  const eq = new Equito({ fetch: f });
  assert.equal((await eq.alert("a1")).id, "a1");
  await eq.deleteAlert("a1");
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url.pathname}`), ["GET /v1/alerts/a1", "DELETE /v1/alerts/a1"]);
});

// ---- payment choice, api key, Elysium: a fake fetch that records requests ----
const BASE_OFFER = { scheme: "exact", network: "eip155:8453", amount: "20000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } } as const;
const RH_OFFER = { ...BASE_OFFER, network: "eip155:4663", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", extra: { name: "Global Dollar", version: "1" } } as const;
const KEY = "eq_" + "ab".repeat(32);

function recorder(answer: (req: { url: URL; method: string; headers: Headers; body: any }, n: number) => Response) {
  const seen: { url: URL; method: string; headers: Headers; body: any }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = { url: new URL(String(input)), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    seen.push(r);
    return answer(r, seen.length);
  }) as typeof fetch;
  return { seen, f };
}

test("apiKey goes out as x-api-key on every call and the balance header is read; a bad key is refused up front", async () => {
  const { seen, f } = recorder(() => Response.json({ assets: [] }, { headers: { "x-balance-usd": "1.96" } }));
  const eq = new Equito({ fetch: f, apiKey: KEY });
  await eq.elysium.assets();
  await eq.elysium.asset("NVDA").catch(() => {});
  assert.equal(seen.length, 2);
  assert.ok(seen.every((r) => r.headers.get("x-api-key") === KEY));
  assert.equal(eq.last.balanceUsd, 1.96);
  assert.throws(() => new Equito({ apiKey: "eq_short" }), (e: unknown) => e instanceof TypeError && !String((e as Error).message).includes("eq_short"));
  assert.equal(new Equito({ fetch: f }).last.balanceUsd, null);
});

test("key endpoints: claim, rotate and me hit the right paths with the right bodies", async () => {
  const { seen, f } = recorder(() => Response.json({ ok: true }));
  const eq = new Equito({ fetch: f, apiKey: KEY });
  const tx = "0x" + "AB".repeat(32);
  const sig = "0x" + "12".repeat(65);
  await eq.claimKey({ txHash: tx, signature: sig });
  await eq.rotateKey({ timestamp: 1_800_000_000_000, signature: sig });
  await eq.keyInfo();
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url.pathname}`), ["POST /v1/keys", "POST /v1/keys/rotate", "GET /v1/keys/me"]);
  assert.deepEqual(seen[0].body, { txHash: tx.toLowerCase(), signature: sig });
  assert.deepEqual(seen[1].body, { timestamp: 1_800_000_000_000, signature: sig });
  assert.throws(() => eq.claimKey({ txHash: "0x1", signature: sig }), TypeError);
  assert.equal(depositMessage("0xABC"), "Equito deposit 0xabc");
  assert.equal(rotateMessage(5), "Equito new key 5");
});

test("a 402 with no offers (key out of balance) is the API's own error, not a payment attempt", async () => {
  const { f } = recorder(() => Response.json({ error: { code: "balance_low", message: "This key has $0 left." } }, { status: 402 }));
  const eq = new Equito({ fetch: f, apiKey: KEY, pay: async () => { throw new Error("must not pay"); } });
  await assert.rejects(eq.elysium.assets(), (e: unknown) => e instanceof EquitoError && e.status === 402 && e.code === "balance_low");
});

function payFlow(opts: Partial<ConstructorParameters<typeof Equito>[0]>) {
  const paid: string[] = [];
  const { seen, f } = recorder((r, n) =>
    n === 1 ? Response.json({ x402Version: 2, accepts: [BASE_OFFER, RH_OFFER] }, { status: 402 }) : Response.json({ assets: [] }));
  const eq = new Equito({ fetch: f, pay: async (req) => (paid.push(req.network), "sig-" + req.network), ...opts });
  return { eq, paid, seen };
}

test("pay: the first offer (USDC on Base) is signed by default", async () => {
  const { eq, paid, seen } = payFlow({});
  await eq.elysium.assets();
  assert.deepEqual(paid, ["eip155:8453"]);
  assert.equal(seen[1].headers.get("payment-signature"), "sig-eip155:8453");
});

test("pay: network picks the USDG offer, a list is tried in order, choose wins", async () => {
  const a = payFlow({ network: "eip155:4663" });
  await a.eq.elysium.assets();
  assert.deepEqual(a.paid, ["eip155:4663"]);

  const b = payFlow({ network: ["eip155:1", "eip155:4663", "eip155:8453"] });
  await b.eq.elysium.assets();
  assert.deepEqual(b.paid, ["eip155:4663"]);

  const c = payFlow({ network: "eip155:8453", choose: (accepts) => accepts[1] });
  await c.eq.elysium.assets();
  assert.deepEqual(c.paid, ["eip155:4663"]);
});

test("pay: no offered network matches -> nothing is paid and EquitoError says why", async () => {
  const { eq, paid, seen } = payFlow({ network: "eip155:1" });
  await assert.rejects(eq.elysium.assets(), (e: unknown) => e instanceof EquitoError && e.status === 402 && e.code === "no_supported_offer" && e.paymentRequired?.accepts.length === 2);
  assert.deepEqual(paid, []);
  assert.equal(seen.length, 1);
});

test("elysium: methods hit the right path, query and body; symbol case is kept", async () => {
  const { seen, f } = recorder(() => Response.json({}));
  const eq = new Equito({ fetch: f });
  await eq.elysium.assets();
  await eq.elysium.stats("NVDA");
  await eq.elysium.stats({ sort: "premium" });
  await eq.elysium.price("wNVDAx");
  await eq.elysium.history("wNVDAx", { interval: "4h", days: 3 });
  await eq.elysium.quote({ symbol: "wNVDAx", side: "buy", amount: 100, with: "HYPE" });
  await eq.elysium.buildTrade({ symbol: "wNVDAx", side: "sell", amount: "2.5", recipient: PAYER, slippageBps: 100 });
  await eq.elysium.portfolio(PAYER);
  await eq.elysium.research("NVDA", { filings: 3 });
  await eq.elysium.launches({ hours: 6, limit: 10 });
  await eq.elysium.createAlert({ symbol: "wNVDAx", metric: "premium_pct", op: "above", value: 1, webhookUrl: "https://example.com/h" });
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url.pathname}${r.url.search}`), [
    "GET /v1/elysium/assets",
    "GET /v1/elysium/stats/NVDA",
    "GET /v1/elysium/stats?sort=premium",
    "GET /v1/elysium/prices/wNVDAx",
    "GET /v1/elysium/history/wNVDAx?interval=4h&days=3",
    "GET /v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100&with=HYPE",
    "POST /v1/elysium/trade/build",
    `GET /v1/elysium/portfolio/${PAYER}`,
    "GET /v1/elysium/research/NVDA?filings=3",
    "GET /v1/elysium/launches?hours=6&limit=10",
    "POST /v1/elysium/alerts",
  ]);
  assert.deepEqual(seen[6].body, { symbol: "wNVDAx", side: "sell", amount: "2.5", recipient: PAYER, slippageBps: 100 });
  assert.equal(seen[10].body.symbol, "wNVDAx");
  assert.throws(() => eq.elysium.price("<bad>"), TypeError);
  assert.throws(() => eq.elysium.portfolio("0x1"), TypeError);
  assert.throws(() => eq.elysium.buildTrade({ symbol: "wNVDAx", side: "buy", amount: 1, recipient: "nope" }), TypeError);
});
