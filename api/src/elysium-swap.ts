// Quotes and unsigned swaps for Elysium stock tokens. Candidates are the token's trusted pools (elysium-pools.ts):
// Uniswap v4 pools quoted with V4Quoter and swapped through UniversalRouter v2.1.2 (V4_SWAP), Ramses CL pools quoted with
// their QuoterV2 and swapped through their SwapRouter. Contract addresses from Uniswap's deployments (99901.json) and the
// verified Ramses source, checked on chain 2026-11-30 (research/elysium-equito.md section 8).
//
// Every quote, plus a tiny reference quote per pool for price impact, is ONE multicall: no outside price is trusted.
// Pay with USDC (default) or native HYPE; HYPE goes only through v4 pools quoted in native HYPE (Ramses pools hold
// WHYPE, which would need a wrap first). We never sign or send.
import { decodeEventLog, encodeAbiParameters, encodeFunctionData, formatUnits, keccak256, parseAbi, parseUnits } from "viem";
import type { Call, Chain } from "./chain.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC, NATIVE_HYPE, tokensFor, type StockToken } from "./elysium-tokens.ts";
import type { ElysiumPools, Pool } from "./elysium-pools.ts";
import { ApiError, json } from "./http.ts";
import type { D1Like } from "./store.ts";

export const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1";
export const V4_QUOTER = "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5";
export const UNIVERSAL_ROUTER = "0xA13f7611115752DEB2B13813BDDE16A5073e4b45";
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
export const RAMSES_QUOTER = "0xadae75447d112cfc401c952744de3e6d32456465";
export const RAMSES_ROUTER = "0x0b4478e810d48b5882d4019d435a2f864bab4f39";
const INITIALIZE = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438";

const POOL_KEY = "(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)";
const V4_QUOTER_ABI = parseAbi([
  `function quoteExactInputSingle((${POOL_KEY} poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)`,
]);
const INIT_ABI = parseAbi(["event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)"]);
const RAMSES_POOL_ABI = parseAbi(["function token0() view returns (address)", "function token1() view returns (address)", "function tickSpacing() view returns (int24)"]);
const RAMSES_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, int24 tickSpacing, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const RAMSES_ROUTER_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, int24 tickSpacing, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
]);
const ERC20_APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const PERMIT2_ABI = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const ROUTER_ABI = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export type PoolKey = { currency0: string; currency1: string; fee: number; tickSpacing: number; hooks: string };
type Route =
  | { kind: "v4"; pool: Pool; key: PoolKey }
  | { kind: "ramses"; pool: Pool; tickSpacing: number };

// Where the PoolKey behind a v4 pool id comes from: the chain's Initialize event (the collector, which can read logs) or
// D1 (the Worker: the public node rate-limits Cloudflare and free Alchemy reads logs only 10 blocks at a time).
export type KeyLookup = (poolId: string) => Promise<PoolKey | null>;

// A v4 pool id is the hash of its PoolKey.
export function poolIdOf(key: PoolKey): string {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [key.currency0 as `0x${string}`, key.currency1 as `0x${string}`, key.fee, key.tickSpacing, key.hooks as `0x${string}`]));
}

// PoolKeys never change once a pool exists, so they are kept for the life of the isolate.
const keyCache = new Map<string, PoolKey>();

// Keys the collector stored (POST /internal/elysium/pool-keys), checked against the id again on the way out.
export function storedKeys(db: D1Like | undefined): KeyLookup {
  return async (poolId) => {
    const hit = keyCache.get(poolId.toLowerCase());
    if (hit || !db) return hit ?? null;
    const row = await db.prepare("SELECT * FROM elysium_pool_keys WHERE pool_id = ?").bind(poolId.toLowerCase())
      .first<{ currency0: string; currency1: string; fee: number; tick_spacing: number; hooks: string }>();
    if (!row) return null;
    const key: PoolKey = { currency0: row.currency0, currency1: row.currency1, fee: row.fee, tickSpacing: row.tick_spacing, hooks: row.hooks };
    if (!same(poolIdOf(key), poolId)) return null;
    keyCache.set(poolId.toLowerCase(), key);
    return key;
  };
}

