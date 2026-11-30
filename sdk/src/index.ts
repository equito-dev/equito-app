// Equito SDK: one small class over the Equito API (https://api.equito.pro). No dependencies, works in Node 18+,
// browsers, Deno, Bun and Workers.
//
//   import { Equito } from "equito";
//   const eq = new Equito();
//   const nvda = await eq.stats("NVDA");          // DEX price vs Robinhood's price, pools, supply
//   const q = await eq.quote({ symbol: "NVDA", side: "buy", amount: "100" });
//
// 50 calls a day per IP are free. After that a call answers 402 (x402 v2) with several ways to pay: USDC on Base
// (eip155:8453, listed first) or USDG on Robinhood Chain (eip155:4663). Pass `pay` and the SDK signs and retries once
// for you: `pay` gets the chosen offer and returns the base64 PAYMENT-SIGNATURE, signed by your own wallet (any x402
// client library can build it). `network` picks the offer. Equito never sees or holds your keys.
//
// Or skip x402: deposit USDC on Elysium, claim a prepaid key with `claimKey`, and pass it as `apiKey`.
// Elysium data lives under `eq.elysium` (eq.elysium.stats("NVDA")).

// Same value as API_URL in api/src/hosts.ts (a test keeps them equal). The published package cannot import it, so the
// address is written here too; changing it means changing both and publishing a new version.
export const DEFAULT_BASE_URL = "https://api.equito.pro";

export type PaymentRequirements = {
  scheme: "exact";
  network: string; // eip155:8453 (USDC on Base) or eip155:4663 (USDG on Robinhood Chain)
  amount: string; // base units of the asset named below (6 decimals for both today): 20000 = $0.02
  asset: string; // token contract of the offer
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};
export type PaymentRequired = { x402Version: number; error?: string; resource?: unknown; accepts: PaymentRequirements[] };

export type EquitoOptions = {
  baseUrl?: string;
  /** Signs the x402 payment for the chosen offer with your wallet and returns the base64 PAYMENT-SIGNATURE payload. */
  pay?: (requirements: PaymentRequirements, paymentRequired: PaymentRequired) => Promise<string>;
  /**
   * Which offer to pay, by CAIP-2 network, e.g. "eip155:4663" for USDG on Robinhood Chain. A list is tried in order.
   * Without it (and without `choose`) the first offer is paid, which is USDC on Base. If none of the networks is
   * offered the call throws EquitoError (402, "no_supported_offer") and nothing is paid.
   */
  network?: string | string[];
  /** Full control: pick one of the offers yourself. Return undefined to refuse them all. Wins over `network`. */
  choose?: (accepts: PaymentRequirements[], paymentRequired: PaymentRequired) => PaymentRequirements | undefined;
  /** A prepaid key (eq_ + 64 hex), sent as x-api-key on every call. Calls are then charged from its balance. */
  apiKey?: string;
  /** Your address, for the holder price once $EQUITO is live. Payments must then come from this address. */
  holder?: string;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
};

export class EquitoError extends Error {
  status: number;
  code: string;
  /** Present on a 402 that was not paid (no `pay` given, or the payment was refused). */
  paymentRequired?: PaymentRequired;
  constructor(status: number, code: string, message: string, paymentRequired?: PaymentRequired) {
    super(message);
    this.name = "EquitoError";
    this.status = status;
    this.code = code;
    this.paymentRequired = paymentRequired;
  }
}

export type CallInfo = {
  /** Free calls left today for this IP (null once you are paying). */
  freeCallsLeft: number | null;
  /** base64 PAYMENT-RESPONSE (transaction, payer) when this call was paid. */
  paymentResponse: string | null;
  /** Balance left on the prepaid key in USD after this call (x-balance-usd); null without a key. */
  balanceUsd: number | null;
};

