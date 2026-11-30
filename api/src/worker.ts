// Equito API Worker (api.equito.pro). Free: /, /health, /v1/pricing. Metered (50 free a day per IP, then UNIT_USD a call
// over x402, twice that for trade/build): everything else under /v1. Data is Elysium only: the Robinhood Chain data
// endpoints were switched off on 2026-11-30 and answer 410. Paying in USDG on Robinhood Chain still works (x402.ts).
import { ApiError, CORS, fail, json } from "./http.ts";
import { HOLDER_DISCOUNT_PCT, holderBalance, holderCheck, holderConfig } from "./holder.ts";
import { FreeTier, callerKey, meter, pricing, type MeterEnv } from "./metering.ts";
import type { D1Like } from "./store.ts";
import { createAlert, deleteAlert, getAlert } from "./alerts.ts";
import { PAID_PREFIX, discovery } from "./discovery.ts";
import { handleMcp } from "./mcp.ts";
import { Edgar, getResearch } from "./research.ts";
import { getStatus } from "./status.ts";
import { claimDeposit, keyInfo, rotateKey } from "./deposits.ts";
import { Hyperliquid } from "./hyperliquid.ts";
import { ElysiumPools, storedPairs } from "./elysium-pools.ts";
import type { Readers } from "./elysium.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_RPC } from "./elysium-tokens.ts";
import { nodeList, type Chain } from "./chain.ts";
import {
  elysiumChain, elysiumTicker, getElysiumAsset, getElysiumPortfolio, getElysiumPrice, getElysiumStats, listElysiumAssets, listElysiumStats,
} from "./elysium-routes.ts";
import { getElysiumCursor, getElysiumLaunches, postElysiumLaunches } from "./elysium-launches.ts";
import { elysiumAlertSymbol, getElysiumBoard, getElysiumHistory, getElysiumOverview, postElysiumPairs, postElysiumPoolKeys } from "./elysium-store.ts";
import { getElysiumQuote, postElysiumTradeBuild, storedKeys, type KeyLookup } from "./elysium-swap.ts";

export { FreeTier };

// DB: collector data (D1). INGEST_KEY: the key the GitHub Actions collector sends to POST /internal/elysium/...
// CONTACT_EMAIL: the product contact SEC EDGAR requires in the User-Agent; research is off without it.
// ELYSIUM_RPC_URLS: comma list of private Elysium nodes (Alchemy, Chainstack); the public node is the last resort.
export type Env = MeterEnv & { DB?: D1Like; INGEST_KEY?: string; CONTACT_EMAIL?: string };

type Ctx = { elysium: () => Chain; ely: Readers; keys: KeyLookup; req: Request; url: URL; now: () => number; db?: D1Like; edgar: Edgar; contact?: string };
type Route = { units: number; run: (c: Ctx) => Promise<Response> };

// The Robinhood Chain data endpoints (switched off 2026-11-30). GET and DELETE /v1/alerts/{id} still work: they are
// free and handled before this.
const RETIRED = /^\/v1\/(assets|prices|stats|history|quote|trade\/build|portfolio|corporate-actions|research|markets|alerts)(\/[^/]+)?$/;

// The x402 directory listing on Priors links to /v1/paid/stats, so that one keeps answering: with the Elysium list.
const LISTED_PAID_PATH = "/v1/stats";

function match(method: string, path: string): Route | null {
  if (method === "POST") {
    if (path === "/v1/elysium/alerts") return { units: 1, run: (c) => createAlert(c.db, c.req, callerKey(c.req), c.now, elysiumAlertSymbol) };
    if (path === "/v1/elysium/trade/build") return { units: 2, run: (c) => postElysiumTradeBuild(c.elysium(), c.ely.pools, c.keys, c.req, c.now) };
    return null;
  }
  if (method !== "GET") return null;
  if (path.startsWith("/v1/elysium/")) return matchElysium(path.slice("/v1/elysium".length));
  return null;
}

