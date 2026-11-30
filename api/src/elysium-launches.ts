// Montra launches on Elysium (GET /v1/elysium/launches), the Elysium counterpart of /v1/markets. Montra has no bonding
// curve: its factory puts each new token straight into a Uniswap v4 pool and emits TokenLaunched. The GitHub collector
// reads those events after the stored block cursor (`readMontra`; eth_getLogs answers carry blockTimestamp on Elysium,
// so no block lookups), names the tokens with one multicall and posts them to /internal/elysium/launches, which stores
// them and keeps 8 days (`storeLaunches`). The Worker cannot read the logs itself: the public node rate-limits
// Cloudflare. Measured 2026-11-30: about 860 launches per 100,000 blocks (~3 hours at ~110 ms a block); with the prune
// that is under 1M D1 writes a month.
import { decodeEventLog, erc20Abi, formatUnits, parseAbi } from "viem";
import type { Call, Chain } from "./chain.ts";
import { ApiError, json } from "./http.ts";
import { ingestDb, type D1Like } from "./store.ts";

export const MONTRA_FACTORY = "0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15";
export const TOKEN_LAUNCHED = "0x4961817ce3ab7655aeb0a1693c07f08a5b793c56901461b33bb3753758244c6f";
const LAUNCHED_ABI = parseAbi([
  "event TokenLaunched(address indexed token, address indexed creator, bytes32 indexed poolId, uint256 configId, address quote, bool quoteIsCurrency0, uint256 supply, int24 startTick, address feeRecipient, bool feeLocked, uint256 firstBuyIn, uint256 firstBuyOut)",
]);
const NATIVE = "0x0000000000000000000000000000000000000000";
const SPAN = 100_000; // blocks per run at most; the public node answered 100,000-block ranges on 2026-11-30
const LAG = 3; // stay a few blocks behind head, so a node slightly behind the others still has every block asked for
const KEEP_MS = 8 * 24 * 3600_000; // a day past the longest window (168 hours)
const MULTICALL_CHUNK = 400;

type Log = { address?: string; topics?: string[]; data?: string; blockNumber?: string; blockTimestamp?: string; transactionHash?: string; removed?: boolean };
type Launch = {
  token: string; creator: string; poolId: string; quote: string; block: number; tx: string; ts: number | null;
  supply: bigint; firstBuyIn: bigint; firstBuyOut: bigint; feeLocked: boolean;
};

const hex = (n: number) => "0x" + n.toString(16);
const cleanText = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : null);

// A log is kept only if it really is the factory's TokenLaunched and decodes; anything else is skipped, never guessed.
export function parseLaunches(logs: unknown): Launch[] {
  if (!Array.isArray(logs)) return [];
  const out: Launch[] = [];
  for (const l of logs as Log[]) {
    if (l.removed || l.address?.toLowerCase() !== MONTRA_FACTORY.toLowerCase() || l.topics?.[0] !== TOKEN_LAUNCHED) continue;
    if (typeof l.blockNumber !== "string" || typeof l.transactionHash !== "string") continue;
    try {
      const { args } = decodeEventLog({ abi: LAUNCHED_ABI, data: l.data as `0x${string}`, topics: l.topics as [`0x${string}`, ...`0x${string}`[]] });
      out.push({
        token: args.token.toLowerCase(), creator: args.creator.toLowerCase(), poolId: args.poolId.toLowerCase(), quote: args.quote.toLowerCase(),
        block: parseInt(l.blockNumber, 16), tx: l.transactionHash.toLowerCase(),
        ts: typeof l.blockTimestamp === "string" ? parseInt(l.blockTimestamp, 16) * 1000 : null,
        supply: args.supply, firstBuyIn: args.firstBuyIn, firstBuyOut: args.firstBuyOut, feeLocked: args.feeLocked,
      });
    } catch {
      // not decodable as TokenLaunched: skip
    }
  }
  return out;
}

