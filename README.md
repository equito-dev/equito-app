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

$EQUITO has not launched yet. It will launch on Montra on Elysium. Until its contract address appears here and on
https://equito.pro, no token is official.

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
