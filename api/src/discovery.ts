// Agent discovery: GET /, /llms.txt, /openapi.json (also /v1/openapi.json) and /.well-known/x402.
// Every document is built from CATALOG below and the real constants in x402.ts, so the docs cannot drift from the code.
// Links use the origin the request came in on, so the same build works on api.equito.pro and the temporary host.
import { SITE_URL } from "./hosts.ts";
import { MAX_SPREAD_PCT } from "./robinhood.ts";
import { BASE_NETWORK, BASE_USDC, DEFAULT_FACILITATOR, FREE_CALLS_PER_DAY, NETWORK, PAYAI_FACILITATOR, UNIT_AMOUNT, UNIT_USD, USDG, X402_VERSION, amountFor, railsFor, requirementsFor, callPrice, type RailEnv } from "./x402.ts";
import { ELYSIUM_USDC } from "./elysium-tokens.ts";
import { KEY_HEADER } from "./deposits.ts";
import { json } from "./http.ts";

const VERSION = "0.2.0";
export const DESCRIPTION =
  `Stock token data for AI agents on Robinhood Chain (chain 4663) and Elysium (chain 99901): every token, live prices, the DEX premium over the real stock or its Hyperliquid perp, pool depth, candles, wallet portfolios, corporate actions, new launches, quotes and unsigned trades. ${FREE_CALLS_PER_DAY} free calls a day per IP, then ${callPrice()} a call over x402 (USDC on Base or USDG on Robinhood Chain) or from a prepaid key. Equito never holds keys, signs or sends a transaction.`;

type Param = { name: string; in: "path" | "query"; required: boolean; description: string; example: string; enum?: string[] };
export type Entry = {
  method: "GET" | "POST" | "DELETE";
  path: string; // under /v1
  summary: string;
  units: number; // call units this costs, UNIT_USD each (0 = free)
  params?: Param[];
  body?: Record<string, unknown>; // JSON schema of a POST body
  example: string; // a concrete path (with query) that always works, used for the paid listing
  tool: string; // MCP tool name
};

const symbol: Param = { name: "symbol", in: "path", required: true, description: "Stock token ticker, e.g. NVDA", example: "NVDA" };
const elysiumQuery: Param = { name: "symbol", in: "path", required: true, description: "A ticker (NVDA: every issuer), a token symbol (wNVDAx) or a token address", example: "NVDA" };