async function multicallChunks(chain: Chain, list: Call[]): Promise<(unknown | null)[]> {
  const out: (unknown | null)[] = [];
  for (let i = 0; i < list.length; i += MULTICALL_CHUNK) out.push(...(await chain.multicall(list.slice(i, i + MULTICALL_CHUNK))));
  return out;
}

// One launch as the collector sends it and the database keeps it.
export type LaunchRecord = {
  token: string; poolId: string; creator: string; quote: string; quoteSymbol: string | null; block: number; createdAt: number; tx: string;
  symbol: string | null; name: string | null; firstBuyIn: number | null; firstBuySupplyPct: number | null; feeLocked: boolean;
};

// The launches after `cursor` (the last block already stored; null on the first run, which starts ~3 hours back), up
// to SPAN blocks. A failed read throws, so nothing is posted and the next run reads the same blocks again; a run behind
// by more than SPAN catches up SPAN blocks at a time.
export async function readMontra(chain: Chain, cursor: number | null): Promise<{ from: number; to: number; behind: number; launches: LaunchRecord[] }> {
  const [headHex] = await chain.rpc([{ method: "eth_blockNumber", params: [] }]);
  if (typeof headHex !== "string") throw new Error("Elysium head block unavailable");
  const head = parseInt(headHex, 16) - LAG;
  const from = cursor !== null ? cursor + 1 : head - SPAN + 1;
  if (from > head) return { from, to: head, behind: 0, launches: [] };
  const to = Math.min(head, from + SPAN - 1);
  const [logs] = await chain.rpc([{ method: "eth_getLogs", params: [{ address: MONTRA_FACTORY, fromBlock: hex(from), toBlock: hex(to), topics: [TOKEN_LAUNCHED] }] }]);
  if (!Array.isArray(logs)) throw new Error("Montra launch logs unavailable");
  const launches = parseLaunches(logs);

  // A node that leaves out blockTimestamp: read those blocks' times instead.
  const untimed = [...new Set(launches.filter((l) => l.ts === null).map((l) => l.block))];
  if (untimed.length) {
    const blocks = await chain.rpc(untimed.map((b) => ({ method: "eth_getBlockByNumber", params: [hex(b), false] })));
    const times = new Map(untimed.map((b, i) => [b, (blocks[i] as { timestamp?: string } | null)?.timestamp]));
    for (const l of launches) {
      const t = times.get(l.block);
      if (l.ts === null && typeof t === "string") l.ts = parseInt(t, 16) * 1000;
    }
    if (launches.some((l) => l.ts === null)) throw new Error("Montra launch block times unavailable");
  }

  // Names in one multicall per 400 reads: each token's symbol and name, each ERC-20 quote's symbol and decimals.
  const quotes = [...new Set(launches.map((l) => l.quote).filter((q) => q !== NATIVE))];
  const read = (to: string, functionName: "symbol" | "name" | "decimals"): Call => ({ to, abi: erc20Abi, functionName });
  const answers = await multicallChunks(chain, [
    ...launches.flatMap((l) => [read(l.token, "symbol"), read(l.token, "name")]),
    ...quotes.flatMap((q) => [read(q, "symbol"), read(q, "decimals")]),
  ]);
  const tokenAnswers = answers.slice(0, launches.length * 2); // [symbol, name] per launch
  const quoteAnswers = answers.slice(launches.length * 2); // [symbol, decimals] per ERC-20 quote
  const quoteInfo = new Map<string, { symbol: string | null; decimals: number | null }>([[NATIVE, { symbol: "HYPE", decimals: 18 }]]);
  quotes.forEach((q, i) => {
    const decimals = quoteAnswers[i * 2 + 1];
    quoteInfo.set(q, { symbol: cleanText(quoteAnswers[i * 2]), decimals: typeof decimals === "number" ? decimals : null });
  });

  const records = launches.map((l, i): LaunchRecord => {
    const q = quoteInfo.get(l.quote)!;
    return {
      token: l.token, poolId: l.poolId, creator: l.creator, quote: l.quote, quoteSymbol: q.symbol, block: l.block, createdAt: l.ts!, tx: l.tx,
      symbol: cleanText(tokenAnswers[i * 2]), name: cleanText(tokenAnswers[i * 2 + 1]),
      firstBuyIn: q.decimals === null ? null : Number(formatUnits(l.firstBuyIn, q.decimals)),
      firstBuySupplyPct: l.supply > 0n ? Number((l.firstBuyOut * 1_000_000n) / l.supply) / 10_000 : null,
      feeLocked: l.feeLocked,
    };
  });
  return { from, to, behind: head - to, launches: records };
}

