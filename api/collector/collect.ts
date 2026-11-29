// One collector run: every stock token's Robinhood price and Uniswap v3 pools, sent to the API in chunks.
// Runs on GitHub Actions (.github/workflows/collector.yml), where the public Robinhood Chain node does not rate-limit
// the way it does Cloudflare's shared addresses; RPC_URLS (Chainstack, Alchemy) are tried first anyway.
// It reuses the API's own code (src/), so /v1/stats live and the stored numbers are computed the same way.
import { Chain } from "../src/chain.ts";
import { statsFor } from "../src/onchain.ts";
import { recentLaunches } from "../src/launches.ts";
import { Robinhood, type Asset } from "../src/robinhood.ts";
import type { StatsRow } from "../src/store.ts";

export type CollectDeps = {
  fetch: typeof fetch;
  rpcUrls: string[];
  apiBase: string;
  ingestKey: string;
  now: () => number;
  concurrency?: number;
  chunk?: number;
  log?: (line: Record<string, unknown>) => void;
};

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]);
      }
    }),
  );
  return out;
}

export async function collect(d: CollectDeps): Promise<{ tokens: number; rows: number; failed: string[]; sent: number; launches: number | null }> {
  const log = d.log ?? ((line) => console.log(JSON.stringify(line)));
  const ts = d.now();
  const rh = new Robinhood(d.fetch, d.now);
  const chain = new Chain(d.rpcUrls, d.fetch);
  const assets = (await rh.assets()).filter((a): a is Asset & { address: string } => a.address !== null);
  const failed: string[] = [];
  const rows = (
    await pool(assets, d.concurrency ?? 2, async (asset): Promise<StatsRow | null> => {
      try {
        const s = await statsFor(rh, chain, asset);
        return {
          symbol: s.symbol, address: s.address, name: s.name, decimals: s.decimals, supply: s.supply,
          tokenPrice: s.tokenPrice, dexPrice: s.dexPrice, premiumPct: s.premiumPct, liquidityUsd: s.liquidityUsd, pools: s.pools,
        };
      } catch (err) {
        failed.push(asset.symbol);
        log({ event: "token_failed", symbol: asset.symbol, error: err instanceof Error ? err.message.slice(0, 160) : "unknown" });
        return null;
      }
    })
  ).filter((r): r is StatsRow => r !== null);

  const size = d.chunk ?? 60;
  let sent = 0;
  for (let i = 0; i < rows.length; i += size) {
    const part = rows.slice(i, i + size);
    const res = await d.fetch(d.apiBase.replace(/\/+$/, "") + "/internal/snapshot", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${d.ingestKey}` },
      body: JSON.stringify({ ts, rows: part }),
    });
    if (!res.ok) throw new Error(`snapshot chunk ${i / size + 1} refused: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    sent += part.length;
  }
  // Pons launches (GET /v1/markets): the ones after the newest launch the API already has, at most a day back.
  // A failure here never fails the price run.
  let launches: number | null = null;
  try {
    const launchesUrl = d.apiBase.replace(/\/+$/, "") + "/internal/launches";
    const cursor = await d.fetch(launchesUrl, { headers: { authorization: `Bearer ${d.ingestKey}` } });
    if (!cursor.ok) throw new Error(`launch cursor refused: HTTP ${cursor.status}`);
    const { lastBlock } = (await cursor.json()) as { lastBlock: number | null };
    const found = await recentLaunches(chain, lastBlock);
    for (let i = 0; i < found.length; i += 300) {
      const res = await d.fetch(launchesUrl, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${d.ingestKey}` },
        body: JSON.stringify({ launches: found.slice(i, i + 300) }),
      });
      if (!res.ok) throw new Error(`launches chunk refused: HTTP ${res.status}`);
    }
    launches = found.length;
  } catch (err) {
    log({ event: "launches_failed", error: err instanceof Error ? err.message.slice(0, 160) : "unknown" });
  }
  log({ event: "run_done", tokens: assets.length, rows: rows.length, failed: failed.length, sent, launches });
  return { tokens: assets.length, rows: rows.length, failed, sent, launches };
}