// The PoolKey behind a v4 poolId, from the PoolManager's Initialize event, checked by hashing it back to the id.
export async function poolKeyOf(chain: Chain, poolId: string): Promise<PoolKey | null> {
  const hit = keyCache.get(poolId.toLowerCase());
  if (hit) return hit;
  const [logs] = (await chain.rpc([{ method: "eth_getLogs", params: [{ address: POOL_MANAGER, fromBlock: "0x0", toBlock: "latest", topics: [INITIALIZE, poolId] }] }])) as unknown[];
  const log = Array.isArray(logs) ? (logs[0] as { data: `0x${string}`; topics: [`0x${string}`, ...`0x${string}`[]] } | undefined) : undefined;
  if (!log) return null;
  const { args } = decodeEventLog({ abi: INIT_ABI, data: log.data, topics: log.topics });
  const key: PoolKey = { currency0: args.currency0, currency1: args.currency1, fee: args.fee, tickSpacing: args.tickSpacing, hooks: args.hooks };
  if (!same(poolIdOf(key), poolId)) return null;
  keyCache.set(poolId.toLowerCase(), key);
  return key;
}

type Pay = "USDC" | "HYPE";
type Side = "buy" | "sell";

function parseTrade(input: Record<string, unknown>) {
  const side = String(input.side ?? "").toLowerCase();
  if (side !== "buy" && side !== "sell") throw new ApiError(400, "invalid_side", "side must be buy (spend USDC or HYPE) or sell (spend tokens).");
  const pay = String(input.with ?? "USDC").toUpperCase();
  if (pay !== "USDC" && pay !== "HYPE") throw new ApiError(400, "invalid_with", "with must be USDC (default) or HYPE.");
  const amount = String(input.amount ?? "").trim();
  if (!/^\d{1,15}(\.\d{1,18})?$/.test(amount) || Number(amount) <= 0) {
    throw new ApiError(400, "invalid_amount", `amount must be a positive number: ${pay} to spend when buying, tokens to sell when selling.`);
  }
  const q = String(input.symbol ?? "").trim();
  const tokens = q ? tokensFor(q) : [];
  if (tokens.length === 0) throw new ApiError(404, "unknown_symbol", `${q || "(none)"} is not a stock token Equito lists on Elysium. GET /v1/elysium/assets lists them all.`);
  if (tokens.length > 1) throw new ApiError(400, "pick_token", `${tokens[0].ticker} has several Elysium tokens: ${tokens.map((t) => t.symbol).join(", ")}. Trade one of them.`);
  return { token: tokens[0], side: side as Side, pay: pay as Pay, amount };
}

// The pools that can fill this trade, with what each needs to be swapped.
async function routes(chain: Chain, keyOf: KeyLookup, token: StockToken, pay: Pay, pools: Pool[]): Promise<Route[]> {
  const v4 = pools.filter((p) => p.dex.startsWith("uniswap v4") && p.quote === pay);
  const ramses = pay === "USDC" ? pools.filter((p) => p.dex.startsWith("ramses") && p.quote === "USDC") : [];
  const payToken = pay === "USDC" ? ELYSIUM_USDC : NATIVE_HYPE;
  const keys = await Promise.all(v4.map((p) => keyOf(p.pair)));
  const out: Route[] = [];
  v4.forEach((pool, i) => {
    const key = keys[i];
    if (!key) return;
    const pair = [key.currency0, key.currency1];
    if (!pair.some((c) => same(c, token.address)) || !pair.some((c) => same(c, payToken))) return;
    out.push({ kind: "v4", pool, key });
  });
  if (ramses.length) {
    const facts = await chain.multicall(ramses.flatMap((p) => ["token0", "token1", "tickSpacing"].map((fn) => ({ to: p.pair, abi: RAMSES_POOL_ABI, functionName: fn }))));
    ramses.forEach((pool, i) => {
      const [t0, t1, spacing] = facts.slice(i * 3, i * 3 + 3);
      if (typeof t0 !== "string" || typeof t1 !== "string" || typeof spacing !== "number") return;
      if (![t0, t1].some((c) => same(c, token.address)) || ![t0, t1].some((c) => same(c, ELYSIUM_USDC))) return;
      out.push({ kind: "ramses", pool, tickSpacing: spacing });
    });
  }
  return out;
}

function quoteCall(r: Route, tokenIn: string, tokenOut: string, amountIn: bigint): Call {
  if (r.kind === "v4") {
    const zeroForOne = same(r.key.currency0, tokenIn);
    return { to: V4_QUOTER, abi: V4_QUOTER_ABI, functionName: "quoteExactInputSingle", args: [{ poolKey: r.key, zeroForOne, exactAmount: amountIn, hookData: "0x" }] };
  }
  return { to: RAMSES_QUOTER, abi: RAMSES_QUOTER_ABI, functionName: "quoteExactInputSingle", args: [{ tokenIn, tokenOut, amountIn, tickSpacing: r.tickSpacing, sqrtPriceLimitX96: 0n }] };
}

const outOf = (a: unknown): bigint | null => (Array.isArray(a) && typeof a[0] === "bigint" && a[0] > 0n ? a[0] : null);