// Stores one read: the launches (a token already stored is left as it was), the cursor, and the 8-day prune.
export async function storeLaunches(db: D1Like, to: number, launches: LaunchRecord[], now: () => number) {
  const seen = now();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO elysium_launches (token, pool_id, creator, quote, quote_symbol, block, created_at, tx, symbol, name, first_buy_in, first_buy_supply_pct, fee_locked, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch([
    ...launches.map((l) =>
      insert.bind(l.token, l.poolId, l.creator, l.quote, l.quoteSymbol, l.block, l.createdAt, l.tx, l.symbol, l.name, l.firstBuyIn, l.firstBuySupplyPct, l.feeLocked ? 1 : 0, seen),
    ),
    db.prepare("INSERT INTO elysium_cursors (name, block, updated_at) VALUES ('montra', ?, ?) ON CONFLICT(name) DO UPDATE SET block = excluded.block, updated_at = excluded.updated_at").bind(to, seen),
    db.prepare("DELETE FROM elysium_launches WHERE created_at < ?").bind(seen - KEEP_MS),
  ]);
}

// ---- The collector's doors, guarded by INGEST_KEY like /internal/launches ----

// GET /internal/elysium/cursor: the last Montra block stored, so the collector reads only what follows.
export async function getElysiumCursor(db: D1Like | undefined, ingestKey: string | undefined, req: Request): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  const row = await d1.prepare("SELECT block FROM elysium_cursors WHERE name = 'montra'").first<{ block: number }>();
  return json(200, { lastBlock: row?.block ?? null });
}

const ADDR = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const text = (v: unknown) => (v === null ? null : typeof v === "string" && v.length > 0 && v.length <= 64 ? v : undefined);
const num = (v: unknown) => (v === null ? null : typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

// One record as sent, checked field by field; anything off and the record is dropped, never guessed.
function launchRecord(v: unknown): LaunchRecord | null {
  const l = (v ?? {}) as Record<string, unknown>;
  const [symbol, name, quoteSymbol, firstBuyIn, firstBuySupplyPct] = [text(l.symbol), text(l.name), text(l.quoteSymbol), num(l.firstBuyIn), num(l.firstBuySupplyPct)];
  const ok =
    [l.token, l.creator, l.quote].every((a) => typeof a === "string" && ADDR.test(a)) &&
    [l.poolId, l.tx].every((h) => typeof h === "string" && HASH.test(h)) &&
    Number.isSafeInteger(l.block) && Number.isSafeInteger(l.createdAt) && typeof l.feeLocked === "boolean" &&
    [symbol, name, quoteSymbol, firstBuyIn, firstBuySupplyPct].every((x) => x !== undefined);
  if (!ok) return null;
  return {
    token: l.token as string, poolId: l.poolId as string, creator: l.creator as string, quote: l.quote as string, quoteSymbol: quoteSymbol!,
    block: l.block as number, createdAt: l.createdAt as number, tx: l.tx as string, symbol: symbol!, name: name!,
    firstBuyIn: firstBuyIn!, firstBuySupplyPct: firstBuySupplyPct!, feeLocked: l.feeLocked as boolean,
  };
}

// POST /internal/elysium/launches {to, launches: [...]}: one read of the collector, stored with the cursor moved to `to`.
export async function postElysiumLaunches(db: D1Like | undefined, ingestKey: string | undefined, req: Request, now: () => number): Promise<Response> {
  const d1 = ingestDb(db, ingestKey, req);
  const raw = await req.text();
  if (raw.length > 2_000_000) throw new ApiError(413, "body_too_large", "Send at most about 2 MB per read.");
  let body: { to?: unknown; launches?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "invalid_json", "Send JSON: { to, launches: [...] }.");
  }
  if (!Number.isSafeInteger(body.to) || (body.to as number) <= 0) throw new ApiError(400, "invalid_to", "to must be the last block read.");
  if (!Array.isArray(body.launches) || body.launches.length > 5000) throw new ApiError(400, "invalid_launches", "Send 0 to 5,000 launches.");
  const launches = body.launches.map(launchRecord);
  const bad = launches.filter((l) => l === null).length;
  if (bad) throw new ApiError(400, "invalid_launches", `${bad} launches are not in the expected shape; nothing was stored.`);
  await storeLaunches(d1, body.to as number, launches as LaunchRecord[], now);
  return json(200, { ok: true, launches: launches.length, to: body.to });
}

