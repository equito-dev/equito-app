// EVM chain reads (Robinhood Chain, Elysium) over plain JSON-RPC. Many eth_calls go out as ONE batched request (max
// 100 per batch, the public node's limit), so a whole token's facts cost one round trip. A call that reverts comes back
// as null, never a guess. viem only encodes and decodes; the transport is our own fetch so tests can hand in a fake.
import { decodeFunctionResult, encodeFunctionData, multicall3Abi, type Abi } from "viem";
import { ApiError } from "./http.ts";

export const PUBLIC_RPC = "https://rpc.mainnet.chain.robinhood.com";
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"; // same address on most chains; on Elysium since launch
const MAX_BATCH = 100;

export type Call = { to: string; abi: Abi; functionName: string; args?: readonly unknown[] };

// "a, b ,c" -> ["a","b","c"], always ending with the chain's public node as the last resort. URLs can carry API keys,
// so they are never logged or put in an error: a node is named by its position only.
export function nodeList(publicRpc: string, ...values: (string | undefined)[]): string[] {
  const list = values.flatMap((v) => (v ?? "").split(",")).map((s) => s.trim()).filter(Boolean);
  return [...new Set([...list, publicRpc])];
}
export const rpcUrls = (...values: (string | undefined)[]): string[] => nodeList(PUBLIC_RPC, ...values);

let rotation = 0;

export class Chain {
  private urls: string[];
  private f: typeof fetch;
  private retryWaitMs: number;
  private label: string; // the chain's name in error messages
  constructor(urls: string | string[], f: typeof fetch, retryWaitMs = 1500, label = "Robinhood Chain") {
    this.urls = Array.isArray(urls) ? (urls.length ? urls : [PUBLIC_RPC]) : [urls];
    this.f = f;
    this.retryWaitMs = retryWaitMs;
    this.label = label;
  }

  // Each batch starts at the next node in turn; on a 429 or an outage the same batch moves on to the next node.
  private async batch(payload: { jsonrpc: "2.0"; id: number; method: string; params: unknown[] }[]): Promise<Map<number, unknown>> {
    const start = rotation++ % this.urls.length;
    let last: ApiError | null = null;
    // Every node once; if all were busy, one more round after a short pause.
    for (let round = 0; round < 2; round++) {
      if (round > 0) await new Promise<void>((r) => setTimeout(r, this.retryWaitMs));
      for (let i = 0; i < this.urls.length; i++) {
        try {
          return await this.batchOn(this.urls[(start + i) % this.urls.length], payload);
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          last = err;
        }
      }
    }
    throw last ?? new ApiError(502, "chain_unavailable", `${this.label} could not be read just now. Try again shortly.`);
  }

