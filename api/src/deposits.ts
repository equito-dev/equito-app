// Prepaid API keys funded with USDC on Elysium. Elysium's USDC has no EIP-3009, so x402 cannot pull a payment there;
// instead the caller sends USDC to the payTo wallet, then claims the transfer:
//
//   POST /v1/keys { txHash, signature }   signature = personal_sign of "Equito deposit <txHash, lowercase>"
//
// We read the receipt on Elysium, sum the USDC the signer sent to payTo in that transaction and credit it once
// (deposits.tx_hash is the primary key). The first deposit from a wallet creates its key and shows it once; later
// deposits add to the same key. Only the key's SHA-256 is stored. A lost key is replaced with
//
//   POST /v1/keys/rotate { timestamp, signature }   signature of "Equito new key <timestamp>", unix ms within 10 min
//
// Each timestamp works once (it must be newer than the last rotation), so a leaked rotate signature is spent.
// The balance never expires and is not refunded: it is used until empty (owner's decision 2026-11-30).
// Only plain wallets (EOA) can claim: the signature is checked by recovering its address, not with a contract call.
import { recoverMessageAddress } from "viem";
import { Chain, nodeList } from "./chain.ts";
import { ELYSIUM_CHAIN_ID, ELYSIUM_RPC, ELYSIUM_USDC } from "./elysium-tokens.ts";
import { ApiError, json } from "./http.ts";
import type { D1Like } from "./store.ts";

export const KEY_HEADER = "x-api-key";
const KEY = /^eq_[0-9a-f]{64}$/;
const TX = /^0x[0-9a-fA-F]{64}$/;
const SIG = /^0x[0-9a-fA-F]{130}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // Transfer(address,address,uint256)
const ROTATE_WINDOW_MS = 10 * 60_000;
const MAX_BODY = 2048;

export type KeyEnv = { DB?: D1Like; X402_PAY_TO?: string; ELYSIUM_RPC_URLS?: string };

export const depositMessage = (txHash: string) => `Equito deposit ${txHash.toLowerCase()}`;
export const rotateMessage = (timestamp: number) => `Equito new key ${timestamp}`;
export const usd = (baseUnits: number) => baseUnits / 1e6;

export function depositTerms(env: KeyEnv) {
  const payTo = env.X402_PAY_TO ?? "";
  if (!env.DB || !ADDRESS.test(payTo)) return null;
  return {
    network: `eip155:${ELYSIUM_CHAIN_ID}`,
    asset: ELYSIUM_USDC,
    symbol: "USDC",
    decimals: 6,
    sendTo: payTo,
    claim: "POST /v1/keys { txHash, signature }",
    sign: 'personal_sign "Equito deposit <txHash, lowercase>" with the wallet that sent the USDC',
    rules: "Each call is charged from the balance. The balance never expires and is not refunded.",
  };
}

// The key from `x-api-key: eq_...` or `authorization: Bearer eq_...`; null when absent. A malformed key is an error,
// not "no key": falling back to the free tier would hide the typo.
export function apiKeyOf(req: Request): string | null {
  const raw = req.headers.get(KEY_HEADER) ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const v = raw.trim();
  if (!v.startsWith("eq_")) return null;
  if (!KEY.test(v)) throw new ApiError(401, "invalid_key", "An Equito API key looks like eq_ + 64 hex characters.");
  return v;
}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function keyHash(key: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
}

const newKey = (): string => "eq_" + hex(crypto.getRandomValues(new Uint8Array(32)));

async function body(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new ApiError(413, "body_too_large", "Send a small JSON body.");
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // answered below
  }
  throw new ApiError(400, "invalid_json", "Send a JSON object.");
}

async function signer(message: string, signature: unknown): Promise<string> {
  if (typeof signature !== "string" || !SIG.test(signature)) throw new ApiError(400, "invalid_signature", "signature must be a 65-byte personal_sign signature (0x + 130 hex).");
  try {
    return (await recoverMessageAddress({ message, signature: signature as `0x${string}` })).toLowerCase();
  } catch {
    throw new ApiError(400, "invalid_signature", "The signature could not be read.");
  }
}

type Receipt = { status?: unknown; blockNumber?: unknown; logs?: { address?: unknown; topics?: unknown; data?: unknown }[] };

