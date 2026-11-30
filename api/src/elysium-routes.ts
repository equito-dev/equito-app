// /v1/elysium/...: the Elysium API, beside the Robinhood Chain one until that is switched off (owner's decision
// 2026-11-30: separate paths, switch only when every endpoint has an Elysium version). Same metering as the rest.
// A query is a ticker (NVDA: every issuer's token), a token symbol (wNVDAx) or a token address.
import { erc20Abi, formatUnits, multicall3Abi } from "viem";
import { Chain, MULTICALL3, nodeList } from "./chain.ts";
import { allStocks, stockView, type Readers, type StockView, type TokenView } from "./elysium.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_RPC, ELYSIUM_USDC, ISSUERS, STOCK_TOKENS, tokensFor, type StockToken } from "./elysium-tokens.ts";
import { ApiError, json } from "./http.ts";

const QUERY = /^([A-Za-z][A-Za-z0-9.\-]{0,11}|0x[0-9a-fA-F]{40})$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SORTS = ["liquidity", "premium", "symbol"] as const;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export const elysiumChain = (urls: string | undefined, f: typeof fetch) => new Chain(nodeList(ELYSIUM_RPC, urls), f, 1500, "Elysium");

function tokensOf(raw: string): StockToken[] {
  const q = decodeURIComponent(raw).trim();
  if (!QUERY.test(q)) throw new ApiError(400, "invalid_symbol", "Send a ticker (NVDA), a token symbol (wNVDAx) or a token address.");
  const tokens = tokensFor(q);
  if (tokens.length === 0) throw new ApiError(404, "unknown_symbol", `${q} is not a stock token Equito lists on Elysium. GET /v1/elysium/assets lists them all.`);
  return tokens;
}

const entry = (t: StockToken) => ({
  symbol: t.symbol, ticker: t.ticker, name: t.name, issuer: t.issuer, issuerName: ISSUERS[t.issuer].name, issuerUrl: ISSUERS[t.issuer].url,
  backing: t.backing, address: t.address, decimals: t.decimals, perp: t.perp,
});

export const listElysiumAssets = async (): Promise<Response> =>
  json(200, { chainId: ELYSIUM_CHAIN_ID, count: STOCK_TOKENS.length, issuers: ISSUERS, assets: STOCK_TOKENS.map(entry) });

export async function getElysiumAsset(raw: string): Promise<Response> {
  const tokens = tokensOf(raw);
  return json(200, { chainId: ELYSIUM_CHAIN_ID, ticker: tokens[0].ticker, assets: tokens.map(entry) });
}

async function view(raw: string, r: Readers): Promise<StockView> {
  const tokens = tokensOf(raw);
  return (await stockView(tokens.length === 1 ? tokens[0].symbol : tokens[0].ticker, r))!;
}

// Pools in full, deepest first, per token.
export async function getElysiumStats(raw: string, r: Readers): Promise<Response> {
  return json(200, { chainId: ELYSIUM_CHAIN_ID, ...(await view(raw, r)) });
}

// The reference price (Hyperliquid xyz perp) and each token's pool price, without the pool list.
export async function getElysiumPrice(raw: string, r: Readers): Promise<Response> {
  const v = await view(raw, r);
  const p = v.perp;
  return json(200, {
    chainId: ELYSIUM_CHAIN_ID,
    ticker: v.ticker,
    perp: p && {
      market: p.market, mark: p.mark, oracle: p.oracle, prevDay: p.prevDay,
      change24hPct: p.prevDay ? round((p.mark / p.prevDay - 1) * 100, 3) : null,
      fundingHourly: p.fundingHourly, openInterestUsd: p.openInterestUsd === null ? null : round(p.openInterestUsd, 0), volume24hUsd: p.volume24hUsd === null ? null : round(p.volume24hUsd, 0),
    },
    tokens: v.tokens.map((t) => ({ symbol: t.symbol, issuer: t.issuer, priceUsd: t.priceUsd, premiumPct: t.premiumPct, liquidityUsd: t.liquidityUsd })),
    unavailable: v.unavailable,
    readAt: v.readAt,
  });
}