export const CATALOG: Entry[] = [
  { method: "GET", path: "/assets", summary: "Every stock token on Robinhood Chain: symbol, name, contract, multiplier, status, trading capabilities.", units: 1, example: "/assets", tool: "list_assets" },
  { method: "GET", path: "/assets/{symbol}", summary: "One stock token's registry entry.", units: 1, params: [symbol], example: "/assets/NVDA", tool: "get_asset" },
  { method: "GET", path: "/prices/{symbol}", summary: "Robinhood's token bid/ask (already times the multiplier), the real stock's bid/ask, daily high/low/volume and trading halt flag.", units: 1, params: [symbol], example: "/prices/NVDA", tool: "get_price" },
  { method: "GET", path: "/stats/{symbol}", summary: "Live: Uniswap v3 price vs Robinhood's price (premiumPct), every USDG pool's depth, supply and market cap. Falls back to the last collector run (live: false) when the chain cannot be read.", units: 1, params: [symbol], example: "/stats/NVDA", tool: "get_stats" },
  {
    method: "GET", path: "/stats", summary: "Every token from the last collector run (about hourly): price, DEX price, premium, liquidity.", units: 1, tool: "list_stats", example: "/stats",
    params: [{ name: "sort", in: "query", required: false, description: "liquidity (default), premium or symbol", example: "liquidity", enum: ["liquidity", "premium", "symbol"] }],
  },
  {
    method: "GET", path: "/history/{symbol}", summary: "Candles of Robinhood's token price with the DEX close and pool depth per bucket, from the collector's points.", units: 1, tool: "get_history", example: "/history/NVDA?interval=1h&days=7",
    params: [symbol, { name: "interval", in: "query", required: false, description: "1h (default), 4h or 1d", example: "1h", enum: ["1h", "4h", "1d"] }, { name: "days", in: "query", required: false, description: "1 to 90, default 7", example: "7" }],
  },
  {
    method: "GET", path: "/quote", summary: "A real Uniswap v3 quote through QuoterV2 on the best USDG pool: amount out, effective price, price impact, gap to Robinhood's price.", units: 1, tool: "get_quote", example: "/quote?symbol=NVDA&side=buy&amount=100",
    params: [
      { name: "symbol", in: "query", required: true, description: "Stock token ticker", example: "NVDA" },
      { name: "side", in: "query", required: true, description: "buy (spend USDG) or sell (spend tokens)", example: "buy", enum: ["buy", "sell"] },
      { name: "amount", in: "query", required: true, description: "USDG to spend when buying, tokens to sell when selling", example: "100" },
    ],
  },
  {
    method: "POST", path: "/trade/build", summary: "Unsigned approve + swap for SwapRouter02 with a slippage floor and a 10 minute deadline. Send them yourself, in order, from the wallet that holds the input. Equito never signs or sends.", units: 2, tool: "build_trade", example: "/trade/build",
    body: {
      type: "object",
      required: ["symbol", "side", "amount", "recipient"],
      properties: {
        symbol: { type: "string", description: "Stock token ticker" },
        side: { type: "string", enum: ["buy", "sell"] },
        amount: { type: "string", description: "USDG to spend (buy) or tokens to sell (sell)" },
        recipient: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$", description: "Wallet that receives the output" },
        slippageBps: { type: "integer", minimum: 1, maximum: 500, description: "Default 50 (0.5%)" },
      },
    },
  },
  {
    method: "GET", path: "/portfolio/{address}", summary: "Every stock token a wallet holds, valued at Robinhood's live price, plus its USDG.", units: 1, tool: "get_portfolio", example: "/portfolio/0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136",
    params: [{ name: "address", in: "path", required: true, description: "Wallet address, 0x + 40 hex", example: "0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136" }],
  },
  {
    method: "GET", path: "/corporate-actions", summary: "Dividends, splits and other events that change a token's multiplier, from Robinhood.", units: 1, tool: "corporate_actions", example: "/corporate-actions",
    params: [{ name: "symbol", in: "query", required: false, description: "Only this ticker", example: "NVDA" }],
  },
  {
    method: "GET", path: "/research/{symbol}", summary: "The company behind a stock token, from SEC EDGAR: name, industry, shares outstanding, latest annual and quarterly revenue, net income, EPS, assets, liabilities, cash, operating cash flow, and recent filings with links.", units: 1, tool: "get_research", example: "/research/NVDA",
    params: [symbol, { name: "filings", in: "query", required: false, description: "How many recent filings, 1 to 40, default 10", example: "10" }],
  },
  {
    method: "GET", path: "/markets", summary: "Newest Pons launches on Robinhood Chain (token, ticker, pool, creator, time), each with how many launches in the window reuse its ticker. From the collector, about hourly.", units: 1, tool: "list_launches", example: "/markets?hours=24&limit=50",
    params: [
      { name: "hours", in: "query", required: false, description: "1 to 168, default 24", example: "24" },
      { name: "limit", in: "query", required: false, description: "1 to 200, default 50", example: "50" },
    ],
  },
  {
    method: "POST", path: "/alerts", summary: "A 7-day webhook alert: when a token's metric crosses your value, Equito POSTs a signed JSON message (equito-signature: t=..,v1=HMAC-SHA256). Checked about hourly. Returns the id and the webhook secret once.", units: 1, tool: "create_alert", example: "/alerts",
    body: {
      type: "object",
      required: ["symbol", "metric", "op", "value", "webhookUrl"],
      properties: {
        symbol: { type: "string", description: "Stock token ticker" },
        metric: { type: "string", enum: ["token_price", "dex_price", "premium_pct", "liquidity_usd"] },
        op: { type: "string", enum: ["above", "below"] },
        value: { type: "number", description: "Percent for premium_pct, USD otherwise" },
        webhookUrl: { type: "string", description: "Public https URL that receives the alert" },
      },
    },
  },
  {
    method: "GET", path: "/alerts/{id}", summary: "An alert's state: met or not, last value, times fired, last webhook status. Free.", units: 0, tool: "get_alert", example: "/alerts/{id}",
    params: [{ name: "id", in: "path", required: true, description: "al_ + 32 hex, from create_alert", example: "al_00000000000000000000000000000000" }],
  },
  {
    method: "DELETE", path: "/alerts/{id}", summary: "Stop an alert. Free.", units: 0, tool: "delete_alert", example: "/alerts/{id}",
    params: [{ name: "id", in: "path", required: true, description: "al_ + 32 hex", example: "al_00000000000000000000000000000000" }],
  },
  // Elysium (chain 99901): xStocks, EQX, Tape and Stockcore tokens, priced from their real pools against the
  // Hyperliquid xyz stock perp. Beside the Robinhood Chain API until that is switched off.
  { method: "GET", path: "/elysium/assets", summary: "Every stock token Equito lists on Elysium (xStocks, EQX, Tape, Stockcore): symbol, ticker, issuer, backing (shares or perp), contract, decimals, reference perp. Only these addresses are ever priced, so copycat tokens never show up.", units: 1, example: "/elysium/assets", tool: "elysium_list_assets" },
  { method: "GET", path: "/elysium/assets/{symbol}", summary: "Elysium tokens for one ticker (every issuer) or one token symbol or address.", units: 1, params: [elysiumQuery], example: "/elysium/assets/NVDA", tool: "elysium_get_asset" },
  { method: "GET", path: "/elysium/prices/{symbol}", summary: "Live: the Hyperliquid xyz perp (mark, oracle, 24h change, funding, open interest, volume) and each Elysium token's pool price and premium over the mark.", units: 1, params: [elysiumQuery], example: "/elysium/prices/NVDA", tool: "elysium_get_price" },
  { method: "GET", path: "/elysium/stats/{symbol}", summary: "Live: every issuer's token for a ticker with its pool price, premium over the perp mark, liquidity, 24h volume and each real pool (USDC, HYPE or WHYPE quoted; memecoin pools left out). Deepest token first.", units: 1, params: [elysiumQuery], example: "/elysium/stats/NVDA", tool: "elysium_get_stats" },
  {
    method: "GET", path: "/elysium/stats", summary: "Live: every Elysium stock token in one list with price, premium over the perp mark, liquidity and volume, plus the totals.", units: 1, tool: "elysium_list_stats", example: "/elysium/stats",
    params: [{ name: "sort", in: "query", required: false, description: "liquidity (default), premium (furthest from the perp first) or symbol", example: "liquidity", enum: ["liquidity", "premium", "symbol"] }],
  },
  {
    method: "GET", path: "/elysium/portfolio/{address}", summary: "Every listed stock token a wallet holds on Elysium, valued at its pool price (else the perp mark), plus its USDC and HYPE.", units: 1, tool: "elysium_get_portfolio", example: "/elysium/portfolio/0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136",
    params: [{ name: "address", in: "path", required: true, description: "Wallet address, 0x + 40 hex", example: "0x759Cf0e19d45c1dCA28977703b69Fd93a3f6a136" }],
  },
  {
    method: "GET", path: "/elysium/quote", summary: "A real quote for one Elysium token on Uniswap v4 or Ramses (whichever pays more), paid in USDC or native HYPE: amount out, effective price, price impact against the pool's own price, the pool and any v4 hook on it.", units: 1, tool: "elysium_get_quote", example: "/elysium/quote?symbol=wNVDAx&side=buy&amount=100",
    params: [
      { name: "symbol", in: "query", required: true, description: "One Elysium token: its symbol (wNVDAx) or address. A ticker works only when one issuer has it.", example: "wNVDAx" },
      { name: "side", in: "query", required: true, description: "buy (spend USDC or HYPE) or sell (spend tokens)", example: "buy", enum: ["buy", "sell"] },
      { name: "amount", in: "query", required: true, description: "USDC or HYPE to spend when buying, tokens to sell when selling", example: "100" },
      { name: "with", in: "query", required: false, description: "USDC (default) or HYPE", example: "USDC", enum: ["USDC", "HYPE"] },
    ],
  },
  {
    method: "POST", path: "/elysium/trade/build", summary: "Unsigned transactions for an Elysium swap at the best quote: for a token in, approve Permit2, approve the router on Permit2, then UniversalRouter.execute (v4); or approve and swap on Ramses. For HYPE in, one transaction with value. Output goes to recipient.", units: 2, tool: "elysium_build_trade", example: "/elysium/trade/build",
    body: {
      type: "object",
      required: ["symbol", "side", "amount", "recipient"],
      properties: {
        symbol: { type: "string", description: "One Elysium token: symbol (wNVDAx) or address" },
        side: { type: "string", enum: ["buy", "sell"] },
        amount: { type: "string", description: "USDC or HYPE to spend (buy) or tokens to sell (sell)" },
        with: { type: "string", enum: ["USDC", "HYPE"], description: "Default USDC" },
        recipient: { type: "string", description: "Wallet that receives the output" },
        slippageBps: { type: "integer", minimum: 1, maximum: 500, description: "Default 50 (0.5%)" },
      },
    },
  },
  {
    method: "GET", path: "/elysium/history/{symbol}", summary: "Candles of one Elysium token's pool price from Equito's own snapshots (a collector run about every 15 minutes, sometimes later), with the perp mark and liquidity at the end of each bucket. Takes a token symbol (wNVDAx); a ticker with several issuers answers 400 with the choices.", units: 1, tool: "elysium_get_history", example: "/elysium/history/wNVDAx?interval=1h&days=7",
    params: [
      { name: "symbol", in: "path", required: true, description: "An Elysium token symbol, e.g. wNVDAx", example: "wNVDAx" },
      { name: "interval", in: "query", required: false, description: "1h (default), 4h or 1d", example: "1h", enum: ["1h", "4h", "1d"] },
      { name: "days", in: "query", required: false, description: "1 to 90, default 7", example: "7" },
    ],
  },
  {
    method: "GET", path: "/elysium/launches", summary: "Newest Montra launches on Elysium (token, ticker, v4 pool id, creator, quote, time), each with what the launch transaction's own buy spent and the share of supply it got, whether fees are locked, and how many launches in the window reuse its ticker or come from its creator. Read by the collector about every 15 minutes, sometimes later.", units: 1, tool: "elysium_list_launches", example: "/elysium/launches?hours=24&limit=50",
    params: [
      { name: "hours", in: "query", required: false, description: "1 to 168, default 24", example: "24" },
      { name: "limit", in: "query", required: false, description: "1 to 200, default 50", example: "50" },
    ],
  },
  {
    method: "POST", path: "/elysium/alerts", summary: "A 7-day webhook alert on one Elysium token, checked on every collector run (about every 15 minutes): when its metric crosses your value, Equito POSTs a signed JSON message (equito-signature: t=..,v1=HMAC-SHA256). Read or stop it at /alerts/{id}. Returns the id and the webhook secret once.", units: 1, tool: "elysium_create_alert", example: "/elysium/alerts",
    body: {
      type: "object",
      required: ["symbol", "metric", "op", "value", "webhookUrl"],
      properties: {
        symbol: { type: "string", description: "An Elysium token symbol exactly as listed, e.g. wNVDAx" },
        metric: { type: "string", enum: ["price_usd", "perp_mark", "premium_pct", "liquidity_usd"] },
        op: { type: "string", enum: ["above", "below"] },
        value: { type: "number", description: "Percent for premium_pct, USD otherwise" },
        webhookUrl: { type: "string", description: "Public https URL that receives the alert" },
      },
    },
  },
  { method: "GET", path: "/elysium/research/{symbol}", summary: "The company behind an Elysium stock token, from SEC EDGAR (same answer as /research). Index tokens (SP500, XYZ100) and GOLD have no company.", units: 1, params: [elysiumQuery], example: "/elysium/research/NVDA", tool: "elysium_get_research" },
];