// GET /v1/elysium/... (path given without the prefix).
function matchElysium(path: string): Route | null {
  if (path === "/assets") return { units: 1, run: () => listElysiumAssets() };
  if (path === "/stats") return { units: 1, run: (c) => listElysiumStats(c.url, c.ely) };
  if (path === "/quote") return { units: 1, run: (c) => getElysiumQuote(c.elysium(), c.ely.pools, c.keys, c.url) };
  if (path === "/launches") return { units: 1, run: (c) => getElysiumLaunches(c.db, c.url, c.now) };
  const m = path.match(/^\/(assets|prices|stats|history|portfolio|research)\/([^/]+)$/);
  if (!m) return null;
  const [, kind, v] = m;
  if (kind === "history") return { units: 1, run: (c) => getElysiumHistory(c.db, v, c.url, c.now) };
  if (kind === "assets") return { units: 1, run: () => getElysiumAsset(v) };
  if (kind === "prices") return { units: 1, run: (c) => getElysiumPrice(v, c.ely) };
  if (kind === "stats") return { units: 1, run: (c) => getElysiumStats(v, c.ely) };
  if (kind === "portfolio") return { units: 1, run: (c) => getElysiumPortfolio(v, c.elysium(), c.ely) };
  return { units: 1, run: (c) => getResearch(c.edgar, elysiumTicker(v), c.contact, c.url) };
}

// Turns ApiError into its JSON answer; anything else is a plain 500 with no detail.
async function safe(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiError) return fail(err.status, err.code, err.message);
    console.error("unhandled", err instanceof Error ? err.message : "unknown");
    return fail(500, "internal", "Something went wrong on our side.");
  }
}

// The first Elysium node: the private one when set, else the public node.
const elysiumRpc = (env: Env) => nodeList(ELYSIUM_RPC, env.ELYSIUM_RPC_URLS)[0];