// USDC base units each sender moved to payTo in this transaction.
export function depositsIn(receipt: Receipt, payTo: string): Map<string, bigint> {
  const to = "0x" + payTo.slice(2).toLowerCase().padStart(64, "0");
  const out = new Map<string, bigint>();
  for (const log of Array.isArray(receipt.logs) ? receipt.logs : []) {
    const topics = Array.isArray(log.topics) ? log.topics.map((t) => String(t).toLowerCase()) : [];
    if (String(log.address).toLowerCase() !== ELYSIUM_USDC.toLowerCase()) continue;
    if (topics.length !== 3 || topics[0] !== TRANSFER || topics[2] !== to) continue;
    if (typeof log.data !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(log.data)) continue;
    const from = "0x" + topics[1].slice(26);
    out.set(from, (out.get(from) ?? 0n) + BigInt(log.data));
  }
  return out;
}

const keysOff = () => new ApiError(503, "keys_off", "Prepaid keys are not set up on this server yet.");
const alreadyCredited = () => new ApiError(409, "already_credited", "This transaction was already credited.");

const elysium = (env: KeyEnv, f: typeof fetch) => new Chain(nodeList(ELYSIUM_RPC, env.ELYSIUM_RPC_URLS), f, 1500, "Elysium");

export async function claimDeposit(env: KeyEnv, req: Request, f: typeof fetch, now: () => number): Promise<Response> {
  const terms = depositTerms(env);
  if (!terms) throw keysOff();
  const db = env.DB!;
  const b = await body(req);
  const txHash = typeof b.txHash === "string" && TX.test(b.txHash) ? b.txHash.toLowerCase() : null;
  if (!txHash) throw new ApiError(400, "invalid_tx", "txHash must be 0x + 64 hex: the Elysium transaction that sent the USDC.");
  const owner = await signer(depositMessage(txHash), b.signature);

  const seen = await db.prepare("SELECT owner FROM deposits WHERE tx_hash = ?").bind(txHash).first<{ owner: string }>();
  if (seen) throw alreadyCredited();

  const [receipt] = (await elysium(env, f).rpc([{ method: "eth_getTransactionReceipt", params: [txHash] }])) as (Receipt | null)[];
  if (!receipt) throw new ApiError(404, "tx_not_found", "No such transaction on Elysium yet. Wait for it to be mined, then claim again.");
  if (receipt.status !== "0x1") throw new ApiError(400, "tx_failed", "That transaction failed on chain, so nothing was sent.");
  const sent = depositsIn(receipt, terms.sendTo);
  if (sent.size === 0) throw new ApiError(400, "no_deposit", `That transaction sent no Elysium USDC (${ELYSIUM_USDC}) to ${terms.sendTo}.`);
  const amount = sent.get(owner);
  if (!amount) throw new ApiError(403, "not_sender", "The signature is not from the wallet that sent the USDC. Sign with that wallet.");
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new ApiError(400, "too_large", "That deposit is too large to credit. Contact us.");

  const credited = Number(amount);
  const key = newKey();
  const hash = await keyHash(key);
  const t = now();
  const block = typeof receipt.blockNumber === "string" ? Number(BigInt(receipt.blockNumber)) : 0;
  try {
    // One transaction on D1: the deposit row (unique per tx) and the credit land together or not at all.
    await db.batch([
      db.prepare("INSERT INTO deposits (tx_hash, owner, amount, block, credited_at) VALUES (?, ?, ?, ?, ?)").bind(txHash, owner, credited, block, t),
      db.prepare(
        `INSERT INTO api_keys (key_hash, owner, balance, deposited, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(owner) DO UPDATE SET balance = balance + excluded.balance, deposited = deposited + excluded.deposited`,
      ).bind(hash, owner, credited, credited, t),
    ]);
  } catch (err) {
    // A parallel claim of the same transaction won the race.
    if (await db.prepare("SELECT 1 AS x FROM deposits WHERE tx_hash = ?").bind(txHash).first()) throw alreadyCredited();
    throw err;
  }
  const row = await db.prepare("SELECT key_hash, balance FROM api_keys WHERE owner = ?").bind(owner).first<{ key_hash: string; balance: number }>();
  const created = row?.key_hash === hash;
  const out = { owner, txHash, credited: String(credited), creditedUsd: usd(credited), balance: String(row?.balance ?? credited), balanceUsd: usd(row?.balance ?? credited) };
  if (created) return json(201, { ...out, key, note: `Save this key now: it is shown only once. Send it as ${KEY_HEADER}. Lost it? POST /v1/keys/rotate.` });
  return json(200, { ...out, note: "Added to this wallet's existing key." });
}