  private async batchOn(url: string, payload: { jsonrpc: "2.0"; id: number; method: string; params: unknown[] }[]): Promise<Map<number, unknown>> {
    let body: unknown;
    try {
      const res = await this.f(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      body = await res.json();
    } catch {
      throw new ApiError(502, "chain_unavailable", `${this.label} could not be read just now. Try again shortly.`);
    }
    if (!Array.isArray(body)) {
      // The public node answers a whole batch with one error object when it rate-limits (429).
      const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
      if (code === 429) throw new ApiError(503, "chain_busy", `The ${this.label} node is rate-limiting us right now. Try again in a minute.`);
      throw new ApiError(502, "chain_unavailable", "The chain node answered something we could not read.");
    }
    // Some nodes answer a busy moment inside the batch: most calls fine, a few with a rate-limit error. Those must not
    // read as "reverted" (that turned real pools into "no pool" on 2026-11-26), so the whole batch counts as busy.
    const limited = (body as { error?: { code?: unknown; message?: unknown } }[]).some((r) => {
      const e = r?.error;
      return !!e && (e.code === 429 || e.code === -32005 || /rate|limit|too many|capacity|exceed|throttl/i.test(String(e.message ?? "")));
    });
    if (limited) throw new ApiError(503, "chain_busy", `The ${this.label} node is rate-limiting us right now. Try again in a minute.`);
    // A node whose plan cannot serve a call is not a revert either: the next node may serve it. Seen 2026-11-29 inside
    // a batch with HTTP 200: free Chainstack refuses eth_getLogs and block headers older than ~10 blocks ("Archive,
    // Debug and Trace requests are not available on your current plan", -32002); free Alchemy caps eth_getLogs at a
    // 10-block range ("Under the Free tier plan ... Upgrade to PAYG", -32600). Read as reverts, every launch scan failed.
    // A node a few blocks behind the others answers a range past its own head the same way ("block range extends
    // beyond current head block", -32602, the public node): another node has those blocks.
    const unsupported = (body as { error?: { message?: unknown } }[]).some((r) => {
      const e = r?.error;
      return !!e && /current plan|free tier|upgrade to|archive|beyond current head/i.test(String(e.message ?? ""));
    });
    if (unsupported) throw new ApiError(502, "chain_unsupported", `No ${this.label} node could serve this request just now.`);
    const out = new Map<number, unknown>();
    for (const r of body as { id?: unknown; result?: unknown; error?: unknown }[]) {
      if (typeof r?.id === "number" && r.error === undefined) out.set(r.id, r.result);
    }
    return out;
  }

  // Each answer decoded, or null when that call reverted or returned nothing.
  async calls(list: Call[]): Promise<(unknown | null)[]> {
    const results: (unknown | null)[] = new Array(list.length).fill(null);
    for (let start = 0; start < list.length; start += MAX_BATCH) {
      const chunk = list.slice(start, start + MAX_BATCH);
      const answers = await this.batch(
        chunk.map((c, i) => ({
          jsonrpc: "2.0" as const,
          id: start + i,
          method: "eth_call",
          params: [{ to: c.to, data: encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args ?? [] } as any) }, "latest"],
        })),
      );
      chunk.forEach((c, i) => {
        const raw = answers.get(start + i);
        if (typeof raw !== "string" || raw === "0x") return;
        try {
          results[start + i] = decodeFunctionResult({ abi: c.abi, functionName: c.functionName, data: raw as `0x${string}` } as any);
        } catch {
          results[start + i] = null;
        }
      });
    }
    return results;
  }

  // Any JSON-RPC methods (eth_blockNumber, eth_getLogs, eth_getBlockByNumber...), same batching and failover.
  // Each answer is the raw result, or null when that call errored.
  async rpc(list: { method: string; params: unknown[] }[]): Promise<(unknown | null)[]> {
    const results: (unknown | null)[] = new Array(list.length).fill(null);
    for (let start = 0; start < list.length; start += MAX_BATCH) {
      const chunk = list.slice(start, start + MAX_BATCH);
      const answers = await this.batch(chunk.map((c, i) => ({ jsonrpc: "2.0" as const, id: start + i, method: c.method, params: c.params })));
      chunk.forEach((_, i) => {
        if (answers.has(start + i)) results[start + i] = answers.get(start + i) ?? null;
      });
    }
    return results;
  }

  // Many reads in ONE eth_call through Multicall3, for nodes that count every call inside a batch against a small rate
  // limit: Elysium's public node (Conduit) refused 5 of 10 calls in one batch on 2026-11-30, while one multicall of
  // any size is a single call. Each answer decoded, or null when that call failed. The multicall itself failing throws.
  async multicall(list: Call[]): Promise<(unknown | null)[]> {
    if (list.length === 0) return [];
    const calls = list.map((c) => ({ target: c.to as `0x${string}`, allowFailure: true, callData: encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args ?? [] } as any) }));
    const [raw] = await this.rpc([{ method: "eth_call", params: [{ to: MULTICALL3, data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }) }, "latest"] }]);
    if (typeof raw !== "string" || raw === "0x") throw new ApiError(502, "chain_unavailable", `${this.label} could not be read just now. Try again shortly.`);
    const results = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data: raw as `0x${string}` }) as readonly { success: boolean; returnData: `0x${string}` }[];
    return list.map((c, i) => {
      const r = results[i];
      if (!r?.success || r.returnData === "0x") return null;
      try {
        return decodeFunctionResult({ abi: c.abi, functionName: c.functionName, data: r.returnData } as any);
      } catch {
        return null;
      }
    });
  }

  async call(c: Call): Promise<unknown | null> {
    return (await this.calls([c]))[0];
  }
}