// ---- Response shapes (the fields most callers use; the API may add more) ----
export type Asset = {
  symbol: string; name: string; address: string | null; chainId: number; multiplier: number;
  pendingMultiplier: number | null; pendingMultiplierAt: string | null; status: string | null; tradingCapabilities: unknown;
};
export type Price = {
  symbol: string; name: string; address: string | null; multiplier: number;
  /** null when Robinhood's bid/ask spread is wider than 5% (outside US market hours); priceNote says why. */
  tokenPrice: number | null; spreadPct: number; priceNote?: string;
  token: { bid: number; ask: number };
  stock: { bid: number; ask: number; mid: number; dailyHigh: number | null; dailyLow: number | null; dailyVolume: number | null };
  mintBurnUsdVolume: number | null; isTradingHalt: boolean; generatedAt: string | null;
};
export type Pool = { address: string; fee: number; feePct: number; dexPrice: number | null; tokenBalance: number; usdgBalance: number; liquidityUsd: number | null; activeLiquidity: string };
export type Stats = {
  symbol: string; name: string | null; address: string | null; supply: number | null; marketCapUsd?: number | null;
  tokenPrice: number | null; dexPrice: number | null; premiumPct: number | null; liquidityUsd: number | null;
  spreadPct?: number | null; priceNote?: string;
  pools?: Pool[]; live?: boolean; updatedAt?: string;
};
export type StatsList = { count: number; updatedAt: string | null; tokens: Stats[] };
export type Candle = { t: string; open: number; high: number; low: number; close: number; dexClose: number | null; liquidityUsd: number | null; points: number };
export type History = { symbol: string; interval: string; days: number; count: number; candles: Candle[] };
export type Quote = {
  symbol: string; side: "buy" | "sell"; amountIn: string; amountOut: string; tokenIn: string; tokenOut: string;
  price: number; pool: string; feePct: number; priceImpactPct: number | null; vsTokenPricePct: number | null; tokenPrice: number | null;
  priceNote?: string;
};
export type UnsignedTx = { to: string; data: string; value: "0"; description: string };
export type TradeBuild = { quote: Quote; recipient: string; slippageBps: number; amountOutMinimum: string; deadline: number; chainId: number; transactions: UnsignedTx[] };
export type Holding = { symbol: string; name: string; address: string; balance: number; price: number | null; valueUsd: number | null };
export type Portfolio = { address: string; holdings: Holding[]; usdg: number; totalUsd: number; tokensChecked: number };
export type CorporateAction = { id: string | null; symbol: string; type: string | null; status: string | null; processDate: string | null; address: string | null; details: unknown };
export type Figure = { value: number; periodEnd: string; form: string | null; fiscalYear: number | null } | null;
export type Figures = Record<"revenue" | "netIncome" | "epsDiluted" | "totalAssets" | "totalLiabilities" | "cash" | "operatingCashFlow", Figure>;
export type Research = {
  symbol: string; cik: string; name: string; industry: string | null; exchanges: string[]; fiscalYearEnd: string | null;
  sharesOutstanding: { value: number; asOf: string } | null; annual: Figures; quarter: Figures;
  filings: { form: string; filed: string | null; reportDate: string | null; description: string | null; url: string | null }[];
};
export type Launch = { token: string; symbol: string | null; name: string | null; pool: string; creator: string; createdAt: string; block: number; sameTickerInWindow: number | null; creatorLaunchesInWindow: number };
export type Markets = { hours: number; total: number; updatedAt: string | null; launches: Launch[] };
export type AlertMetric = "token_price" | "dex_price" | "premium_pct" | "liquidity_usd";
export type Alert = {
  id: string; symbol: string; metric: AlertMetric | ElysiumAlertMetric; op: "above" | "below"; value: number; webhookHost: string; createdAt: string; expiresAt: string;
  met: boolean | null; lastValue: number | null; lastChecked: string | null; fired: number; lastFired: string | null; lastStatus: number | null;
};
export type Rail = { network: string; asset: string; symbol: string; decimals: number; facilitator: string };
export type DepositTerms = { network: string; asset: string; symbol: string; decimals: number; sendTo: string; claim: string; sign: string; rules: string };
export type Pricing = {
  freeCallsPerDay: number; priceUsd: number; tradeBuildPriceUsd: number;
  /** Base units of the first rail's asset. asset/network/facilitator describe the first rail; null when none is set up. */
  amount: string; asset: string | null; network: string | null;
  payTo: string | null; facilitator: string | null;
  /** Every x402 rail (USDC on Base first, then USDG on Robinhood Chain when set up). */
  rails: Rail[];
  /** Where to send USDC on Elysium for a prepaid key; null when keys are off. */
  deposit: DepositTerms | null;
  keyHeader: string;
  holder: { token: string; minBalance: string; discountPct: number; header: string } | null;
};

