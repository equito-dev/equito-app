// x402 v2 for paid Equito calls: the price, the 402 answer, a check of the buyer's payment payload, and a small
// hand-written facilitator client (verify, settle). No SDK: only fetch, so tests can hand in a fake.
// Wire shapes follow @x402/core v2: POST {x402Version, paymentPayload, paymentRequirements} to /verify and /settle;
// verify answers { isValid, invalidReason?, payer? }, settle answers { success, errorReason?, transaction, network, payer? }.
//
// Rails (ways to pay), all scheme "exact" with an EIP-3009 signed transfer, the facilitator pays the gas:
// - USDC on Base (eip155:8453) through PayAI: no key or signup. PayAI bills the payTo wallet per settled payment
//   ($0.00142 on 2026-11-30) after 1,000 free credits; /settle answers free_tier_exhausted when they run out.
// - USDG on Robinhood Chain (eip155:4663) through Priors: needs PRIORS_API_KEY. Kept as a payment option after the
//   Robinhood Chain data was switched off (owner's decision 2026-11-30).
// The 402 lists every rail that is set up; the buyer signs one and echoes it as `accepted`, which picks the facilitator.
// Elysium USDC has no EIP-3009, so Elysium payers use a prepaid API key instead (deposits.ts).
export const X402_VERSION = 2;
export const NETWORK = "eip155:4663";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const UNIT_USD = 0.02; // the one price setting, per call unit; trade/build is 2 units, holders pay half
export const UNIT_AMOUNT = String(Math.round(UNIT_USD * 1e6)); // USDG base units (6 decimals)
export const callPrice = (units = 1): string => `$${(UNIT_USD * units).toFixed(2)}`;
export const FREE_CALLS_PER_DAY = 50;
export const DEFAULT_FACILITATOR = "https://facilitator.priors.trade";
export const BASE_NETWORK = "eip155:8453";
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals like USDG, so UNIT_AMOUNT fits both
export const PAYAI_FACILITATOR = "https://facilitator.payai.network";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type Requirements = {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};

export type VerifyResult = { isValid: boolean; invalidReason?: string; payer?: string };
export type SettleResult = { success: boolean; errorReason?: string; transaction?: string; network?: string; payer?: string };

export interface Facilitator {
  verify(paymentPayload: unknown, requirements: Requirements): Promise<VerifyResult>;
  settle(paymentPayload: unknown, requirements: Requirements): Promise<SettleResult>;
}

// Thrown when the facilitator cannot be reached or answers something we do not understand. Carries no upstream text.
export class FacilitatorUnavailable extends Error {}

export const amountFor = (units: number): string => String(BigInt(UNIT_AMOUNT) * BigInt(units));

export type Rail = {
  network: string;
  asset: string;
  symbol: string;
  extra: { name: string; version: string }; // the token's EIP-712 domain, read on chain 2026-11-30
  facilitator: string;
  apiKey?: string; // sent as a Bearer token when set
};
export type RailEnv = { X402_PAY_TO?: string; PRIORS_API_KEY?: string; FACILITATOR_URL?: string; PAYAI_FACILITATOR_URL?: string };

// Every rail that is set up, Base first (the one most agents hold). None without a valid payTo wallet. The same
// payTo address receives on every chain, so it must be a plain wallet (EOA), not a contract that exists on one chain.
export function railsFor(env: RailEnv): Rail[] {
  if (!ADDRESS.test(env.X402_PAY_TO ?? "")) return [];
  const rails: Rail[] = [
    { network: BASE_NETWORK, asset: BASE_USDC, symbol: "USDC", extra: { name: "USD Coin", version: "2" }, facilitator: env.PAYAI_FACILITATOR_URL || PAYAI_FACILITATOR },
  ];
  if (env.PRIORS_API_KEY) {
    rails.push({ network: NETWORK, asset: USDG, symbol: "USDG", extra: { name: "Global Dollar", version: "1" }, facilitator: env.FACILITATOR_URL || DEFAULT_FACILITATOR, apiKey: env.PRIORS_API_KEY });
  }
  return rails;
}

export const requirementsFor = (rail: Rail, payTo: string, amount: string): Requirements => ({
  scheme: "exact", network: rail.network, amount, asset: rail.asset, payTo, maxTimeoutSeconds: 60, extra: rail.extra,
});

export const toBase64 = (value: unknown): string => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))));

export function fromBase64(text: string): unknown {
  try {
    const bin = atob(text.trim());
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return undefined;
  }
}

export function paymentRequired(url: string, accepts: Requirements[], error: string, description: string) {
  return {
    x402Version: X402_VERSION,
    error,
    resource: { url, description, mimeType: "application/json" },
    accepts,
  };
}

// The payload the buyer signed names the requirements it accepted: its network picks one of our offers, and the rest
// must then be exactly that offer. Returns the offer, or a short reason.
export function checkPayload(payload: unknown, offers: Requirements[]): { offer: Requirements } | { problem: string } {
  if (typeof payload !== "object" || payload === null) return { problem: "payment payload is not an object" };
  const p = payload as { x402Version?: unknown; accepted?: unknown };
  if (p.x402Version !== X402_VERSION) return { problem: "payment payload is not x402 version 2" };
  const a = p.accepted as Record<string, unknown> | undefined;
  if (typeof a !== "object" || a === null) return { problem: "payment payload has no accepted requirements" };
  const ours = offers.find((o) => o.network === a.network);
  if (!ours) return { problem: "wrong network" };
  const problem = sameTerms(a, ours);
  return problem ? { problem } : { offer: ours };
}

function sameTerms(a: Record<string, unknown>, ours: Requirements): string | null {
  const same = (x: unknown, y: string) => typeof x === "string" && x.toLowerCase() === y.toLowerCase();
  if (a.scheme !== ours.scheme) return "wrong scheme";
  if (!same(a.asset, ours.asset)) return "wrong asset";
  if (a.amount !== ours.amount) return "wrong amount";
  if (!same(a.payTo, ours.payTo)) return "wrong payTo";
  const extra = a.extra as { name?: unknown; version?: unknown } | undefined;
  if (a.maxTimeoutSeconds !== ours.maxTimeoutSeconds || extra?.name !== ours.extra.name || extra?.version !== ours.extra.version) return "accepted terms differ from the offer";
  return null;
}

export function createFacilitator(opts: { url: string; apiKey?: string; fetch: typeof fetch; timeoutMs?: number }): Facilitator {
  const base = opts.url.replace(/\/+$/, "");
  async function call(path: "/verify" | "/settle", paymentPayload: unknown, requirements: Requirements, marker: "isValid" | "success"): Promise<any> {
    let data: unknown;
    try {
      const res = await opts.fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
        body: JSON.stringify({ x402Version: X402_VERSION, paymentPayload, paymentRequirements: requirements }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      data = await res.json();
    } catch {
      throw new FacilitatorUnavailable("facilitator unreachable");
    }
    // A refusal can come with a 4xx status but the normal body; anything without the marker field is an outage.
    if (typeof data !== "object" || data === null || !(marker in data)) throw new FacilitatorUnavailable("facilitator answered unexpectedly");
    return data;
  }
  return {
    verify: (p, r) => call("/verify", p, r, "isValid"),
    settle: (p, r) => call("/settle", p, r, "success"),
  };
}
