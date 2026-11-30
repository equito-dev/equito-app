# Equito

Stock token data for AI agents and developers on Elysium (chain 99901). Equito covers the tokens xStocks, EQX, Tape
and Stockcore issue to track real shares and ETFs. It reads their real pools, compares them with the stock's
Hyperliquid perp, and answers in one JSON shape over HTTP, MCP, an agent skill or the SDK.

- Site and docs: https://equito.pro · https://equito.pro/docs
- API: https://api.equito.pro (`/llms.txt`, `/openapi.json`, `/.well-known/agent.json`)
- MCP server: https://api.equito.pro/mcp
- SDK: `npm install equito` ([sdk/README.md](sdk/README.md))
- Agent skill: [skills/equito/SKILL.md](skills/equito/SKILL.md)

## What it answers

| Ask | Call |
|---|---|
| Every listed token and its issuer | `GET /v1/elysium/assets` |
| Pool price, premium over the perp, depth | `GET /v1/elysium/stats/NVDA` |
| Perp mark, funding, open interest | `GET /v1/elysium/prices/NVDA` |
| Candles | `GET /v1/elysium/history/wNVDAx?interval=1h&days=7` |
| Quote on Uniswap v4 or Ramses | `GET /v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100` |
| Unsigned approvals + swap | `POST /v1/elysium/trade/build` |
| A wallet's stock tokens | `GET /v1/elysium/portfolio/{address}` |
| SEC fundamentals and filings | `GET /v1/elysium/research/NVDA` |
| New Montra launches | `GET /v1/elysium/launches?hours=24` |
| Webhook alerts | `POST /v1/elysium/alerts` |

Only token addresses on Equito's list are priced, so copycat contracts never show up. Equito never holds keys and
never signs or sends a transaction: trades come back unsigned.

Robinhood Chain data was switched off on 2026-11-30. Those old paths answer 410 `robinhood_retired`.

## Pricing

50 calls a day per IP are free. After that a call costs $0.02 ($0.04 for `trade/build`), paid over x402 in USDC on
Base or USDG on Robinhood Chain, or from a prepaid key funded with USDC on Elysium. `GET /v1/pricing` has the live
terms.

## Token

$EQUITO launched on Montra, on Elysium (chain 99901). This is its one contract address:

```
0x03f0dff6d10f59106c6d1f85f359398ca5821fdd
```

- Elysium explorer: https://elysium.kinetiq.xyz/token/0x03f0dff6d10f59106c6d1f85f359398ca5821fdd
- DexScreener: https://dexscreener.com/elysium/0x03f0dff6d10f59106c6d1f85f359398ca5821fdd
- Montra: https://montramarkets.xyz/token/0x03f0dff6d10f59106c6d1f85f359398ca5821fdd

The same address is on https://equito.pro/token. Any other address is not $EQUITO.

Wallets holding at least 3,000,000 $EQUITO pay half for paid calls: send `x-holder: <your address>` and pay from that
same address.

## Repository

| Folder | What |
|---|---|
| `api/` | The Cloudflare Worker behind api.equito.pro, its D1 migrations and the GitHub Actions collector |
| `site/` | equito.pro (Vite + React, Cloudflare Pages) |
| `sdk/` | The `equito` npm package |
| `skills/equito/` | The agent skill (skills.sh, Hermes) |

Checks, per folder:

```bash
cd api && npm ci && npm run typecheck && npm test
cd sdk && npm ci && npm run typecheck && npm test
cd site && npm ci && npm test && npm run build
```

Data, not investment advice.