// ---- Prepaid keys ----
export type KeyClaim = {
  owner: string; txHash: string; credited: string; creditedUsd: number; balance: string; balanceUsd: number; note: string;
  /** Only on the first deposit of a wallet. Shown once: save it. */
  key?: string;
};
export type KeyRotation = { owner: string; key: string; balance: string; balanceUsd: number; note: string };
export type KeyInfo = {
  owner: string; balance: string; balanceUsd: number; deposited: string; depositedUsd: number; calls: number; createdAt: string; lastUsed: string | null;
};

// ---- Elysium ----
export type ElysiumIssuer = "xstocks" | "eqx" | "tape" | "stockcore";
export type ElysiumToken = {
  symbol: string; ticker: string; name: string; issuer: ElysiumIssuer; issuerName: string; issuerUrl: string | null;
  backing: "shares" | "perp"; address: string; decimals: number; perp: string | null;
};
export type ElysiumAssets = {
  chainId: number; count: number; issuers: Record<ElysiumIssuer, { name: string; url: string | null; backing: "shares" | "perp" }>; assets: ElysiumToken[];
};
export type ElysiumAsset = { chainId: number; ticker: string; assets: ElysiumToken[] };
export type ElysiumPerp = {
  market: string; mark: number; oracle: number | null; prevDay: number | null; change24hPct: number | null;
  fundingHourly: number | null; openInterestUsd: number | null; volume24hUsd: number | null;
};
export type ElysiumPrice = {
  chainId: number; ticker: string; perp: ElysiumPerp | null;
  tokens: { symbol: string; issuer: ElysiumIssuer; priceUsd: number | null; premiumPct: number | null; liquidityUsd: number | null }[];
  /** Sources that could not be read this time, e.g. "hyperliquid" or "pools:wNVDAx". Their fields are null. */
  unavailable: string[]; readAt: string;
};
export type ElysiumPool = { pair: string; dex: string; quote: string; priceUsd: number; liquidityUsd: number; volume24hUsd: number; url: string | null };
export type ElysiumTokenStats = {
  symbol: string; ticker: string; name: string; issuer: ElysiumIssuer; issuerName: string; backing: "shares" | "perp"; address: string; decimals: number;
  priceUsd: number | null; premiumPct: number | null; liquidityUsd: number | null; volume24hUsd: number | null; pools: ElysiumPool[] | null; perp: string | null;
};
export type ElysiumStats = {
  chainId: number; ticker: string;
  perp: { market: string; mark: number; oracle: number | null; prevDay: number | null; fundingHourly: number | null; openInterest: number | null; openInterestUsd: number | null; volume24hUsd: number | null } | null;
  tokens: ElysiumTokenStats[]; unavailable: string[]; readAt: string;
};
export type ElysiumStatsRow = Omit<ElysiumTokenStats, "pools"> & { pools: number | null; perpMark: number | null };
export type ElysiumStatsList = {
  chainId: number; sort: "liquidity" | "premium" | "symbol"; count: number; liquidityUsd: number; volume24hUsd: number;
  rows: ElysiumStatsRow[]; unavailable: string[]; readAt: string;
};
export type ElysiumCandle = { t: string; open: number; high: number; low: number; close: number; perpClose: number | null; liquidityUsd: number | null; points: number };
export type ElysiumHistory = { symbol: string; ticker: string; interval: string; days: number; count: number; candles: ElysiumCandle[]; source: string };
export type ElysiumQuote = {
  chainId: number; symbol: string; ticker: string; side: "buy" | "sell"; with: "USDC" | "HYPE"; amountIn: string; amountOut: string;
  tokenIn: string; tokenOut: string; price: number; priceImpactPct: number | null; pool: string; dex: string;
  /** The v4 hook contract on the pool, which runs on every swap; null when there is none. */
  hooks: string | null; poolsCompared: number;
};
export type ElysiumTradeBuild = { quote: ElysiumQuote; recipient: string; slippageBps: number; amountOutMinimum: string; deadline: number; chainId: number; transactions: UnsignedTx[] };
export type ElysiumHolding = { symbol: string; ticker: string; issuer: ElysiumIssuer; address: string; balance: number; price: number | null; priceSource: "pool" | "perp" | null; valueUsd: number | null };
export type ElysiumPortfolio = { chainId: number; address: string; holdings: ElysiumHolding[]; usdc: number; hype: number; totalUsd: number; tokensChecked: number };
export type ElysiumLaunch = {
  token: string; symbol: string | null; name: string | null; poolId: string; creator: string; quote: string; quoteAddress: string; createdAt: string;
  block: number; tx: string; firstBuyIn: number | null; firstBuySupplyPct: number | null; feeLocked: boolean;
  sameTickerInWindow: number | null; creatorLaunchesInWindow: number;
};
export type ElysiumLaunches = { hours: number; total: number; updatedAt: string | null; lastBlock: number | null; launches: ElysiumLaunch[]; source: string };
export type ElysiumAlertMetric = "price_usd" | "perp_mark" | "premium_pct" | "liquidity_usd";