export const PAID_PREFIX = "/v1/paid";

const priceText = callPrice;

export function apiIndex(origin: string) {
  return {
    name: "Equito API",
    description: DESCRIPTION,
    version: VERSION,
    endpoints: CATALOG.map((e) => `${e.method} /v1${e.path}`).concat("GET /v1/pricing"),
    llms: origin + "/llms.txt",
    openapi: origin + "/openapi.json",
    x402: origin + "/.well-known/x402",
    agentCard: origin + "/.well-known/agent.json",
    status: origin + "/status",
    mcp: origin + "/mcp",
    docs: SITE_URL + "/docs",
  };
}

export function llmsTxt(origin: string): string {
  const lines = CATALOG.map((e) => `- ${e.method} ${origin}/v1${e.path}: ${e.summary} (${e.units === 1 ? "1 call" : `${e.units} calls`}, ${priceText(e.units)} when paid)`).join("\n");
  return `# Equito

> ${DESCRIPTION}

## Connect
- REST: ${origin}/v1 (CORS open, no signup; a prepaid key is optional)
- Remote MCP (POST, stateless JSON-RPC): ${origin}/mcp
- OpenAPI 3.1: ${origin}/openapi.json
- x402 listing: ${origin}/.well-known/x402
- A2A agent card: ${origin}/.well-known/agent.json
- Status: ${origin}/status

## Quick start
\`\`\`bash
curl ${origin}/v1/stats/NVDA
curl "${origin}/v1/quote?symbol=NVDA&side=buy&amount=100"
curl ${origin}/v1/elysium/stats/NVDA
\`\`\`

## Endpoints
${lines}
- GET ${origin}/v1/pricing: free. Price, free calls, every payment option (rails), the deposit address for prepaid keys, holder price.
- POST ${origin}/v1/keys, POST ${origin}/v1/keys/rotate, GET ${origin}/v1/keys/me: free. Prepaid keys, see below.
- GET ${origin}/v1/holder?address=0x...: free. Does this wallet get the holder price right now (live balance read)? 404 holder_price_off until $EQUITO launches.

## Paying (x402 v${X402_VERSION})
- ${FREE_CALLS_PER_DAY} free calls per caller IP per UTC day (header x-free-calls-left), counted only when the answer is 2xx.
- After that a call answers 402 with the terms in the body and, base64, in the PAYMENT-REQUIRED header: ${priceText(1)} per call (trade/build costs 2 calls), scheme exact. accepts lists each option; sign ONE:
  - USDC on Base: ${UNIT_AMOUNT} base units of ${BASE_USDC} (6 decimals), network ${BASE_NETWORK}, facilitator ${PAYAI_FACILITATOR}.
  - USDG on Robinhood Chain, when offered: ${UNIT_AMOUNT} base units of ${USDG} (6 decimals), network ${NETWORK}, facilitator ${DEFAULT_FACILITATOR}.
- Repeat the call with the base64 payload in PAYMENT-SIGNATURE. You are charged only when the answer is 2xx; the answer then carries PAYMENT-RESPONSE with the transaction.
- ${origin}${PAID_PREFIX}/... is the same API with no free tier: it answers 402 until paid (this is what the x402 listing points at).
- Holders of the $EQUITO token pay half once the token is live: send x-holder: <your address> and pay from that address.

## Prepaid key
- Send USDC on Elysium (${ELYSIUM_USDC}, 6 decimals) to the deposit address in GET /v1/pricing (deposit.sendTo).
- POST /v1/keys {"txHash", "signature"}, where the sending wallet personal_signs "Equito deposit <txHash in lowercase>". The answer holds the key (eq_ + 64 hex) once; Equito stores only its hash.
- Send the key as ${KEY_HEADER} (or Authorization: Bearer eq_...). Each call is charged from the balance at the same price; x-balance-usd shows what is left; GET /v1/keys/me reads it. More deposits from the same wallet top it up.
- The balance never expires and is not refunded.
- Lost key: POST /v1/keys/rotate {"timestamp", "signature"} signing "Equito new key <timestamp>" (unix ms, within 10 minutes, each timestamp once). The old key stops working.

## Numbers
- tokenPrice is Robinhood's price for one token (the middle of its own token bid/ask, already times the multiplier). It is null when the bid/ask spread (spreadPct) is wider than ${MAX_SPREAD_PCT}%, which happens outside US market hours; priceNote then says so.
- dexPrice is the deepest Uniswap v3 USDG pool. A pool counts only with in-range liquidity, both tokens inside and a price within 10x of Robinhood's.
- premiumPct = dexPrice / tokenPrice - 1, in percent. Positive means the token costs more on chain. null whenever tokenPrice is null.
- /stats and /history come from a collector that runs about once an hour; every answer says when (updatedAt).
- Elysium: priceUsd is the deepest trusted pool (quoted in USDC, HYPE or WHYPE); premiumPct is that price against the Hyperliquid xyz perp mark. Only tokens on Equito's list are priced, so copycat contracts never show up. Elysium pools, history, alerts and launches come from Equito's collector, which runs about every 15 minutes (GitHub sometimes starts it later); pool prices older than 3 hours are not served.

## Safety
Equito never holds keys and never signs or sends anything. trade/build returns unsigned transactions; check them before you sign. Data, not investment advice.
`;
}

