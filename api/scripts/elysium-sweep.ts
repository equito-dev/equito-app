// Live sweep of every listed Elysium stock token: pool price, liquidity, premium vs the Hyperliquid xyz perp.
// Run before shipping any change to the token list or the pool filter: node scripts/elysium-sweep.ts
import { allStocks } from "../src/elysium.ts";
import { ElysiumPools, dexscreenerPairs } from "../src/elysium-pools.ts";
import { Hyperliquid } from "../src/hyperliquid.ts";

const all = await allStocks({ hl: new Hyperliquid(fetch), pools: new ElysiumPools({ source: dexscreenerPairs(fetch) }) });
const fmt = (n: number | null, d = 2) => (n === null ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: d }));
const tokens = all.flatMap((v) => v.tokens);
let liq = 0;
let vol = 0;
for (const v of all) {
  console.log(`${v.ticker.padEnd(7)} perp ${v.perp ? fmt(v.perp.mark) : "-"}`);
  for (const t of v.tokens) {
    liq += t.liquidityUsd ?? 0;
    vol += t.volume24hUsd ?? 0;
    const prem = t.premiumPct === null ? "-" : t.premiumPct.toFixed(2) + "%";
    console.log(
      `  ${t.symbol.padEnd(9)} ${t.issuer.padEnd(9)} price ${fmt(t.priceUsd).padStart(9)}  prem ${prem.padStart(7)}` +
        `  liq $${fmt(t.liquidityUsd, 0).padStart(7)}  vol $${fmt(t.volume24hUsd, 0).padStart(6)}  pools ${t.pools?.length ?? "-"}`,
    );
  }
}
console.log(`\n${tokens.length} tokens, ${all.length} tickers, liquidity $${fmt(liq, 0)}, volume $${fmt(vol, 0)}/24h`);
const unavailable = [...new Set(all.flatMap((v) => v.unavailable))];
console.log(unavailable.length ? `UNAVAILABLE: ${unavailable.join(", ")}` : "all sources read");
const noPerp = tokens.filter((t) => t.perp && !all.find((x) => x.ticker === t.ticker)?.perp);
if (noPerp.length) console.log(`PERP MISSING on Hyperliquid: ${noPerp.map((t) => t.perp).join(", ")}`);
const wild = tokens.filter((t) => t.premiumPct !== null && Math.abs(t.premiumPct) > 10);
if (wild.length) console.log(`PREMIUM OVER 10%: ${wild.map((t) => `${t.symbol} ${t.premiumPct}%`).join(", ")}`);