const KEY = /^eq_[0-9a-f]{64}$/;
const SYMBOL = /^[A-Za-z][A-Za-z0-9.\-]{0,11}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ELYSIUM_QUERY = /^([A-Za-z][A-Za-z0-9.\-]{0,11}|0x[0-9a-fA-F]{40})$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;

function fromBase64Json(text: string): unknown {
  try {
    const bin = atob(text.trim());
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return undefined;
  }
}

export class Equito {
  readonly baseUrl: string;
  /** Free calls left and the payment receipt of the most recent call. */
  last: CallInfo = { freeCallsLeft: null, paymentResponse: null, balanceUsd: null };
  /** Elysium endpoints: stock tokens priced from their real pools against the Hyperliquid perp. */
  readonly elysium: ElysiumApi;
  private opts: EquitoOptions;
  private f: typeof fetch;

  constructor(opts: EquitoOptions = {}) {
    this.opts = opts;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.f = opts.fetch ?? ((input, init) => fetch(input, init));
    if (opts.holder !== undefined && !ADDRESS.test(opts.holder)) throw new TypeError("holder must be an address: 0x + 40 hex");
    if (opts.apiKey !== undefined && !KEY.test(opts.apiKey)) throw new TypeError("apiKey must look like eq_ + 64 hex"); // the key itself is never echoed
    this.elysium = new ElysiumApi((m, p, b) => this.request(m, p, b));
  }

  /** The offer to pay: `choose`, else the first offer on one of the `network`s, else the first offer. */
  private pick(terms: PaymentRequired): PaymentRequirements | undefined {
    const { choose, network } = this.opts;
    if (choose) return choose(terms.accepts, terms);
    if (network === undefined) return terms.accepts[0];
    for (const n of Array.isArray(network) ? network : [network]) {
      const hit = terms.accepts.find((a) => a.network === n);
      if (hit) return hit;
    }
    return undefined;
  }

  private async request<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", ...this.opts.headers };
    if (this.opts.holder) headers["x-holder"] = this.opts.holder;
    if (this.opts.apiKey) headers["x-api-key"] = this.opts.apiKey;
    if (body !== undefined) headers["content-type"] = "application/json";
    const send = (extra: Record<string, string> = {}) =>
      this.f(this.baseUrl + path, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

    let res = await send();
    if (res.status === 402) {
      const terms = ((await res.clone().json().catch(() => undefined)) ?? fromBase64Json(res.headers.get("payment-required") ?? "")) as PaymentRequired | undefined;
      // A 402 with no offers (a prepaid key out of balance) is a plain API error, handled below.
      if (Array.isArray(terms?.accepts) && terms.accepts.length > 0) {
        if (!this.opts.pay) throw new EquitoError(402, "payment_required", typeof terms.error === "string" ? terms.error : "Payment required.", terms);
        const req = this.pick(terms);
        if (!req) throw new EquitoError(402, "no_supported_offer", `None of the offered networks is accepted here (offered: ${terms.accepts.map((a) => a.network).join(", ")}).`, terms);
        res = await send({ "payment-signature": await this.opts.pay(req, terms) });
      }
    }
    const left = res.headers.get("x-free-calls-left");
    const bal = res.headers.get("x-balance-usd");
    this.last = { freeCallsLeft: left === null ? null : Number(left), paymentResponse: res.headers.get("payment-response"), balanceUsd: bal === null ? null : Number(bal) };
    const data = (await res.json().catch(() => undefined)) as any;
    if (!res.ok) {
      const e = data?.error;
      if (res.status === 402 && typeof e?.code !== "string") throw new EquitoError(402, "payment_refused", typeof data?.error === "string" ? data.error : "The payment was not accepted.", data);
      throw new EquitoError(res.status, typeof e?.code === "string" ? e.code : `http_${res.status}`, typeof e?.message === "string" ? e.message : `Equito answered ${res.status}.`);
    }
    return data as T;
  }

