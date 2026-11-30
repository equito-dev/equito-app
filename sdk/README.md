# equito

Stock token data on Elysium (chain 99901) in one small client. Covers the xStocks, EQX, Tape and Stockcore tokens:
prices from their real pools, the premium over the Hyperliquid perp, pool depth, candles, wallet portfolios, SEC
research, Montra launches, webhook alerts, real quotes and unsigned trades. No dependencies. Node 18+, browsers,
Deno, Bun, Workers.

```bash
npm install equito
```

## Quick start

```ts
import { Equito } from "equito";

const eq = new Equito();

const nvda = await eq.elysium.stats("NVDA");
// the Hyperliquid perp, then every NVDA token (wNVDAx, EQNVDA, eNVDA, ...) by liquidity:
// priceUsd, premiumPct over the perp mark, liquidityUsd, volume24hUsd, pools

const quote = await eq.elysium.quote({ symbol: "wNVDAx", side: "buy", amount: "100" });
// spend 100 USDC: amountOut, price, priceImpactPct, the pool and its hook contract

const trade = await eq.elysium.buildTrade({ symbol: "wNVDAx", side: "buy", amount: "100", recipient: "0xYourWallet" });
// trade.transactions: unsigned. Sign and send them yourself, in order.
```

A query is a ticker (`NVDA`, every issuer), a token symbol (`wNVDAx`, case kept) or a token address. Calls that act
on one token (`history`, `quote`, `buildTrade`, `createAlert`) take its exact symbol.

## Methods

| Method | What it returns |
|---|---|
| `elysium.assets()`, `elysium.asset(query)` | Every listed token with its issuer, address, decimals and perp market |
| `elysium.price(query)` | The Hyperliquid perp (mark, funding, open interest) and each token's pool price and premium |
| `elysium.stats(query)` | One ticker or token live, with its real pools |
| `elysium.stats({ sort })` | Every token in one list, sorted by liquidity, premium or symbol |
| `elysium.history(symbol, { interval, days })` | 1h / 4h / 1d candles for one token, with the perp close |
| `elysium.quote({ symbol, side, amount, with })` | A real Uniswap v4 / Ramses quote, paid in USDC (default) or HYPE |
| `elysium.buildTrade({ symbol, side, amount, recipient, with, slippageBps })` | Unsigned, deadline-bound transactions (2 calls) |
| `elysium.portfolio(address)` | Every listed token a wallet holds, valued live, plus USDC and HYPE |
| `elysium.research(query)` | SEC EDGAR: revenue, income, EPS, filings |
| `elysium.launches({ hours, limit })` | New Montra launches, with reused-ticker counts |
| `elysium.createAlert(...)`, `alert(id)`, `deleteAlert(id)` | 7-day webhook alerts |
| `pricing()` | Price, free calls, payment rails, deposit address |
| `claimKey(...)`, `rotateKey(...)`, `keyInfo()` | Prepaid key: claim from a deposit, replace, balance |

Errors are `EquitoError` with the API's `status` and `code`. `eq.last.freeCallsLeft` tells how many free calls are
left today.

## Paying

50 calls a day per IP are free. After that each call costs $0.02 in USDC on Base or USDG on Robinhood Chain over x402
($0.04 for
`buildTrade`). Hand the client a `pay` function and it signs and retries once for you:

```ts
const eq = new Equito({
  pay: async (requirements) => {
    // Sign an x402 v2 "exact" payment for `requirements` with your own wallet
    // (any x402 client library does this) and return the base64 PAYMENT-SIGNATURE payload.
    return signWithMyWallet(requirements);
  },
});
```

A 402 lists every way to pay. USDC on Base (`eip155:8453`) comes first and is what the client signs by default.
To pay with USDG on Robinhood Chain, say so with `network` (a list works too, tried in order):

```ts
const eq = new Equito({ pay, network: "eip155:4663" });
```

Robinhood Chain is only a payment network. The data all comes from Elysium.

For full control pass `choose(accepts)` and return the offer you want. If none of your networks is offered, the call
throws `EquitoError` with code `no_supported_offer` and nothing is paid. `requirements.amount` is in base units of
`requirements.asset`, whichever token that is.

Without `pay`, a paid call throws `EquitoError` with `status: 402` and the terms in `paymentRequired`.
Equito never sees, holds or asks for your keys.

### Prepaid key

No signer needed. Send USDC on Elysium to the `deposit.sendTo` address from `pricing()`, sign
`depositMessage(txHash)` with the wallet that sent it, and claim the key. Key calls are free to make and are charged
from the balance. The balance never expires and is not refunded.

```ts
import { Equito, depositMessage } from "equito";

const info = await new Equito().pricing(); // info.deposit.sendTo
const signature = await wallet.signMessage({ message: depositMessage(txHash) });
const { key } = await new Equito().claimKey({ txHash, signature }); // shown once, save it

const eq = new Equito({ apiKey: key });
await eq.keyInfo(); // { balanceUsd, calls, ... }; eq.last.balanceUsd after every call
```

A later deposit from the same wallet adds to the same key. Lost it? Sign `rotateMessage(Date.now())` and call
`rotateKey({ timestamp, signature })`. The timestamp is unix milliseconds, within 10 minutes of now, and each one
works once. The old key stops working. The client never logs your key.

## Alerts

An alert watches one token for 7 days. Metrics: `price_usd`, `perp_mark`, `premium_pct`, `liquidity_usd`.

```ts
const { alert, webhookSecret } = await eq.elysium.createAlert({
  symbol: "wNVDAx", metric: "premium_pct", op: "above", value: 1, webhookUrl: "https://example.com/hooks/equito",
});
// keep alert.id and webhookSecret: both are shown only once

await eq.alert(alert.id);       // met, lastValue, fired, ...
await eq.deleteAlert(alert.id); // stop it early
```

Each webhook carries `equito-signature: t=<unix>,v1=<hex>`. Check it with the raw body:

```ts
import { verifyWebhook } from "equito";
const ok = await verifyWebhook(rawBody, request.headers.get("equito-signature")!, webhookSecret);
```

## Changes in 0.2.0

The Robinhood Chain data methods are gone from the top-level class: `assets`, `asset`, `price`, `stats`, `history`,
`quote`, `buildTrade`, `portfolio`, `corporateActions`, `research`, `markets` and `createAlert`. The API stopped
serving Robinhood Chain data, so those calls would only answer 410. Use the same calls under `eq.elysium`.
Payment, prepaid keys, `alert(id)`, `deleteAlert(id)`, `pricing()` and `verifyWebhook` did not change.

## Links

Docs: https://equito.pro/docs · API: https://api.equito.pro · MCP: https://api.equito.pro/mcp ·
OpenAPI: https://api.equito.pro/openapi.json · llms.txt: https://api.equito.pro/llms.txt

Data, not investment advice.