// GET /v1/holder?address=0x...: free. One live balanceOf on $EQUITO (Elysium); 404 holder_price_off until it launches.
async function holderLookup(env: Env, url: URL, f: typeof fetch): Promise<Response> {
  const cfg = holderConfig(env);
  if (!cfg) throw new ApiError(404, "holder_price_off", "The holder price starts when $EQUITO launches.");
  const address = (url.searchParams.get("address") ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new ApiError(400, "invalid_address", "Send ?address=0x... with 40 hex characters.");
  const balance = await holderBalance(elysiumRpc(env), cfg, f)(address);
  if (balance === null) throw new ApiError(502, "chain_unavailable", "The token balance could not be read just now. Try again.");
  return json(200, {
    token: cfg.token, network: `eip155:${ELYSIUM_CHAIN_ID}`, discountPct: HOLDER_DISCOUNT_PCT, minBalance: String(cfg.minBalance),
    address: address.toLowerCase(), balance: String(balance), holder: balance >= cfg.minBalance,
  });
}

export function createApp(deps: { fetch: typeof fetch; now?: () => number }) {
  const now = deps.now ?? Date.now;
  // One client per isolate, so its cache is shared by every request this isolate serves.
  const edgar = new Edgar(deps.fetch, now);
  // Elysium readers, one set per isolate so their caches are shared. Hyperliquid is read live; the DexScreener answers
  // come from D1, where the GitHub collector puts them (DexScreener refuses Cloudflare Workers).
  const hl = new Hyperliquid(deps.fetch, now);
  let ely: { db: D1Like | undefined; readers: Readers } | null = null;
  const elyFor = (env: Env): Readers => {
    if (!ely || ely.db !== env.DB) ely = { db: env.DB, readers: { hl, pools: new ElysiumPools({ source: storedPairs(env.DB, now), now }), now } };
    return ely.readers;
  };
  return handle;
  async function handle(req: Request, env: Env): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // GET /, /llms.txt, /openapi.json, /.well-known/x402
    const doc = discovery(req, env);
    if (doc) return doc;
    // Remote MCP: each tool calls this same handler, so metering and payment work exactly as over REST.
    if (path === "/mcp") return handleMcp(req, (r) => handle(r, env));
    if (req.method === "GET" && path === "/health") return json(200, { ok: true });
    if (req.method === "GET" && path === "/v1/pricing") return pricing(env);
    // The website's own summary: free and cached, so visitors never spend their free calls.
    if (req.method === "GET" && path === "/status") {
      return safe(() => getStatus(env, { chain: elysiumChain(env.ELYSIUM_RPC_URLS, deps.fetch), hl, fetch: deps.fetch, now }));
    }
    if (req.method === "GET" && path === "/v1/holder") return safe(() => holderLookup(env, url, deps.fetch));
    // Prepaid keys: claiming a deposit, replacing a lost key and reading the balance are free.
    if (req.method === "POST" && path === "/v1/keys") return safe(() => claimDeposit(env, req, deps.fetch, now));
    if (req.method === "POST" && path === "/v1/keys/rotate") return safe(() => rotateKey(env, req, now));
    if (req.method === "GET" && path === "/v1/keys/me") return safe(() => keyInfo(env, req));
    if (req.method === "GET" && path === "/public/elysium-board") return safe(() => getElysiumBoard(env.DB, now));
    if (req.method === "GET" && path === "/public/elysium-overview") return safe(() => getElysiumOverview(env.DB, now));
    // The GitHub collector's doors, guarded by INGEST_KEY: DexScreener answers (then the snapshot and alerts), v4 PoolKeys,
    // Montra launches.
    if (req.method === "POST" && path === "/internal/elysium/pairs") return safe(() => postElysiumPairs(env.DB, env.INGEST_KEY, req, elyFor(env), deps.fetch, now));
    if (req.method === "POST" && path === "/internal/elysium/pool-keys") return safe(() => postElysiumPoolKeys(env.DB, env.INGEST_KEY, req));
    if (req.method === "GET" && path === "/internal/elysium/cursor") return safe(() => getElysiumCursor(env.DB, env.INGEST_KEY, req));
    if (req.method === "POST" && path === "/internal/elysium/launches") return safe(() => postElysiumLaunches(env.DB, env.INGEST_KEY, req, now));
    // Reading or deleting an alert is free: the id is the key.
    const alertId = path.match(/^\/v1\/alerts\/([^/]+)$/)?.[1];
    if (alertId && req.method === "GET") return safe(() => getAlert(env.DB, alertId));
    if (alertId && req.method === "DELETE") return safe(() => deleteAlert(env.DB, alertId));

    // /v1/paid/... is the same API with no free tier (402 until paid): the URLs x402 directories list.
    const paidOnly = path.startsWith(PAID_PREFIX + "/");
    let target = paidOnly ? "/v1" + path.slice(PAID_PREFIX.length) : path;
    if (paidOnly && target === LISTED_PAID_PATH && req.method === "GET") target = "/v1/elysium/stats";
    const route = match(req.method, target);
    if (!route) {
      if (RETIRED.test(target)) {
        return fail(410, "robinhood_retired", "Equito no longer serves Robinhood Chain data (switched off 2026-11-30). The same calls for Elysium stock tokens are under /v1/elysium/. GET / lists them.");
      }
      return fail(404, "not_found", "No such endpoint. GET / lists them.");
    }

    const cfg = holderConfig(env);
    const isHolder = cfg ? holderCheck(elysiumRpc(env), cfg, deps.fetch) : undefined;
    const ctx: Ctx = { elysium: () => elysiumChain(env.ELYSIUM_RPC_URLS, deps.fetch), ely: elyFor(env), keys: storedKeys(env.DB), req, url, now, db: env.DB, edgar, contact: env.CONTACT_EMAIL };
    return safe(() => meter(req, env, route.units, () => safe(() => route.run(ctx)), { fetch: deps.fetch, now, isHolder }, paidOnly));
  }
}

const app = createApp({ fetch: (input, init) => fetch(input, init) });

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return app(req, env);
  },
};