export function x402Listing(origin: string, env: RailEnv) {
  const payTo = env.X402_PAY_TO ?? "";
  const rails = railsFor(env);
  if (rails.length === 0) return { version: 1, description: DESCRIPTION, resources: [], items: [] };
  const items = CATALOG.filter((e) => e.units > 0).map((e) => {
    const url = origin + PAID_PREFIX + e.example;
    return {
      resource: url,
      type: "http",
      x402Version: X402_VERSION,
      accepts: rails.map((r) => requirementsFor(r, payTo, amountFor(e.units))),
      metadata: { method: e.method, description: e.summary, mimeType: "application/json", ...(e.body ? { input: e.body } : {}) },
    };
  });
  return { version: 1, description: DESCRIPTION, resources: items.map((i) => i.resource), items };
}


// A2A agent card (/.well-known/agent.json): one skill per paid endpoint, plus the REST and MCP interfaces.
export function agentCard(origin: string) {
  const tags: Record<string, string[]> = {
    list_assets: ["registry"], get_asset: ["registry"], get_price: ["prices"], get_stats: ["dex", "premium", "liquidity"],
    list_stats: ["dex", "premium"], get_history: ["candles"], get_quote: ["uniswap", "quote"], build_trade: ["uniswap", "trade"],
    get_portfolio: ["wallet"], corporate_actions: ["dividends", "splits"], get_research: ["sec", "fundamentals"],
    list_launches: ["pons", "launches"], create_alert: ["webhook", "alerts"],
  };
  return {
    protocolVersion: "0.3.0",
    name: "Equito",
    description: DESCRIPTION,
    url: origin + "/v1",
    preferredTransport: "HTTP+JSON",
    additionalInterfaces: [
      { url: origin + "/v1", transport: "HTTP+JSON" },
      { url: origin + "/mcp", transport: "MCP-STREAMABLE-HTTP" },
    ],
    provider: { organization: "Equito", url: SITE_URL },
    version: VERSION,
    documentationUrl: origin + "/llms.txt",
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: CATALOG.filter((e) => e.units > 0).map((e) => ({
      id: e.tool,
      name: e.tool.replace(/_/g, " "),
      description: `${e.summary} ${e.method} /v1${e.path}. ${FREE_CALLS_PER_DAY} free calls a day per IP, then ${priceText(e.units)} over x402 (USDC on Base or USDG) or from a prepaid key.`,
      tags: ["robinhood-chain", "stock-tokens", "x402", ...(tags[e.tool] ?? [])],
      examples: [`${e.method} ${origin}/v1${e.example}`],
      inputModes: ["application/json"],
      outputModes: ["application/json"],
    })),
  };
}

