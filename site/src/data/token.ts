// $EQUITO, the one setting for launch day (Montra, on Elysium). While TOKEN_ADDRESS is empty nothing shows a contract:
// no hero CA, no /token page, no nav link, no CA in the static facts. vite.config.ts reads the TOKEN_ADDRESS line as
// text, so keep it on one line in this exact shape.
import { useEffect, useState } from 'react'
import { API_URL } from '../../../api/src/hosts.ts'
import { ELYSIUM_EXPLORER } from '../../../api/src/elysium-tokens.ts'

export const TOKEN_ADDRESS: string = '0x03f0dff6d10f59106c6d1f85f359398ca5821fdd'
// Read on chain at launch (2026-12-01): decimals() = 18.
export const TOKEN_DECIMALS = 18

export const TOKEN_LIVE = /^0x[0-9a-fA-F]{40}$/.test(TOKEN_ADDRESS)

// "0x8e04…681f": people match the last four characters against the explorer.
export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

// No GeckoTerminal: it has no Elysium network (checked 2026-11-30).
export const tokenLinks = (a: string): [string, string][] => [
  ['Elysium explorer', `${ELYSIUM_EXPLORER}/token/${a}`],
  ['DexScreener', `https://dexscreener.com/elysium/${a}`],
  ['Montra', `https://montramarkets.xyz/token/${a}`],
]

// The holder price, as the API reports it on GET /v1/pricing (free, not metered). The site only says holders pay
// less while the API really charges them less, for this token: no utility is announced before it is switched on.
export type HolderPrice = { minTokens: string; discountPct: number } | null

export function holderPriceFrom(body: unknown, token: string, decimals: number): HolderPrice {
  const h = (body as { holder?: { token?: unknown; minBalance?: unknown; discountPct?: unknown } | null } | null)?.holder
  if (!h || typeof h.token !== 'string' || typeof h.minBalance !== 'string' || typeof h.discountPct !== 'number') return null
  if (!/^0x[0-9a-fA-F]{40}$/.test(token) || h.token.toLowerCase() !== token.toLowerCase() || !/^\d+$/.test(h.minBalance)) return null
  const whole = BigInt(h.minBalance) / 10n ** BigInt(decimals)
  return { minTokens: whole.toLocaleString('en-US'), discountPct: h.discountPct }
}

let pricing: Promise<HolderPrice> | null = null

export function useHolderPrice(): HolderPrice {
  const [price, setPrice] = useState<HolderPrice>(null)
  useEffect(() => {
    if (!TOKEN_LIVE) return
    let alive = true
    pricing ??= fetch(API_URL + '/v1/pricing')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => holderPriceFrom(b, TOKEN_ADDRESS, TOKEN_DECIMALS))
      .catch(() => null)
    pricing.then((p) => alive && setPrice(p))
    return () => {
      alive = false
    }
  }, [])
  return price
}
