// DEX pools for Elysium stock tokens, from DexScreener (free, no key, 300 req/min on these endpoints).
// `token-pairs/v1/elysium/{address}` lists every pool a token is in; `tokens/v1` returns only one pool per token, so it
// is not used. Cached 30 s per Worker isolate per token.
//
// DexScreener answers Cloudflare Workers with 429 (shared egress addresses, seen 2026-11-12 and again 2026-11-30), so
// the Worker never calls it: the GitHub collector fetches each token's raw answer and posts it to
// /internal/elysium/pairs, which stores it in D1 (`storedPairs`). The collector and local scripts read DexScreener
// directly (`dexscreenerPairs`). Either way the same filter below runs on the same raw answer.
//
// Most pools DexScreener lists for a stock token are not real trading (checked 2026-11-30: wNVDAx sits in 23 pools,
// 13 of them memecoins quoted in wNVDAx). A pool counts only when:
// - the stock token is the base token (memecoins quoted in it are the other way round),
// - DexScreener knows the DEX by name (uniswap, ramses); unnamed hook contracts show up as a raw 0x address,
// - the quote is USDC, native HYPE or WHYPE (not NEST, DEATH or other launchpad coins).
// The price comes from the deepest such pool; liquidity and volume are summed over all of them.
// Later this can read Uniswap v4 StateView on chain instead; the filter stays the same.
import { ApiError } from "./http.ts";
import { TRUSTED_QUOTES } from "./elysium-tokens.ts";
import type { D1Like } from "./store.ts";

export const DEXSCREENER = "https://api.dexscreener.com";
const POOLS_TTL_MS = 30_000;
// Stored answers older than this are not served as current prices. GitHub starts scheduled runs late (about hourly).
export const PAIRS_MAX_AGE_MS = 3 * 3600_000;
const KNOWN_DEX = /^[a-z][a-z0-9-]*$/; // a name, not 0x5c54…

export type Pool = {
  pair: string;
  dex: string; // "uniswap v4", "ramses v3"
  quote: string; // quote token symbol
  priceUsd: number;
  liquidityUsd: number;
  volume24hUsd: number;
  url: string | null;
};

export type TokenPools = {
  priceUsd: number | null; // from the deepest trusted pool
  liquidityUsd: number; // all trusted pools
  volume24hUsd: number;
  pools: Pool[]; // trusted only, deepest first
};

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function trustedPools(token: string, body: unknown): TokenPools {
  const me = token.toLowerCase();
  const pools: Pool[] = [];
  for (const raw of Array.isArray(body) ? body : []) {
    const p = obj(raw);
    const base = obj(p.baseToken);
    const quote = obj(p.quoteToken);
    const dexId = str(p.dexId);
    if (str(base.address).toLowerCase() !== me) continue;
    if (!KNOWN_DEX.test(dexId)) continue;
    if (!TRUSTED_QUOTES.has(str(quote.address).toLowerCase())) continue;
    const price = num(p.priceUsd);
    const liq = num(obj(p.liquidity).usd);
    if (price === null || price <= 0 || liq === null || liq <= 0) continue;
    const labels = Array.isArray(p.labels) ? p.labels.filter((l): l is string => typeof l === "string") : [];
    pools.push({
      pair: str(p.pairAddress),
      dex: [dexId, ...labels].join(" "),
      quote: str(quote.symbol),
      priceUsd: price,
      liquidityUsd: liq,
      volume24hUsd: num(obj(p.volume).h24) ?? 0,
      url: str(p.url) || null,
    });
  }
  pools.sort((a, b) => b.liquidityUsd - a.liquidityUsd);
  const sum = (k: "liquidityUsd" | "volume24hUsd") => pools.reduce((s, p) => s + p[k], 0);
  return { priceUsd: pools[0]?.priceUsd ?? null, liquidityUsd: sum("liquidityUsd"), volume24hUsd: sum("volume24hUsd"), pools };
}

// Where a token's raw DexScreener answer comes from. Throws when it cannot be had.
export type PairsSource = (token: string) => Promise<unknown>;

const unavailable = () => new ApiError(502, "upstream_unavailable", "Elysium pool prices could not be read just now. Try again shortly.");

export function dexscreenerPairs(f: typeof fetch): PairsSource {
  return async (token) => {
    try {
      const res = await f(`${DEXSCREENER}/token-pairs/v1/elysium/${token}`, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(String(res.status));
      return await res.json();
    } catch {
      throw unavailable();
    }
  };
}

// The answer the collector stored last, while it is younger than PAIRS_MAX_AGE_MS.
export function storedPairs(db: D1Like | undefined, now: () => number): PairsSource {
  return async (token) => {
    if (!db) throw unavailable();
    const row = await db.prepare("SELECT body, fetched_at FROM elysium_pairs WHERE token = ?").bind(token.toLowerCase()).first<{ body: string; fetched_at: number }>();
    if (!row || now() - row.fetched_at > PAIRS_MAX_AGE_MS) throw unavailable();
    return JSON.parse(row.body);
  };
}

export class ElysiumPools {
  private cache = new Map<string, { at: number; value: TokenPools }>();
  private source: PairsSource;
  private now: () => number;
  // An options object, not a bare function: `new ElysiumPools(fetch)` would otherwise typecheck (fetch takes a string
  // too) and quietly fetch the token address as a URL.
  constructor(opts: { source: PairsSource; now?: () => number }) {
    this.source = opts.source;
    this.now = opts.now ?? Date.now;
  }

  async of(token: string): Promise<TokenPools> {
    const key = token.toLowerCase();
    const c = this.cache.get(key);
    if (c && this.now() - c.at < POOLS_TTL_MS) return c.value;
    const value = trustedPools(token, await this.source(token));
    this.cache.set(key, { at: this.now(), value });
    return value;
  }
}