type LaunchRow = {
  token: string; pool_id: string; creator: string; quote: string; quote_symbol: string | null; block: number; created_at: number; tx: string;
  symbol: string | null; name: string | null; first_buy_in: number | null; first_buy_supply_pct: number | null; fee_locked: number;
  same_ticker: number; by_creator: number; total: number;
};

// GET /v1/elysium/launches?hours=1..168&limit=1..200: newest Montra launches, each with how many launches in the window
// share its ticker (a reused ticker is the usual sign of a copy) and how many its creator made, counted in SQL so only
// `limit` rows leave the database.
export async function getElysiumLaunches(db: D1Like | undefined, url: URL, now: () => number): Promise<Response> {
  if (!db) throw new ApiError(503, "data_off", "Launch data is not set up on this server.");
  const hours = Number(url.searchParams.get("hours") ?? "24");
  const limit = Number(url.searchParams.get("limit") ?? "50");
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new ApiError(400, "invalid_hours", "hours must be a whole number from 1 to 168.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ApiError(400, "invalid_limit", "limit must be a whole number from 1 to 200.");
  const { results } = await db
    .prepare(
      `SELECT *, COUNT(*) OVER (PARTITION BY UPPER(symbol)) AS same_ticker, COUNT(*) OVER (PARTITION BY creator) AS by_creator,
         COUNT(*) OVER () AS total
       FROM elysium_launches WHERE created_at >= ? ORDER BY created_at DESC, block DESC LIMIT ?`,
    )
    .bind(now() - hours * 3600_000, limit)
    .all<LaunchRow>();
  const cursor = await db.prepare("SELECT block, updated_at FROM elysium_cursors WHERE name = 'montra'").first<{ block: number; updated_at: number }>();
  return json(200, {
    hours,
    total: results[0]?.total ?? 0,
    updatedAt: cursor ? new Date(cursor.updated_at).toISOString() : null,
    lastBlock: cursor?.block ?? null,
    launches: results.map((r) => ({
      token: r.token,
      symbol: r.symbol,
      name: r.name,
      poolId: r.pool_id,
      creator: r.creator,
      quote: r.quote_symbol ?? r.quote,
      quoteAddress: r.quote,
      createdAt: new Date(r.created_at).toISOString(),
      block: r.block,
      tx: r.tx,
      firstBuyIn: r.first_buy_in,
      firstBuySupplyPct: r.first_buy_supply_pct,
      feeLocked: r.fee_locked === 1,
      sameTickerInWindow: r.symbol ? r.same_ticker : null,
      creatorLaunchesInWindow: r.by_creator,
    })),
    source: "Montra factory TokenLaunched events on Elysium, read by the collector about every 15 minutes",
  });
}