  private sym(symbol: string): string {
    if (!SYMBOL.test(symbol)) throw new TypeError(`Not a ticker: ${symbol}`);
    return encodeURIComponent(symbol.toUpperCase());
  }

  /** Every stock token on Robinhood Chain. */
  async assets(): Promise<Asset[]> {
    return (await this.request<{ assets: Asset[] }>("GET", "/v1/assets")).assets;
  }
  asset(symbol: string): Promise<Asset> {
    return this.request("GET", `/v1/assets/${this.sym(symbol)}`);
  }
  /** Robinhood's token bid/ask and the real stock's quote. */
  price(symbol: string): Promise<Price> {
    return this.request("GET", `/v1/prices/${this.sym(symbol)}`);
  }
  /** One token live (DEX price, premium, pools), or every token from the last collector run when no symbol is given. */
  stats(symbol: string): Promise<Stats>;
  stats(opts?: { sort?: "liquidity" | "premium" | "symbol" }): Promise<StatsList>;
  stats(arg?: string | { sort?: "liquidity" | "premium" | "symbol" }): Promise<Stats | StatsList> {
    if (typeof arg === "string") return this.request("GET", `/v1/stats/${this.sym(arg)}`);
    return this.request("GET", `/v1/stats${arg?.sort ? `?sort=${arg.sort}` : ""}`);
  }
  history(symbol: string, opts: { interval?: "1h" | "4h" | "1d"; days?: number } = {}): Promise<History> {
    const q = new URLSearchParams();
    if (opts.interval) q.set("interval", opts.interval);
    if (opts.days !== undefined) q.set("days", String(opts.days));
    return this.request("GET", `/v1/history/${this.sym(symbol)}${[...q].length ? "?" + q : ""}`);
  }
  /** A real Uniswap v3 quote. amount: USDG to spend (buy) or tokens to sell (sell). */
  quote(o: { symbol: string; side: "buy" | "sell"; amount: string | number }): Promise<Quote> {
    const q = new URLSearchParams({ symbol: o.symbol.toUpperCase(), side: o.side, amount: String(o.amount) });
    return this.request("GET", `/v1/quote?${q}`);
  }
  /** Unsigned approve + swap to send from your own wallet. Costs 2 calls. */
  buildTrade(o: { symbol: string; side: "buy" | "sell"; amount: string | number; recipient: string; slippageBps?: number }): Promise<TradeBuild> {
    if (!ADDRESS.test(o.recipient)) throw new TypeError("recipient must be an address: 0x + 40 hex");
    return this.request("POST", "/v1/trade/build", { ...o, symbol: o.symbol.toUpperCase(), amount: String(o.amount) });
  }
  portfolio(address: string): Promise<Portfolio> {
    if (!ADDRESS.test(address)) throw new TypeError("address must be 0x + 40 hex");
    return this.request("GET", `/v1/portfolio/${address}`);
  }
  async corporateActions(symbol?: string): Promise<CorporateAction[]> {
    return (await this.request<{ actions: CorporateAction[] }>("GET", `/v1/corporate-actions${symbol ? `?symbol=${this.sym(symbol)}` : ""}`)).actions;
  }
  research(symbol: string, opts: { filings?: number } = {}): Promise<Research> {
    return this.request("GET", `/v1/research/${this.sym(symbol)}${opts.filings ? `?filings=${opts.filings}` : ""}`);
  }
  /** Newest Pons launches, each with how many launches in the window reuse its ticker. */
  markets(opts: { hours?: number; limit?: number } = {}): Promise<Markets> {
    const q = new URLSearchParams();
    if (opts.hours !== undefined) q.set("hours", String(opts.hours));
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    return this.request("GET", `/v1/markets${[...q].length ? "?" + q : ""}`);
  }
  /** A 7-day webhook alert. Keep the returned id and webhookSecret: they are shown only once. */
  createAlert(o: { symbol: string; metric: AlertMetric; op: "above" | "below"; value: number; webhookUrl: string }): Promise<{ alert: Alert; webhookSecret: string }> {
    return this.request("POST", "/v1/alerts", { ...o, symbol: o.symbol.toUpperCase() });
  }
  async alert(id: string): Promise<Alert> {
    return (await this.request<{ alert: Alert }>("GET", `/v1/alerts/${encodeURIComponent(id)}`)).alert;
  }
  async deleteAlert(id: string): Promise<void> {
    await this.request("DELETE", `/v1/alerts/${encodeURIComponent(id)}`);
  }
  pricing(): Promise<Pricing> {
    return this.request("GET", "/v1/pricing");
  }

