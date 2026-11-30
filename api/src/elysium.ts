// One view of a stock on Elysium across every issuer: each listed token's pool price, liquidity and volume, and its
// premium over the Hyperliquid xyz perp (the reference all four issuers trade around). One source failing does not hide
// the others: an unread source is named in `unavailable` and its fields come back null.
import { ISSUERS, STOCK_TOKENS, tokensFor, type Backing, type Issuer, type StockToken } from "./elysium-tokens.ts";
import type { Hyperliquid, Perp } from "./hyperliquid.ts";
import type { ElysiumPools, Pool } from "./elysium-pools.ts";

export type TokenView = {
  symbol: string;
  ticker: string;
  name: string;
  issuer: Issuer;
  issuerName: string;
  backing: Backing;
  address: string;
  decimals: number;
  priceUsd: number | null; // deepest trusted pool; null when no such pool or pools unread
  premiumPct: number | null; // pool price vs perp mark
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  pools: Pool[] | null;
  perp: string | null;
};

export type StockView = {
  ticker: string;
  perp: Perp | null;
  tokens: TokenView[];
  unavailable: string[]; // e.g. ["hyperliquid", "pools:wNVDAx"]
  readAt: string;
};

export type Readers = { hl: Hyperliquid; pools: ElysiumPools; now?: () => number };

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

async function view(tokens: StockToken[], r: Readers): Promise<StockView[]> {
  const unavailable: string[] = [];
  const [perps, ...pools] = await Promise.allSettled([r.hl.perps(), ...tokens.map((t) => r.pools.of(t.address))]);
  if (perps.status === "rejected") unavailable.push("hyperliquid");
  const perpMap = perps.status === "fulfilled" ? perps.value : new Map<string, Perp>();
  const readAt = new Date((r.now ?? Date.now)()).toISOString();

  const byTicker = new Map<string, StockView>();
  tokens.forEach((t, i) => {
    const p = pools[i];
    if (p.status === "rejected") unavailable.push(`pools:${t.symbol}`);
    const tp = p.status === "fulfilled" ? p.value : null;
    const perp = t.perp ? perpMap.get(t.perp) ?? null : null;
    const price = tp?.priceUsd ?? null;
    let v = byTicker.get(t.ticker);
    if (!v) {
      // Every view shares one `unavailable` list: on the full board it names every source that failed this read.
      v = { ticker: t.ticker, perp: null, tokens: [], unavailable, readAt };
      byTicker.set(t.ticker, v);
    }
    if (perp) v.perp = perp;
    v.tokens.push({
      symbol: t.symbol,
      ticker: t.ticker,
      name: t.name,
      issuer: t.issuer,
      issuerName: ISSUERS[t.issuer].name,
      backing: t.backing,
      address: t.address,
      decimals: t.decimals,
      priceUsd: price,
      premiumPct: price !== null && perp ? round((price / perp.mark - 1) * 100, 3) : null,
      liquidityUsd: tp ? round(tp.liquidityUsd, 2) : null,
      volume24hUsd: tp ? round(tp.volume24hUsd, 2) : null,
      pools: tp?.pools ?? null,
      perp: t.perp,
    });
  });
  // Deepest token first, so the first row is where a trade would actually fill.
  for (const v of byTicker.values()) v.tokens.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
  return [...byTicker.values()];
}

// "NVDA" -> every issuer's NVDA token; "wNVDAx" or its address -> that token. null when nothing on the list matches.
export async function stockView(query: string, r: Readers): Promise<StockView | null> {
  const tokens = tokensFor(query);
  if (tokens.length === 0) return null;
  return (await view(tokens, r))[0];
}

// Every listed token, grouped by ticker (26 pool reads + 1 Hyperliquid read, all cached).
export const allStocks = (r: Readers): Promise<StockView[]> => view(STOCK_TOKENS, r);
