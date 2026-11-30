// The stock tokens Equito reads on Elysium (Kinetiq's Hyperliquid L2, chain 99901). Only addresses on this list are
// ever priced, so the copycats that flood Elysium (20+ fake TAPE/SCORE contracts, fake "eAAPL"/"eTSLA" with bonding-curve
// liquidity, checked 2026-11-30) can never show up as a stock.
//
// Where each address comes from, checked 2026-11-30:
// - xStocks (Backed): bridged from HyperEVM through Elysium's canonical gateway (`l1Address()` on the token points at
//   the HyperEVM xStock). Enso, Elysium's official bridge provider, named xStocks as its partner on mainnet day.
//   Backing: 1:1 shares.
// - EQX Labs: bridged the same way from HyperEVM (`l1Address()` set). Backing per EQX: shares held with a custodian.
// - Tape Stocks: https://www.tapestocks.com/api/v1/vaults. Backing: a 1x long on the Hyperliquid xyz perp.
// - Stockcore: https://www.stockcore.tech/api/stocks. Backing: a 1x long on the Hyperliquid xyz perp.

export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_RPC = "https://rpc.elysium.kinetiq.xyz";
// Token pages are {ELYSIUM_EXPLORER}/token/{address} (checked in a browser 2026-11-30).
export const ELYSIUM_EXPLORER = "https://elysium.kinetiq.xyz";

// Pools quoted in these count as real trading; anything else (memecoins paired against a stock token) does not.
export const ELYSIUM_USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
export const ELYSIUM_WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
export const NATIVE_HYPE = "0x0000000000000000000000000000000000000000"; // how Uniswap v4 pools name native HYPE
export const TRUSTED_QUOTES = new Set([ELYSIUM_USDC, ELYSIUM_WHYPE, NATIVE_HYPE].map((a) => a.toLowerCase()));

export type Issuer = "xstocks" | "eqx" | "tape" | "stockcore";
export type Backing = "shares" | "perp";

export type StockToken = {
  symbol: string; // the token's own symbol, e.g. wNVDAx
  ticker: string; // the stock or index it tracks, e.g. NVDA
  name: string;
  issuer: Issuer;
  backing: Backing;
  address: string;
  decimals: number;
  // The Hyperliquid xyz perp whose price is directly comparable to one token, or null. SPY and QQQ have no perp (xyz
  // lists the SP500 and XYZ100 indexes, on a different price scale), so wSPYx and wQQQx have none.
  perp: string | null;
};

// url null: no site we could confirm belongs to the issuer (eqx.xyz answers, but its page is empty to a plain fetch).
export const ISSUERS: Record<Issuer, { name: string; url: string | null; backing: Backing }> = {
  xstocks: { name: "xStocks", url: "https://xstocks.fi", backing: "shares" },
  eqx: { name: "EQX Labs", url: null, backing: "shares" },
  tape: { name: "Tape Stocks", url: "https://www.tapestocks.com", backing: "perp" },
  stockcore: { name: "Stockcore", url: "https://www.stockcore.tech", backing: "perp" },
};

const t = (issuer: Issuer, symbol: string, ticker: string, name: string, address: string, decimals: number, perp: string | null): StockToken => ({
  symbol, ticker, name, issuer, backing: ISSUERS[issuer].backing, address, decimals, perp,
});

