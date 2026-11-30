// Shared D1 helpers: the small part of the D1 binding the API uses (so tests can hand in a fake), the INGEST_KEY check
// for the collector's doors, and the candle, sparkline and median helpers the Elysium store builds on.
import { ApiError } from "./http.ts";

export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
};
export type D1Like = { prepare(sql: string): D1Statement; batch(statements: D1Statement[]): Promise<unknown> };

// Constant-time comparison, so the key cannot be guessed one character at a time from response timing.
function sameKey(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 32) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The database behind a collector door, once the request carries the right INGEST_KEY.
export function ingestDb(db: D1Like | undefined, ingestKey: string | undefined, req: Request): D1Like {
  if (!db || !ingestKey) throw new ApiError(503, "ingest_off", "Snapshots are not set up on this server.");
  if (!sameKeyOk(req, ingestKey)) throw new ApiError(401, "unauthorized", "Wrong or missing key.");
  return db;
}
export function sameKeyOk(req: Request, ingestKey: string | undefined): boolean {
  const auth = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!ingestKey && sameKey(auth, ingestKey);
}

const INTERVALS: Record<string, number> = { "1h": 3600_000, "4h": 4 * 3600_000, "1d": 86_400_000 };

// interval and days from ?interval=1h|4h|1d&days=1..90, as a bucket length and a start time.
export function historyWindow(url: URL, now: () => number): { interval: string; step: number; days: number; from: number } {
  const interval = url.searchParams.get("interval") ?? "1h";
  const step = INTERVALS[interval];
  if (!step) throw new ApiError(400, "invalid_interval", "interval must be 1h, 4h or 1d.");
  const days = Number(url.searchParams.get("days") ?? "7");
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, "invalid_days", "days must be a whole number from 1 to 90.");
  return { interval, step, days, from: now() - days * 86_400_000 };
}

export type Candle<X> = { t: string; open: number; high: number; low: number; close: number; points: number } & X;

// Points (oldest first) into OHLC candles of `price`; points without a price are skipped. `extra` adds end-of-bucket
// fields: each keeps the last non-null value seen in the bucket.
export function toCandles<P extends { ts: number }, X extends Record<string, number | null>>(points: P[], step: number, price: (p: P) => number | null, extra: (p: P) => X): Candle<X>[] {
  const out: Candle<X>[] = [];
  let cur: Candle<X> | null = null;
  let curStart = -1;
  for (const p of points) {
    const v = price(p);
    if (v === null) continue;
    const start = Math.floor(p.ts / step) * step;
    const x = extra(p);
    if (start !== curStart) {
      if (cur) out.push(cur);
      curStart = start;
      cur = { t: new Date(start).toISOString(), open: v, high: v, low: v, close: v, ...x, points: 1 };
    } else if (cur) {
      cur.high = Math.max(cur.high, v);
      cur.low = Math.min(cur.low, v);
      cur.close = v;
      for (const k of Object.keys(x) as (keyof X)[]) (cur as X)[k] = (x[k] ?? (cur as X)[k]) as X[keyof X];
      cur.points++;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Sparkline points per symbol: one per hour, the last of each hour. Rows must be sorted by time.
export function hourlySpark(rows: { symbol: string; ts: number; price: number }[]): Map<string, number[]> {
  const spark = new Map<string, number[]>();
  const lastHour = new Map<string, number>();
  for (const r of rows) {
    const list = spark.get(r.symbol) ?? [];
    const hour = Math.floor(r.ts / 3600_000);
    if (list.length && lastHour.get(r.symbol) === hour) list[list.length - 1] = r.price;
    else list.push(r.price);
    lastHour.set(r.symbol, hour);
    spark.set(r.symbol, list);
  }
  return spark;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
