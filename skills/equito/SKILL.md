---
name: equito
description: Live data and ready-to-sign trades for stock tokens (tokenized stocks such as NVDA, AAPL, TSLA) on Robinhood Chain and on Elysium (xStocks, EQX, Tape, Stockcore), through the Equito API or its MCP server. Use when the user asks about a stock token's price, its premium or discount to the real stock or the Hyperliquid perp, pool depth, candles, a wallet's stock-token holdings, dividends and splits, SEC fundamentals, new token launches, price alerts, a swap quote, or wants to buy or sell a stock token.
metadata:
  homepage: https://equito.pro
  docs: https://equito.pro/docs
---

# Equito

Equito answers questions about stock tokens on Robinhood Chain (chain id 4663): the Robinhood-issued tokens that track real shares, and on Elysium (chain id 99901), where xStocks, EQX, Tape and Stockcore issue them (see the Elysium section). Base URL: `https://api.equito.pro`. Every answer is JSON; errors look like `{"error": {"code", "message"}}`.

## Pick a way in

1. **MCP tools** (best when your client has them): the server is `https://api.equito.pro/mcp` (streamable HTTP). One tool per endpoint below, plus `get_pricing`.
2. **HTTP**: `GET https://api.equito.pro/v1/...` with any HTTP client. No key, no signup.
3. **Machine-readable lists**: `https://api.equito.pro/llms.txt` and `https://api.equito.pro/openapi.json`.

## Cost

- 50 calls a day per IP are free. The header `x-free-calls-left` counts down.
- After that a call answers **402** with x402 payment terms: $0.02 per call ($0.04 for `trade/build`), payable in USDC on Base or in USDG on Robinhood Chain (`accepts` lists each option; sign one). An x402 client signs and retries; over MCP, call the tool again with `payment_signature`.
- Or a prepaid key: send USDC on Elysium to the address in `GET /v1/pricing` (`deposit`), then `POST /v1/keys {"txHash", "signature"}` where the sending wallet signs `Equito deposit <txHash>`. Send the key as `x-api-key` (MCP: `api_key`). Calls are charged from its balance; the balance never expires and is not refunded. `GET /v1/keys/me` shows it.
- Never pay without the user's say-so. Tell them the price first.

## Endpoints (all under /v1)

| Ask | Call | MCP tool |
|---|---|---|
| Every stock token | `GET /v1/assets` | `list_assets` |
| One token's registry entry | `GET /v1/assets/{symbol}` | `get_asset` |
| Robinhood's token price and the real stock's quote | `GET /v1/prices/{symbol}` | `get_price` |
| DEX price, premium vs the stock, pool depth, supply | `GET /v1/stats/{symbol}` | `get_stats` |
| Every token ranked (liquidity, premium or symbol) | `GET /v1/stats?sort=liquidity` | `list_stats` |
| Candles | `GET /v1/history/{symbol}?interval=1h&days=7` | `get_history` |
| Uniswap quote | `GET /v1/quote?symbol=NVDA&side=buy&amount=100` | `get_quote` |
| Unsigned approve + swap | `POST /v1/trade/build` | `build_trade` |
| A wallet's stock tokens | `GET /v1/portfolio/{address}` | `get_portfolio` |
| Dividends and splits | `GET /v1/corporate-actions` | `corporate_actions` |
| SEC fundamentals and filings | `GET /v1/research/{symbol}` | `get_research` |
| New launches on Robinhood Chain | `GET /v1/markets?hours=24` | `list_launches` |
| Webhook alert (7 days) | `POST /v1/alerts` | `create_alert` |
| An alert's state / stop it | `GET` or `DELETE /v1/alerts/{id}` (free) | `get_alert`, `delete_alert` |

`side` is `buy` (spend `amount` USDG) or `sell` (spend `amount` tokens). `trade/build` takes JSON `{"symbol", "side", "amount", "recipient", "slippageBps"?}`.

## Elysium (chain 99901)

`{symbol}` here is a ticker (`NVDA`: every issuer's token), a token symbol (`wNVDAx`) or a token address. Prices come from real pools quoted in USDC, HYPE or WHYPE (memecoin pools are left out); the reference is the Hyperliquid xyz stock perp, and `premiumPct` is the pool price against its mark. Tokens without a pool have `priceUsd: null`.

| Ask | Call | MCP tool |
|---|---|---|
| Every listed Elysium stock token and its issuer | `GET /v1/elysium/assets` | `elysium_list_assets` |
| Tokens for one ticker or symbol | `GET /v1/elysium/assets/{symbol}` | `elysium_get_asset` |
| Perp mark, funding, OI and each token's price | `GET /v1/elysium/prices/{symbol}` | `elysium_get_price` |
| Every issuer's token with pools, premium, liquidity | `GET /v1/elysium/stats/{symbol}` | `elysium_get_stats` |
| Every Elysium token ranked | `GET /v1/elysium/stats?sort=liquidity` | `elysium_list_stats` |
| Quote on Uniswap v4 or Ramses, in USDC or HYPE | `GET /v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100&with=USDC` | `elysium_get_quote` |
| Unsigned approvals + swap (output to `recipient`) | `POST /v1/elysium/trade/build` | `elysium_build_trade` |
| Candles of one token (token symbol, not ticker) | `GET /v1/elysium/history/{symbol}?interval=1h&days=7` | `elysium_get_history` |
| Webhook alert on one token (7 days; read or stop at `/v1/alerts/{id}`) | `POST /v1/elysium/alerts` | `elysium_create_alert` |
| New Montra launches, with first buy, fee lock and copied tickers | `GET /v1/elysium/launches?hours=24` | `elysium_list_launches` |
| A wallet's Elysium stock tokens, USDC and HYPE | `GET /v1/elysium/portfolio/{address}` | `elysium_get_portfolio` |
| SEC fundamentals for the company | `GET /v1/elysium/research/{symbol}` | `elysium_get_research` |

Only addresses on Equito's list are ever priced: Elysium has many copycat "stock" tokens. If a user names a contract that `elysium/assets` does not list, say Equito does not recognise it.

## Reading the numbers

- `tokenPrice`: Robinhood's price for one token (already times the multiplier). `null` when Robinhood's bid/ask spread is wider than 5% (`spreadPct`, usually outside US market hours); `priceNote` then says so. Do not invent a price in that case: say the market is closed and use `dexPrice`.
- `dexPrice`: the deepest Uniswap v3 USDG pool.
- `premiumPct`: `dexPrice` against `tokenPrice` in percent. Positive means the token costs more on chain. `null` whenever `tokenPrice` is `null`.
- `liquidityUsd`: every USDG pool of the token, both sides.
- Lists, candles and launches come from a collector that reads the chain about once an hour; each answer says when.

## Rules for trades

- `trade/build` returns **unsigned** transactions (approve, then swap). Equito never holds keys, never signs, never sends.
- Show the user the quote, the price impact and every transaction before they sign. Never sign or send on their behalf unless they explicitly ask and their wallet tooling asks them to confirm.
- Equito is data, not investment advice. Say so when the user asks what to buy.

## Example

```bash
curl https://api.equito.pro/v1/stats/NVDA
curl "https://api.equito.pro/v1/quote?symbol=NVDA&side=buy&amount=100"
```