const str = { type: "string" };
export function openApi(origin: string) {
  const errorRef = { $ref: "#/components/schemas/Error" };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of CATALOG) {
    const op = {
      operationId: e.tool,
      summary: e.summary,
      parameters: [
        ...(e.params ?? []).map((p) => ({ name: p.name, in: p.in, required: p.required, description: p.description, schema: { type: "string", ...(p.enum ? { enum: p.enum } : {}) }, example: p.example })),
        { name: "PAYMENT-SIGNATURE", in: "header", required: false, description: "base64 x402 v2 payment payload (after the free calls)", schema: str },
        { name: "x-holder", in: "header", required: false, description: "Your address, for the holder price once $EQUITO is live", schema: str },
        { name: KEY_HEADER, in: "header", required: false, description: "A prepaid key (eq_ + 64 hex) from POST /v1/keys; the call is charged from its balance", schema: str },
      ],
      ...(e.body ? { requestBody: { required: true, content: { "application/json": { schema: e.body } } } } : {}),
      ...(e.units > 0 ? {
        "x-payment": {
          protocol: "x402", version: X402_VERSION, scheme: "exact", amount: amountFor(e.units), priceUsd: UNIT_USD * e.units, freeCallsPerDay: FREE_CALLS_PER_DAY,
          // Every rail Equito can offer; the 402 answer lists the ones live right now.
          options: [{ network: BASE_NETWORK, asset: BASE_USDC }, { network: NETWORK, asset: USDG }],
        },
      } : {}),
      responses: {
        "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
        "400": { description: "Invalid input", content: { "application/json": { schema: errorRef } } },
        "402": { description: "Payment required (x402 v2). Same JSON base64 in the PAYMENT-REQUIRED header.", headers: { "PAYMENT-REQUIRED": { schema: str } } },
        "404": { description: "Unknown symbol or no pool", content: { "application/json": { schema: errorRef } } },
        "502": { description: "An upstream (Robinhood, Hyperliquid, DexScreener or the chain) could not be read; nothing charged", content: { "application/json": { schema: errorRef } } },
      },
    };
    paths["/v1" + e.path] = { ...(paths["/v1" + e.path] ?? {}), [e.method.toLowerCase()]: op };
  }
  paths["/v1/pricing"] = { get: { operationId: "get_pricing", summary: "Price, free calls, every payment option, the deposit address for prepaid keys, holder price. Free.", responses: { "200": { description: "OK" } } } };
  return {
    openapi: "3.1.0",
    info: { title: "Equito API", version: VERSION, description: DESCRIPTION },
    servers: [{ url: origin }],
    paths,
    components: {
      schemas: {
        Error: { type: "object", properties: { error: { type: "object", properties: { code: str, message: str } } } },
      },
    },
  };
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export function discovery(req: Request, env: { X402_PAY_TO?: string }): Response | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const url = new URL(req.url);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const text = (body: string, type: string) =>
    new Response(req.method === "HEAD" ? null : body, { status: 200, headers: { "content-type": type, "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } });
  switch (path) {
    case "/":
      return json(200, apiIndex(origin));
    case "/llms.txt":
      return text(llmsTxt(origin), "text/plain; charset=utf-8");
    case "/openapi.json":
    case "/v1/openapi.json":
      return text(pretty(openApi(origin)), "application/json; charset=utf-8");
    case "/.well-known/agent.json":
      return text(pretty(agentCard(origin)), "application/json; charset=utf-8");
    case "/.well-known/x402":
      return text(pretty(x402Listing(origin, env)), "application/json; charset=utf-8");
    default:
      return null;
  }
}
