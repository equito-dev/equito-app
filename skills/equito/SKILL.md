---
name: equito
description: Live data and ready-to-sign trades for stock tokens (tokenized stocks such as NVDA, TSLA, SPY) on Elysium, chain 99901, issued by xStocks, EQX, Tape and Stockcore, through the Equito API or its MCP server. Use when the user asks about a stock token's price, its premium or discount to the stock's Hyperliquid perp, pool depth, candles, a wallet's stock-token holdings, SEC fundamentals, new Montra launches, price alerts, a swap quote, or wants to buy or sell a stock token.
metadata:
  homepage: https://equito.pro
  docs: https://equito.pro/docs
---

# Equito

Equito answers questions about stock tokens on Elysium (chain id 99901): the tokens xStocks, EQX, Tape and Stockcore issue to track real shares and ETFs. Base URL: `https://api.equito.pro`. Every answer is JSON; errors look like `{"error": {"code", "message"}}`.

## Pick a way in

1. **MCP tools** (best when your client has them): the server is `https://api.equito.pro/mcp` (streamable HTTP). One tool per endpoint below, plus `get_pricing`.
2. **HTTP**: `GET https://api.equito.pro/v1/elysium/...` with any HTTP client. No key, no signup.
3. **Machine-readable lists**: `https://api.equito.pro/llms.txt` and `https://api.equito.pro/openapi.json`.

## Cost

- 50 calls a day per IP are free. The header `x-free-calls-left` counts down.
- After that a call answers **402** with x402 payment terms: $0.02 per call ($0.04 for `trade/build`), payable in USDC on Base or in USDG on Robinhood Chain (`accepts` lists each option; sign one). An x402 client signs and retries; over MCP, call the tool again with `payment_signature`.
- Or a prepaid key: send USDC on Elysium to the address in `GET /v1/pricing` (`deposit`), then `POST /v1/keys {"txHash", "signature"}` where the sending wallet signs `Equito deposit <txHash>`. Send the key as `x-api-key` (MCP: `api_key`). Calls are charged from its balance; the balance never expires and is not refunded. `GET /v1/keys/me` shows it.
- Never pay without the user's say-so. Tell them the price first.

## Endpoints (all under /v1/elysium)

`{symbol}` is a ticker (`NVDA`: every issuer's token), a token symbol (`wNVDAx`) or a token address, unless the row says otherwise.

| Ask | Call | MCP tool |
|---|---|---|
| Every listed stock token and its issuer | `GET /v1/elysium/assets` | `elysium_list_assets` |
| Tokens for one ticker or symbol | `GET /v1/elysium/assets/{symbol}` | `elysium_get_asset` |
| Perp mark, funding, open interest and each token's price | `GET /v1/elysium/prices/{symbol}` | `elysium_get_price` |
| Every issuer's token with pools, premium, liquidity | `GET /v1/elysium/stats/{symbol}` | `elysium_get_stats` |
| Every token ranked (liquidity, premium or symbol) | `GET /v1/elysium/stats?sort=liquidity` | `elysium_list_stats` |
| Quote on Uniswap v4 or Ramses, paid in USDC or HYPE | `GET /v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100&with=USDC` | `elysium_get_quote` |
| Unsigned approvals + swap (output to `recipient`) | `POST /v1/elysium/trade/build` | `elysium_build_trade` |
| Candles of one token (token symbol, not ticker) | `GET /v1/elysium/history/{symbol}?interval=1h&days=7` | `elysium_get_history` |
| A wallet's stock tokens, USDC and HYPE | `GET /v1/elysium/portfolio/{address}` | `elysium_get_portfolio` |
| SEC fundamentals and filings for the company | `GET /v1/elysium/research/{symbol}` | `elysium_get_research` |
| New Montra launches, with first buy, fee lock and copied tickers | `GET /v1/elysium/launches?hours=24` | `elysium_list_launches` |
| Webhook alert on one token (7 days, token symbol only) | `POST /v1/elysium/alerts` | `elysium_create_alert` |
| An alert's state / stop it | `GET` or `DELETE /v1/alerts/{id}` (free) | `get_alert`, `delete_alert` |

- `side` is `buy` (spend `amount` of `with`: USDC by default, or HYPE) or `sell` (spend `amount` tokens).
- `quote` and `trade/build` need one token: a token symbol (`wNVDAx`) or address, or a ticker with a single issuer. A ticker with several (`NVDA`) answers 400 `pick_token` and names them.
- `trade/build` takes JSON `{"symbol", "side", "amount", "recipient", "with"?, "slippageBps"?}`.
- Alert metrics: `price_usd`, `perp_mark`, `premium_pct`, `liquidity_usd`.

Only addresses on Equito's list are ever priced: Elysium has many copycat "stock" tokens. If a user names a contract that `elysium/assets` does not list, say Equito does not recognise it.

## Reading the numbers

- `perp.mark`: the Hyperliquid xyz perp for the stock (`xyz:NVDA`), the reference price.
- `priceUsd`: the token's deepest trusted pool, quoted in USDC, HYPE or WHYPE. `null` when the token has no pool.
- `premiumPct`: `priceUsd` against the perp mark, in percent. Positive means the token costs more on chain. `null` when either side is missing.
- `liquidityUsd`: every trusted pool of the token, both sides.
- `unavailable`: sources that could not be read for this answer. Say so instead of guessing.
- Pools, history, alerts and launches come from a collector that runs about once an hour; pool prices older than 3 hours are not served. Each answer says when it was read.

## Rules for trades

- `trade/build` returns **unsigned** transactions (approvals, then the swap). Equito never holds keys, never signs, never sends.
- Show the user the quote, the price impact and every transaction before they sign. Never sign or send on their behalf unless they explicitly ask and their wallet tooling asks them to confirm.
- Equito is data, not investment advice. Say so when the user asks what to buy.

## Robinhood Chain

Equito stopped serving Robinhood Chain data on 2026-11-30. The old paths (`/v1/stats`, `/v1/quote` and the rest) answer 410 `robinhood_retired`. Use the Elysium calls above.

## Example

```bash
curl https://api.equito.pro/v1/elysium/stats/NVDA
curl "https://api.equito.pro/v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100"
```
