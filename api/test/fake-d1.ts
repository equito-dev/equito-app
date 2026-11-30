// Node's SQLite behind the D1 calls the API makes, with every real migration in order. Shared by the Elysium tests.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { STOCK_TOKENS } from "../src/elysium-tokens.ts";
import type { D1Like, D1Statement } from "../src/store.ts";

export function fakeD1(): { d1: D1Like; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const m of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(m, dir), "utf8"));
  const stmt = (sql: string, params: unknown[] = []): D1Statement => ({
    bind: (...v) => stmt(sql, v),
    run: async () => db.prepare(sql).run(...(params as any[])),
    all: async <T>() => ({ results: db.prepare(sql).all(...(params as any[])) as T[] }),
    first: async <T>() => (db.prepare(sql).get(...(params as any[])) as T) ?? null,
  });
  return { db, d1: { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); return []; } } };
}

// What the collector would have stored: every listed token's DexScreener answer from the fixture ([] when it has none).
export function seedPairs(db: DatabaseSync, pairs: Record<string, unknown[]>, fetchedAt: number) {
  const insert = db.prepare("INSERT OR REPLACE INTO elysium_pairs (token, body, fetched_at) VALUES (?, ?, ?)");
  for (const t of STOCK_TOKENS) insert.run(t.address.toLowerCase(), JSON.stringify(pairs[t.address] ?? []), fetchedAt);
}