  // ---- Prepaid keys (free calls). Deposit USDC on Elysium to pricing().deposit.sendTo first. ----
  /**
   * Claims the key for a USDC deposit. `signature` is the depositing wallet's personal_sign of
   * depositMessage(txHash). The first deposit of a wallet answers with `key`, shown once; later ones add to it.
   */
  claimKey(o: { txHash: string; signature: string }): Promise<KeyClaim> {
    if (!TX_HASH.test(o.txHash)) throw new TypeError("txHash must be 0x + 64 hex");
    if (!SIGNATURE.test(o.signature)) throw new TypeError("signature must be 0x + 130 hex");
    return this.request("POST", "/v1/keys", { txHash: o.txHash.toLowerCase(), signature: o.signature });
  }
  /** Replaces a lost or leaked key. `signature` signs rotateMessage(timestamp); timestamp is unix ms (Date.now()), within 10 minutes of the server clock, and each one works once. */
  rotateKey(o: { timestamp: number; signature: string }): Promise<KeyRotation> {
    if (!Number.isSafeInteger(o.timestamp)) throw new TypeError("timestamp must be an integer (unix ms)");
    if (!SIGNATURE.test(o.signature)) throw new TypeError("signature must be 0x + 130 hex");
    return this.request("POST", "/v1/keys/rotate", o);
  }
  /** Balance and use of the key set in `apiKey`. */
  keyInfo(): Promise<KeyInfo> {
    return this.request("GET", "/v1/keys/me");
  }
}

/** The text a wallet signs (personal_sign) to claim a deposit. */
export const depositMessage = (txHash: string): string => `Equito deposit ${txHash.toLowerCase()}`;
/** The text a wallet signs (personal_sign) to rotate its key. */
export const rotateMessage = (timestamp: number): string => `Equito new key ${timestamp}`;

type Requester = <T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) => Promise<T>;

/** client.elysium: the same calls as the Robinhood Chain ones, for the stock tokens on Elysium. */
export class ElysiumApi {
  private request: Requester;
  constructor(request: Requester) {
    this.request = request;
  }

  /** A ticker (NVDA, every issuer), a token symbol (wNVDAx; case kept) or a token address. */
  private q(query: string): string {
    if (!ELYSIUM_QUERY.test(query)) throw new TypeError(`Not a ticker, token symbol or address: ${query}`);
    return encodeURIComponent(query);
  }