export async function quoteElysium(chain: Chain, poolsReader: ElysiumPools, keyOf: KeyLookup, input: Record<string, unknown>) {
  const t = parseTrade(input);
  const { pools } = await poolsReader.of(t.token.address);
  const candidates = await routes(chain, keyOf, t.token, t.pay, pools);
  if (candidates.length === 0) throw new ApiError(404, "no_pool", `${t.token.symbol} has no Uniswap v4 or Ramses pool with ${t.pay} that Equito can route through.`);
  const buying = t.side === "buy";
  const payToken = t.pay === "USDC" ? ELYSIUM_USDC : NATIVE_HYPE;
  const payDec = t.pay === "USDC" ? 6 : 18;
  const [tokenIn, tokenOut] = buying ? [payToken, t.token.address] : [t.token.address, payToken];
  const [inDec, outDec] = buying ? [payDec, t.token.decimals] : [t.token.decimals, payDec];
  let amountIn: bigint;
  try {
    amountIn = parseUnits(t.amount, inDec);
  } catch {
    throw new ApiError(400, "invalid_amount", "amount has more decimals than the token allows.");
  }
  // A thousandth of the trade (at least one base unit) shows each pool's price before this trade moves it.
  const tiny = amountIn / 1000n > 0n ? amountIn / 1000n : 1n;
  const answers = await chain.multicall(candidates.flatMap((r) => [quoteCall(r, tokenIn, tokenOut, amountIn), quoteCall(r, tokenIn, tokenOut, tiny)]));
  let b: { r: Route; out: bigint; tinyOut: bigint | null } | null = null;
  for (const [i, r] of candidates.entries()) {
    const out = outOf(answers[i * 2]);
    if (out !== null && (!b || out > b.out)) b = { r, out, tinyOut: outOf(answers[i * 2 + 1]) };
  }
  if (!b) throw new ApiError(422, "no_route", "No pool can fill this trade right now (too large, or no liquidity).");
  const inWhole = Number(formatUnits(amountIn, inDec));
  const outWhole = Number(formatUnits(b.out, outDec));
  const price = buying ? inWhole / outWhole : outWhole / inWhole; // pay currency per token
  const spot = b.tinyOut ? (buying ? Number(formatUnits(tiny, inDec)) / Number(formatUnits(b.tinyOut, outDec)) : Number(formatUnits(b.tinyOut, outDec)) / Number(formatUnits(tiny, inDec))) : null;
  return {
    t, route: b.r, amountIn, amountOut: b.out, tokenIn, tokenOut, inDec, outDec,
    body: {
      chainId: ELYSIUM_CHAIN_ID,
      symbol: t.token.symbol,
      ticker: t.token.ticker,
      side: t.side,
      with: t.pay,
      amountIn: formatUnits(amountIn, inDec),
      amountOut: formatUnits(b.out, outDec),
      tokenIn: buying ? t.pay : t.token.symbol,
      tokenOut: buying ? t.token.symbol : t.pay,
      price: round(price, 6),
      // Against this pool's own price for a tiny trade: the cost of size. Positive is worse for you.
      priceImpactPct: spot ? round(Math.abs(buying ? price / spot - 1 : 1 - price / spot) * 100, 4) : null,
      pool: b.r.pool.pair,
      dex: b.r.pool.dex,
      hooks: b.r.kind === "v4" && !same(b.r.key.hooks, NATIVE_HYPE) ? b.r.key.hooks : null, // a v4 hook runs on every swap in its pool
      poolsCompared: candidates.length,
    },
  };
}

export async function getElysiumQuote(chain: Chain, pools: ElysiumPools, keyOf: KeyLookup, url: URL): Promise<Response> {
  const p = url.searchParams;
  return json(200, (await quoteElysium(chain, pools, keyOf, { symbol: p.get("symbol"), side: p.get("side"), amount: p.get("amount"), with: p.get("with") ?? undefined })).body);
}

export type UnsignedTx = { to: string; data: string; value: string; description: string };