export async function rotateKey(env: KeyEnv, req: Request, now: () => number): Promise<Response> {
  if (!env.DB) throw keysOff();
  const b = await body(req);
  const ts = b.timestamp;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts) || Math.abs(now() - ts) > ROTATE_WINDOW_MS) {
    throw new ApiError(400, "invalid_timestamp", "timestamp must be the current time in unix ms (within 10 minutes), the same number you signed.");
  }
  const owner = await signer(rotateMessage(ts), b.signature);
  const key = newKey();
  const row = await env.DB.prepare("UPDATE api_keys SET key_hash = ?, rotated_at = ? WHERE owner = ? AND (rotated_at IS NULL OR rotated_at < ?) RETURNING balance")
    .bind(await keyHash(key), ts, owner, ts)
    .first<{ balance: number }>();
  if (!row) {
    const exists = await env.DB.prepare("SELECT 1 AS x FROM api_keys WHERE owner = ?").bind(owner).first();
    if (!exists) throw new ApiError(404, "no_key", "This wallet has no key. Deposit first: POST /v1/keys.");
    throw new ApiError(409, "timestamp_used", "This timestamp was already used. Sign a fresh one.");
  }
  return json(201, { owner, key, balance: String(row.balance), balanceUsd: usd(row.balance), note: "The old key stopped working. Save this one: it is shown only once." });
}

export async function keyInfo(env: KeyEnv, req: Request): Promise<Response> {
  if (!env.DB) throw keysOff();
  const key = apiKeyOf(req);
  if (!key) throw new ApiError(401, "no_key", `Send your key as ${KEY_HEADER}.`);
  const row = await env.DB.prepare("SELECT owner, balance, deposited, calls, created_at, last_used FROM api_keys WHERE key_hash = ?")
    .bind(await keyHash(key))
    .first<{ owner: string; balance: number; deposited: number; calls: number; created_at: number; last_used: number | null }>();
  if (!row) throw new ApiError(401, "invalid_key", "Unknown key.");
  return json(200, {
    owner: row.owner, balance: String(row.balance), balanceUsd: usd(row.balance), deposited: String(row.deposited), depositedUsd: usd(row.deposited),
    calls: row.calls, createdAt: new Date(row.created_at).toISOString(), lastUsed: row.last_used ? new Date(row.last_used).toISOString() : null,
  });
}

// Charging a call. The owner first (for the holder price), then one conditional UPDATE takes the amount only when the
// balance covers it, so parallel calls can never spend below zero. Refund gives it back when the answer was not 2xx.
export async function keyOwner(db: D1Like, key: string): Promise<{ hash: string; owner: string } | null> {
  const hash = await keyHash(key);
  const row = await db.prepare("SELECT owner FROM api_keys WHERE key_hash = ?").bind(hash).first<{ owner: string }>();
  return row ? { hash, owner: row.owner } : null;
}

export async function debit(db: D1Like, hash: string, amount: number, now: number): Promise<number | null> {
  const row = await db.prepare("UPDATE api_keys SET balance = balance - ?, calls = calls + 1, last_used = ? WHERE key_hash = ? AND balance >= ? RETURNING balance")
    .bind(amount, now, hash, amount)
    .first<{ balance: number }>();
  return row ? row.balance : null;
}

export async function refund(db: D1Like, hash: string, amount: number): Promise<void> {
  await db.prepare("UPDATE api_keys SET balance = balance + ?, calls = calls - 1 WHERE key_hash = ?").bind(amount, hash).run();
}

export async function balanceOf(db: D1Like, hash: string): Promise<number> {
  return (await db.prepare("SELECT balance FROM api_keys WHERE key_hash = ?").bind(hash).first<{ balance: number }>())?.balance ?? 0;
}