// Every listed token in one list. sort=liquidity (default, deepest first) | premium (furthest from the perp first) | symbol.
export async function listElysiumStats(url: URL, r: Readers): Promise<Response> {
  const sort = (url.searchParams.get("sort") ?? "liquidity") as (typeof SORTS)[number];
  if (!SORTS.includes(sort)) throw new ApiError(400, "invalid_sort", `sort must be one of ${SORTS.join(", ")}.`);
  const all = await allStocks(r);
  const rows = all.flatMap((v) => v.tokens.map(({ pools, ...t }) => ({ ...t, pools: pools?.length ?? null, perpMark: v.perp?.mark ?? null })));
  const by: Record<(typeof SORTS)[number], (a: (typeof rows)[number], b: (typeof rows)[number]) => number> = {
    liquidity: (a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1),
    premium: (a, b) => Math.abs(b.premiumPct ?? -1) - Math.abs(a.premiumPct ?? -1),
    symbol: (a, b) => a.ticker.localeCompare(b.ticker) || a.symbol.localeCompare(b.symbol),
  };
  rows.sort(by[sort]);
  return json(200, {
    chainId: ELYSIUM_CHAIN_ID,
    sort,
    count: rows.length,
    liquidityUsd: round(rows.reduce((s, t) => s + (t.liquidityUsd ?? 0), 0), 2),
    volume24hUsd: round(rows.reduce((s, t) => s + (t.volume24hUsd ?? 0), 0), 2),
    rows,
    unavailable: all[0]?.unavailable ?? [],
    readAt: all[0]?.readAt ?? new Date().toISOString(),
  });
}

// Every listed stock token a wallet holds on Elysium, plus its USDC and HYPE. A token is valued at its deepest pool
// price, else at the perp mark (perp-backed tokens track it 1x; priceSource says which). A balance that could not be
// read fails the whole answer: a missing read must never show as "holds nothing". All 28 balances are one multicall.
export async function getElysiumPortfolio(raw: string, chain: Chain, r: Readers): Promise<Response> {
  const address = decodeURIComponent(raw).trim();
  if (!ADDRESS.test(address)) throw new ApiError(400, "invalid_address", "Send a wallet address: 0x + 40 hex characters.");
  const reads = [ELYSIUM_USDC, ...STOCK_TOKENS.map((t) => t.address)].map((to) => ({ to, abi: erc20Abi, functionName: "balanceOf", args: [address] }));
  const answers = await chain.multicall([...reads, { to: MULTICALL3, abi: multicall3Abi, functionName: "getEthBalance", args: [address] }]);
  if (answers.some((b) => typeof b !== "bigint")) throw new ApiError(502, "chain_unavailable", "Some Elysium balances could not be read just now. Try again shortly.");
  const raws = answers as bigint[];
  const hype = raws[raws.length - 1];
  const held = STOCK_TOKENS.map((t, i) => ({ t, raw: raws[i + 1] })).filter((h) => h.raw > 0n);
  const views = held.length ? await Promise.all([...new Set(held.map((h) => h.t.ticker))].map((tk) => stockView(tk, r))) : [];
  const tokenView = (t: StockToken): { tv: TokenView | null; mark: number | null } => {
    const v = views.find((x) => x?.ticker === t.ticker) ?? null;
    return { tv: v?.tokens.find((x) => x.symbol === t.symbol) ?? null, mark: v?.perp?.mark ?? null };
  };
  const holdings = held.map(({ t, raw }) => {
    const balance = Number(formatUnits(raw, t.decimals));
    const { tv, mark } = tokenView(t);
    const price = tv?.priceUsd ?? (t.perp ? mark : null);
    return {
      symbol: t.symbol, ticker: t.ticker, issuer: t.issuer, address: t.address, balance,
      price, priceSource: tv?.priceUsd != null ? "pool" : price !== null ? "perp" : null,
      valueUsd: price === null ? null : round(balance * price, 2),
    };
  });
  holdings.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  const usdc = Number(formatUnits(raws[0], 6));
  return json(200, {
    chainId: ELYSIUM_CHAIN_ID,
    address: address.toLowerCase(),
    holdings,
    usdc: round(usdc, 6),
    hype: Number(formatUnits(hype, 18)),
    totalUsd: round(holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0) + usdc, 2), // HYPE not valued
    tokensChecked: STOCK_TOKENS.length,
  });
}

// The ticker an Elysium query stands for (research is about the company, not the token).
export const elysiumTicker = (raw: string): string => tokensOf(raw)[0].ticker;
