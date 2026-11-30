// node collector/run.ts   (from equito/api; GitHub Actions runs it on a schedule)
// Environment:
//   INGEST_KEY        required, the same value as the Worker secret INGEST_KEY
//   API_BASE          optional, default https://api.equito.pro
//   ELYSIUM_RPC_URLS  optional, private Elysium nodes comma separated; the public Elysium node is always last
// Locally it also reads the owner's global ~/.config/tech-coin/secrets.env. Node URLs carry API keys, so nothing here
// ever prints them.
import { homedir } from "node:os";
import { join } from "node:path";
import { collectElysium } from "./elysium.ts";

try {
  process.loadEnvFile(join(homedir(), ".config", "tech-coin", "secrets.env"));
} catch {
  // not on this machine (GitHub Actions uses repository secrets)
}

const ingestKey = process.env.INGEST_KEY;
if (!ingestKey) {
  console.error("Missing INGEST_KEY (GitHub repository secret, same value as the Worker secret).");
  process.exit(2);
}

const result = await collectElysium({
  fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
  rpcUrls: (process.env.ELYSIUM_RPC_URLS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  apiBase: process.env.API_BASE || "https://api.equito.pro",
  ingestKey,
});

// Any failed step makes the run fail, so GitHub shows it red.
if (result.errors.length > 0) process.exit(1);
