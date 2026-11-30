// One Elysium collector run, on GitHub Actions next to the Robinhood one. DexScreener and the public Elysium node refuse
// Cloudflare Workers (2026-11-30), so the reads the Worker cannot make happen here and are posted to its /internal
// doors, which check INGEST_KEY and every field:
// 1. each listed token's raw DexScreener answer -> POST /internal/elysium/pairs (the Worker filters it, stores the
//    snapshot, checks alerts, and names the v4 pools it has no PoolKey for);
// 2. those PoolKeys, from the PoolManager's Initialize event -> POST /internal/elysium/pool-keys;
// 3. Montra launches after the stored cursor -> POST /internal/elysium/launches.
// Each step runs even when an earlier one failed; the run reports every failure.
import { Chain, nodeList } from "../src/chain.ts";
import { readMontra } from "../src/elysium-launches.ts";
import { dexscreenerPairs } from "../src/elysium-pools.ts";
import { poolKeyOf } from "../src/elysium-swap.ts";
import { ELYSIUM_RPC, STOCK_TOKENS } from "../src/elysium-tokens.ts";

export type ElysiumCollectDeps = {
  fetch: typeof fetch;
  rpcUrls: string[]; // private Elysium nodes, tried before the public one
  apiBase: string;
  ingestKey: string;
  log?: (line: Record<string, unknown>) => void;
};

const MAX_KEYS_PER_RUN = 40; // one eth_getLogs each; the rest wait for the next run

export async function collectElysium(d: ElysiumCollectDeps) {
  const log = d.log ?? ((line) => console.log(JSON.stringify(line)));
  const auth = { authorization: `Bearer ${d.ingestKey}` };
  const send = async (path: string, body: unknown) => {
    const res = await d.fetch(d.apiBase + path, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => null)) as Record<string, any> | null;
    if (!res.ok) throw new Error(`${path} answered ${res.status} ${answer?.error?.code ?? ""}`.trim());
    return answer ?? {};
  };
  const errors: string[] = [];
  const failed = (step: string, err: unknown) => {
    const msg = err instanceof Error ? err.message.slice(0, 160) : "unknown";
    errors.push(`${step}: ${msg}`);
    log({ event: "elysium_failed", step, error: msg });
  };
  const chain = new Chain(nodeList(ELYSIUM_RPC, ...d.rpcUrls), d.fetch, 1500, "Elysium");

  // 1. Pools. One token at a time: 26 calls stay far under DexScreener's 300 a minute.
  let missingKeys: string[] = [];
  const pairs: Record<string, unknown> = {};
  const source = dexscreenerPairs(d.fetch);
  for (const t of STOCK_TOKENS) {
    try {
      pairs[t.address] = await source(t.address);
    } catch {
      log({ event: "elysium_pairs_failed", symbol: t.symbol });
    }
  }
  const pairsSent = Object.keys(pairs).length;
  try {
    if (pairsSent === 0) throw new Error("no DexScreener answer this run");
    const r = await send("/internal/elysium/pairs", { pairs });
    missingKeys = Array.isArray(r.missingKeys) ? r.missingKeys : [];
    log({ event: "elysium_pairs", tokens: pairsSent, unavailable: r.snapshot?.unavailable ?? null, alerts: r.snapshot?.alerts ?? null });
  } catch (err) {
    failed("pairs", err);
  }

  // 2. PoolKeys the Worker does not have yet. Sequential: the public node limits calls packed into one batch.
  let keysSent = 0;
  try {
    const keys = [];
    for (const id of missingKeys.slice(0, MAX_KEYS_PER_RUN)) {
      const key = await poolKeyOf(chain, id);
      if (key) keys.push({ poolId: id, ...key });
    }
    if (keys.length) keysSent = (await send("/internal/elysium/pool-keys", { keys })).keys ?? 0;
  } catch (err) {
    failed("pool-keys", err);
  }

  // 3. Montra launches after the stored cursor.
  let launches: number | null = null;
  try {
    const res = await d.fetch(d.apiBase + "/internal/elysium/cursor", { headers: auth });
    if (!res.ok) throw new Error(`/internal/elysium/cursor answered ${res.status}`);
    const { lastBlock } = (await res.json()) as { lastBlock: number | null };
    const read = await readMontra(chain, lastBlock);
    if (read.to >= read.from) await send("/internal/elysium/launches", { to: read.to, launches: read.launches });
    launches = read.launches.length;
    log({ event: "elysium_launches", from: read.from, to: read.to, launches, behind: read.behind });
  } catch (err) {
    failed("launches", err);
  }

  return { pairs: pairsSent, keys: keysSent, launches, errors };
}