export const STOCK_TOKENS: StockToken[] = [
  t("xstocks", "wNVDAx", "NVDA", "NVIDIA", "0x11265018bF2d5a99fb71EFaE73aD670203C1dF44", 18, "xyz:NVDA"),
  t("xstocks", "wSPYx", "SPY", "SPDR S&P 500 ETF", "0x437c847644ff22Cbcf0eA56896aA25504Aad93b4", 18, null),
  t("xstocks", "wQQQx", "QQQ", "Invesco QQQ (Nasdaq-100) ETF", "0x9039Ebd84eE2a0e198EB265E692390762995872C", 18, null),
  t("xstocks", "wMUx", "MU", "Micron Technology", "0xD4012d8b8095345cF3a83a7C118BbCf58F617079", 18, "xyz:MU"),
  t("eqx", "EQNVDA", "NVDA", "NVIDIA", "0x5CeFf5C7316067b81B537a9aE011d6882f0A558A", 8, "xyz:NVDA"),
  t("eqx", "EQTSLA", "TSLA", "Tesla", "0x7559191F12413d122493Fe43dE6d0B4544C6579F", 8, "xyz:TSLA"),
  t("eqx", "EQMU", "MU", "Micron Technology", "0x85854E22a602FFF395240d0739D42E51f542018a", 8, "xyz:MU"),
  // On-chain names are only "EQX Tokenized SPCX" / "EQX Tokenized ANT"; pool prices match xyz:SPCX and xyz:ANT
  // (131.18 vs 130.57, 95.49 vs 96.74 on 2026-11-30), so the perps are comparable. Company names left as the tickers.
  t("eqx", "EQSPCX", "SPCX", "SPCX", "0x8264c91CedFE6CC078116083d5a3e198c16B1898", 8, "xyz:SPCX"),
  t("eqx", "EQANT", "ANT", "ANT", "0x529F5B123D6782f0A09f59587Bc87D86aDC65652", 8, "xyz:ANT"),
  t("tape", "eNVDA", "NVDA", "NVIDIA", "0x9dAe1f59AA4A4b2352D7EA26e6d19455a380Eb82", 18, "xyz:NVDA"),
  t("tape", "eXYZ100", "XYZ100", "Nasdaq-100 index", "0xafde87BBe1F2c1691F0Fd114B4A7Ac240e420BFa", 18, "xyz:XYZ100"),
  t("tape", "eSP500", "SP500", "S&P 500 index", "0x598abbc8aDE26137214F1b965DB5DB8D2fEB401C", 18, "xyz:SP500"),
  t("tape", "eSNDK", "SNDK", "Sandisk", "0xaB328658e5Bc1e637C953DC9a303e5BEBA6596dd", 18, "xyz:SNDK"),
  t("tape", "eMU", "MU", "Micron Technology", "0x85f9BA798E88633569604c2796443992f0DEa30F", 18, "xyz:MU"),
  t("tape", "eGOOGL", "GOOGL", "Alphabet", "0xA26a87AACf70BbFbd3187b9Dc65bC2d9C83B3e60", 18, "xyz:GOOGL"),
  t("tape", "eTSLA", "TSLA", "Tesla", "0xFd5bCEc46884720457A6881528d0995FDb81D428", 18, "xyz:TSLA"),
  t("tape", "eAAPL", "AAPL", "Apple", "0x24693DE8065C100BCb2f9c761fbbF78DF4422AB9", 18, "xyz:AAPL"),
  t("tape", "eMETA", "META", "Meta Platforms", "0x0C7d65a68c01b4dD1784Cc1bCd85fEE2c4116Bd3", 18, "xyz:META"),
  t("tape", "eMSTR", "MSTR", "Strategy", "0x4c8ac67E61d97B9e8f6E357D4c0466982e2Cb45a", 18, "xyz:MSTR"),
  t("tape", "eCRCL", "CRCL", "Circle", "0x00Aa1D28235427045f6B9c64edc4cA889a57db21", 18, "xyz:CRCL"),
  t("stockcore", "scNVDA", "NVDA", "NVIDIA", "0xd1591AB9005F5aa9E035E4b429D9B0553F41e915", 18, "xyz:NVDA"),
  t("stockcore", "scTSLA", "TSLA", "Tesla", "0x74efd3347353ABfBB0daa414fD470d090DAfb69f", 18, "xyz:TSLA"),
  t("stockcore", "scAAPL", "AAPL", "Apple", "0xC26b2264Cde2faC422a42854Ae5EfD8C73ebe18e", 18, "xyz:AAPL"),
  t("stockcore", "scSP500", "SP500", "S&P 500 index", "0x0A6f8fDFD6ABEFcfaB5106579A405544fC77aa18", 18, "xyz:SP500"),
  t("stockcore", "scXYZ100", "XYZ100", "Nasdaq-100 index", "0x2f111775EFF2ca11db01A9aAefD2FcaBd20C7532", 18, "xyz:XYZ100"),
  t("stockcore", "scGOLD", "GOLD", "Gold", "0xe402EC8E0f8E80bFd3555BA5E26B2C6dAcB2bA26", 18, "xyz:GOLD"),
];

const BY_ADDRESS = new Map(STOCK_TOKENS.map((s) => [s.address.toLowerCase(), s]));

export const tokenByAddress = (address: string): StockToken | null => BY_ADDRESS.get(address.toLowerCase()) ?? null;

// "NVDA" -> every issuer's NVDA token; "wNVDAx" -> that one token. Case does not matter.
export function tokensFor(query: string): StockToken[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const one = STOCK_TOKENS.filter((s) => s.symbol.toLowerCase() === q || s.address.toLowerCase() === q);
  return one.length ? one : STOCK_TOKENS.filter((s) => s.ticker.toLowerCase() === q);
}

export const tickers = (): string[] => [...new Set(STOCK_TOKENS.map((s) => s.ticker))].sort();
