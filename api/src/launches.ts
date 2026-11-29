// Pons launches, read from the chain: the launcher contract emits one event per new token.
// Shape checked on real data 2026-11-11 (Reinkeep collector): address = LAUNCHER, topic0 = LAUNCH_TOPIC,
// topic1 = token, topic2 = pool, topic3 = creator. Filter by the launcher address: an unrelated fork emits the same
// event. eth_getLogs is refused from Cloudflare's addresses, so the GitHub Actions collector reads this and the API
// only serves what it stored.
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { Chain } from "./chain.ts";

export const LAUNCHER = "0xe33e9e479df8802cb0866d5d05258bec4cf62948";
export const LAUNCH_TOPIC = "0xdcacba5e347ae7abd91cb519eb877af8fa7774e347b85dd3ddcd24a2ba8cdf37";
// Robinhood Chain makes about 35,000 blocks an hour. A run scans the blocks after the newest launch already stored,
// never further back than 26 hours.
export const LOOKBACK_BLOCKS = 26 * 35_000;
// Per run, oldest first: at most MAX_PER_RUN launches get their block time and names; the rest wait for the next run.
// The lookups go DETAIL_BATCH calls at a time: the free private plans allow about 25 requests a second and answer a
// 100-call batch with 429 (2026-11-29, 476 launches in 26 hours, ~1,400 calls).
export const MAX_PER_RUN = 100;
const DETAIL_BATCH = 20;

const NAMES = parseAbi(["function symbol() view returns (string)", "function name() view returns (string)"]);
const WORD_ADDRESS = /^0x0{24}([0-9a-fA-F]{40})$/;

export type LaunchLog = { token: string; pool: string; creator: string; block: number };
export type Launch = LaunchLog & { createdAt: number; symbol: string | null; name: string | null };

const hexNum = (v: unknown): number | null => (typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? Number.parseInt(v, 16) : null);

// Trusts nothing: anything that is not exactly the launcher's event with three address topics is ignored.
export function parseLaunchLog(log: unknown): LaunchLog | null {
  if (!log || typeof log !== "object") return null;
  const l = log as { address?: unknown; topics?: unknown; blockNumber?: unknown };
  if (typeof l.address !== "string" || l.address.toLowerCase() !== LAUNCHER) return null;
  const t = l.topics;
  if (!Array.isArray(t) || t.length !== 4 || String(t[0]).toLowerCase() !== LAUNCH_TOPIC) return null;
  const [token, pool, creator] = [t[1], t[2], t[3]].map((x) => (typeof x === "string" ? x.match(WORD_ADDRESS)?.[1] : undefined));
  const block = hexNum(l.blockNumber);
  if (!token || !pool || !creator || block === null || block <= 0) return null;
  return { token: "0x" + token.toLowerCase(), pool: "0x" + pool.toLowerCase(), creator: "0x" + creator.toLowerCase(), block };
}

function text(abiName: "symbol" | "name", raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "0x") return null;
  try {
    const v = decodeFunctionResult({ abi: NAMES, functionName: abiName, data: raw as `0x${string}` });
    return typeof v === "string" && v.length > 0 && v.length <= 64 ? v.replace(/[\u0000-\u001f]/g, "") : null;
  } catch {
    return null;
  }
}

// The oldest `max` launches of a list sorted by block, without splitting the last block (unless that one block alone
// holds more than `max`): the next run starts after the newest stored block, so a split block would lose its rest.
function oldestWholeBlocks(sorted: LaunchLog[], max: number): LaunchLog[] {
  if (sorted.length <= max) return sorted;
  const head = sorted.slice(0, max);
  const whole = head.filter((l) => l.block < sorted[max].block);
  return whole.length > 0 ? whole : head;
}

async function rpcInSmallBatches(chain: Chain, list: { method: string; params: unknown[] }[]): Promise<(unknown | null)[]> {
  const out: (unknown | null)[] = [];
  for (let i = 0; i < list.length; i += DETAIL_BATCH) out.push(...(await chain.rpc(list.slice(i, i + DETAIL_BATCH))));
  return out;
}

// The launches after block `after` (null: the whole lookback window), oldest first, at most `max`, each with its block
// time, symbol and name. A block is never split and nothing after a block whose time could not be read is returned,
// so the next run, which starts after the newest stored block, misses nothing.
export async function recentLaunches(chain: Chain, after: number | null = null, max = MAX_PER_RUN, lookback = LOOKBACK_BLOCKS): Promise<Launch[]> {
  const [headRaw] = await chain.rpc([{ method: "eth_blockNumber", params: [] }]);
  const head = hexNum(headRaw);
  if (head === null) throw new Error("could not read the newest block");
  const from = Math.max(1, head - lookback, after === null ? 1 : after + 1);
  if (from > head) return [];
  // "latest", not `head`: the head came from one node, and a node a few blocks behind refuses a range past its own.
  const [logs] = await chain.rpc([{ method: "eth_getLogs", params: [{ address: LAUNCHER, topics: [LAUNCH_TOPIC], fromBlock: "0x" + from.toString(16), toBlock: "latest" }] }]);
  if (!Array.isArray(logs)) throw new Error("getLogs failed");
  const sorted = logs.map(parseLaunchLog).filter((l): l is LaunchLog => l !== null).sort((a, b) => a.block - b.block);
  let found = oldestWholeBlocks(sorted, max);
  if (found.length === 0) return [];

  const blocks = [...new Set(found.map((l) => l.block))];
  const times = await rpcInSmallBatches(chain, blocks.map((b) => ({ method: "eth_getBlockByNumber", params: ["0x" + b.toString(16), false] })));
  const timeOf = new Map(blocks.map((b, i) => [b, hexNum((times[i] as { timestamp?: unknown } | null)?.timestamp)]));
  const missing = blocks.find((b) => !timeOf.get(b));
  if (missing !== undefined) found = found.filter((l) => l.block < missing);
  const names = await rpcInSmallBatches(
    chain,
    found.flatMap((l) => (["symbol", "name"] as const).map((fn) => ({ method: "eth_call", params: [{ to: l.token, data: encodeFunctionData({ abi: NAMES, functionName: fn }) }, "latest"] }))),
  );
  return found.map((l, i) => ({ ...l, createdAt: timeOf.get(l.block)! * 1000, symbol: text("symbol", names[2 * i]), name: text("name", names[2 * i + 1]) }));
}
