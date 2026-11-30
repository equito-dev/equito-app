// Hyperliquid's xyz stock perps (trade.xyz, HIP-3) from the public info API: the reference price for every stock token
// on Elysium. Tape and Stockcore tokens are backed by these perps, and xStocks/EQX trade around them. One call
// (`metaAndAssetCtxs` for dex "xyz", weight 20 of 1,200 a minute per IP) returns all ~150 markets, cached 15 s per
// Worker isolate.
import { ApiError } from "./http.ts";

export const HL_INFO = "https://api.hyperliquid.xyz/info";
const PERPS_TTL_MS = 15_000;

export type Perp = {
  market: string; // "xyz:NVDA"
  mark: number;
  oracle: number | null;
  prevDay: number | null;
  fundingHourly: number | null;
  openInterest: number | null; // in units of the stock
  openInterestUsd: number | null;
  volume24hUsd: number | null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

// Live shape (checked 2026-11-30): [ { universe: [{ name: "xyz:NVDA", szDecimals, maxLeverage, ... }] },
// [ { markPx, oraclePx, prevDayPx, funding, openInterest, dayNtlVlm, ... } ] ], numbers as strings, same order.
export function parsePerps(body: unknown): Map<string, Perp> {
  const out = new Map<string, Perp>();
  if (!Array.isArray(body) || body.length < 2) return out;
  const universe = (body[0] as { universe?: unknown })?.universe;
  const ctxs = body[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return out;
  universe.forEach((u, i) => {
    const name = (u as { name?: unknown })?.name;
    const c = ctxs[i] as Record<string, unknown> | undefined;
    const mark = num(c?.markPx);
    if (typeof name !== "string" || !c || mark === null || mark <= 0) return;
    const oi = num(c.openInterest);
    out.set(name, {
      market: name,
      mark,
      oracle: num(c.oraclePx),
      prevDay: num(c.prevDayPx),
      fundingHourly: num(c.funding),
      openInterest: oi,
      openInterestUsd: oi === null ? null : oi * mark,
      volume24hUsd: num(c.dayNtlVlm),
    });
  });
  return out;
}

export class Hyperliquid {
  private cache: { at: number; value: Map<string, Perp> } | null = null;
  private f: typeof fetch;
  private now: () => number;
  constructor(f: typeof fetch, now: () => number = Date.now) {
    this.f = f;
    this.now = now;
  }

  async perps(): Promise<Map<string, Perp>> {
    const c = this.cache;
    if (c && this.now() - c.at < PERPS_TTL_MS) return c.value;
    let body: unknown;
    try {
      const res = await this.f(HL_INFO, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(String(res.status));
      body = await res.json();
    } catch {
      throw new ApiError(502, "upstream_unavailable", "Hyperliquid's stock markets could not be read just now. Try again shortly.");
    }
    const value = parsePerps(body);
    if (value.size === 0) throw new ApiError(502, "upstream_unavailable", "Hyperliquid answered without any stock markets.");
    this.cache = { at: this.now(), value };
    return value;
  }
}