// v4: SWAP_EXACT_IN_SINGLE (checks amountOutMinimum), SETTLE_ALL the input from the sender (native HYPE from msg.value,
// a token through Permit2), TAKE the whole output to `recipient`. The swap params carry minHopPriceX36 (a per-hop price
// floor, 0 = none) before hookData, as this router reads them (real USDC swap 0x92b659af…, 2026-11-30). Without that
// word the router reads the hookData offset as the floor: harmless for HYPE pairs, but it reverts every USDC swap,
// whose 6-decimal side makes the raw price ratio fall under it (found in simulation the same day).
export function v4SwapInput(key: PoolKey, zeroForOne: boolean, amountIn: bigint, amountOutMinimum: bigint, recipient: string): `0x${string}` {
  const swap = encodeAbiParameters(
    [{ type: "tuple", components: [{ name: "poolKey", type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "minHopPriceX36", type: "uint256" }, { name: "hookData", type: "bytes" }] }],
    [{ poolKey: { currency0: key.currency0 as `0x${string}`, currency1: key.currency1 as `0x${string}`, fee: key.fee, tickSpacing: key.tickSpacing, hooks: key.hooks as `0x${string}` }, zeroForOne, amountIn, amountOutMinimum, minHopPriceX36: 0n, hookData: "0x" }],
  );
  const [currencyIn, currencyOut] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currencyIn as `0x${string}`, amountIn]);
  const take = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [currencyOut as `0x${string}`, recipient as `0x${string}`, 0n]); // 0 = the whole amount owed
  return encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], ["0x060c0e", [swap, settle, take]]);
}

export async function postElysiumTradeBuild(chain: Chain, pools: ElysiumPools, keyOf: KeyLookup, req: Request, now: () => number): Promise<Response> {
  const text = await req.text();
  if (text.length > 4096) throw new ApiError(413, "body_too_large", "Send a small JSON body.");
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", 'Send JSON: { "symbol", "side", "amount", "recipient", "with"?, "slippageBps"? }.');
  }
  const recipient = String(input.recipient ?? "");
  if (!ADDRESS.test(recipient)) throw new ApiError(400, "invalid_recipient", "recipient must be the wallet address (0x + 40 hex) that receives the output.");
  const slippageBps = input.slippageBps === undefined ? 50 : Number(input.slippageBps);
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 500) throw new ApiError(400, "invalid_slippage", "slippageBps must be a whole number from 1 to 500 (0.01% to 5%).");

  const q = await quoteElysium(chain, pools, keyOf, input);
  const amountOutMinimum = (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const deadline = Math.floor(now() / 1000) + 600;
  const inLabel = `${q.body.amountIn} ${q.body.tokenIn}`;
  const outLabel = `${formatUnits(amountOutMinimum, q.outDec)} ${q.body.tokenOut}`;
  const native = same(q.tokenIn, NATIVE_HYPE);
  const transactions: UnsignedTx[] = [];
  if (q.route.kind === "v4") {
    const zeroForOne = same(q.route.key.currency0, q.tokenIn);
    const input = v4SwapInput(q.route.key, zeroForOne, q.amountIn, amountOutMinimum, recipient);
    if (!native) {
      // UniversalRouter pulls the input through Permit2: allow Permit2 on the token, then the router on Permit2 until the deadline.
      transactions.push({ to: q.tokenIn, data: encodeFunctionData({ abi: ERC20_APPROVE, functionName: "approve", args: [PERMIT2, q.amountIn] }), value: "0", description: `Allow Permit2 to move ${inLabel}` });
      transactions.push({ to: PERMIT2, data: encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [q.tokenIn as `0x${string}`, UNIVERSAL_ROUTER, q.amountIn, deadline] }), value: "0", description: `Allow the Uniswap router to use that through Permit2 until the deadline` });
    }
    transactions.push({
      to: UNIVERSAL_ROUTER, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "execute", args: ["0x10", [input], BigInt(deadline)] }),
      value: native ? q.amountIn.toString() : "0", description: `Swap ${inLabel} for at least ${outLabel} on Uniswap v4`,
    });
  } else {
    transactions.push({ to: q.tokenIn, data: encodeFunctionData({ abi: ERC20_APPROVE, functionName: "approve", args: [RAMSES_ROUTER, q.amountIn] }), value: "0", description: `Allow the Ramses router to spend ${inLabel}` });
    transactions.push({
      to: RAMSES_ROUTER,
      data: encodeFunctionData({ abi: RAMSES_ROUTER_ABI, functionName: "exactInputSingle", args: [{ tokenIn: q.tokenIn as `0x${string}`, tokenOut: q.tokenOut as `0x${string}`, tickSpacing: q.route.tickSpacing, recipient: recipient as `0x${string}`, deadline: BigInt(deadline), amountIn: q.amountIn, amountOutMinimum, sqrtPriceLimitX96: 0n }] }),
      value: "0", description: `Swap ${inLabel} for at least ${outLabel} on Ramses`,
    });
  }
  return json(200, {
    quote: q.body, recipient, slippageBps, amountOutMinimum: formatUnits(amountOutMinimum, q.outDec), deadline, chainId: ELYSIUM_CHAIN_ID,
    // Send in order from the wallet that holds tokenIn. Equito never holds keys, signs or sends anything.
    transactions,
  });
}