  /** Every listed token, with the issuers. Only these addresses are ever priced. */
  assets(): Promise<ElysiumAssets> {
    return this.request("GET", "/v1/elysium/assets");
  }
  asset(query: string): Promise<ElysiumAsset> {
    return this.request("GET", `/v1/elysium/assets/${this.q(query)}`);
  }
  /** The Hyperliquid perp (mark, funding, open interest) and each token's pool price and premium over the mark. */
  price(query: string): Promise<ElysiumPrice> {
    return this.request("GET", `/v1/elysium/prices/${this.q(query)}`);
  }
  /** One ticker or token with its real pools, or every token in one list when no query is given. */
  stats(query: string): Promise<ElysiumStats>;
  stats(opts?: { sort?: "liquidity" | "premium" | "symbol" }): Promise<ElysiumStatsList>;
  stats(arg?: string | { sort?: "liquidity" | "premium" | "symbol" }): Promise<ElysiumStats | ElysiumStatsList> {
    if (typeof arg === "string") return this.request("GET", `/v1/elysium/stats/${this.q(arg)}`);
    return this.request("GET", `/v1/elysium/stats${arg?.sort ? `?sort=${arg.sort}` : ""}`);
  }
  /** Candles for one token symbol (wNVDAx). A ticker with several issuers answers 400 pick_token. */
  history(symbol: string, opts: { interval?: "1h" | "4h" | "1d"; days?: number } = {}): Promise<ElysiumHistory> {
    const q = new URLSearchParams();
    if (opts.interval) q.set("interval", opts.interval);
    if (opts.days !== undefined) q.set("days", String(opts.days));
    return this.request("GET", `/v1/elysium/history/${this.q(symbol)}${[...q].length ? "?" + q : ""}`);
  }
  /** A real Uniswap v4 / Ramses quote. amount: USDC or HYPE to spend (buy) or tokens to sell (sell). */
  quote(o: { symbol: string; side: "buy" | "sell"; amount: string | number; with?: "USDC" | "HYPE" }): Promise<ElysiumQuote> {
    this.q(o.symbol);
    const q = new URLSearchParams({ symbol: o.symbol, side: o.side, amount: String(o.amount) });
    if (o.with) q.set("with", o.with);
    return this.request("GET", `/v1/elysium/quote?${q}`);
  }
  /** Unsigned transactions to send from your own wallet, in order. Costs 2 calls. */
  buildTrade(o: { symbol: string; side: "buy" | "sell"; amount: string | number; recipient: string; with?: "USDC" | "HYPE"; slippageBps?: number }): Promise<ElysiumTradeBuild> {
    this.q(o.symbol);
    if (!ADDRESS.test(o.recipient)) throw new TypeError("recipient must be an address: 0x + 40 hex");
    return this.request("POST", "/v1/elysium/trade/build", { ...o, amount: String(o.amount) });
  }
  portfolio(address: string): Promise<ElysiumPortfolio> {
    if (!ADDRESS.test(address)) throw new TypeError("address must be 0x + 40 hex");
    return this.request("GET", `/v1/elysium/portfolio/${address}`);
  }
  /** SEC EDGAR facts for the company behind the token (same answer as research()). */
  research(query: string, opts: { filings?: number } = {}): Promise<Research> {
    return this.request("GET", `/v1/elysium/research/${this.q(query)}${opts.filings ? `?filings=${opts.filings}` : ""}`);
  }
  /** Newest Montra launches on Elysium. */
  launches(opts: { hours?: number; limit?: number } = {}): Promise<ElysiumLaunches> {
    const q = new URLSearchParams();
    if (opts.hours !== undefined) q.set("hours", String(opts.hours));
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    return this.request("GET", `/v1/elysium/launches${[...q].length ? "?" + q : ""}`);
  }
  /** A 7-day webhook alert on one token, by its exact symbol (wNVDAx). Read or stop it with eq.alert / eq.deleteAlert. */
  createAlert(o: { symbol: string; metric: ElysiumAlertMetric; op: "above" | "below"; value: number; webhookUrl: string }): Promise<{ alert: Alert; webhookSecret: string }> {
    this.q(o.symbol);
    return this.request("POST", "/v1/elysium/alerts", o);
  }
}

/** Checks an alert webhook: header equito-signature "t=<unix>,v1=<hex>" over "<t>.<raw body>" with your webhookSecret. */
export async function verifyWebhook(rawBody: string, signatureHeader: string, secret: string, maxAgeSeconds = 300, nowMs = Date.now()): Promise<boolean> {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signatureHeader.trim());
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(nowMs / 1000 - t) > maxAgeSeconds) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= hex.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}
