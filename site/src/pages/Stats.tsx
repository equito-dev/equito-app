// /stats: the Elysium stock token market at a glance, from GET /public/elysium-overview (free, cached 5 minutes).
import { useEffect, useState } from 'react'
import { ELYSIUM_EXPLORER } from '../../../api/src/elysium-tokens.ts'
import { API_BASE } from '../data/board'
import { ago, pct, timeUtc, tone, usd, usdShort } from '../lib/format'

type Pool = {
  symbol: string
  ticker: string
  name: string | null
  issuer: string | null
  priceUsd: number // the deepest trusted pool
  perpMark: number | null // the Hyperliquid perp it is compared with
  premiumPct: number | null
  liquidityUsd: number | null
}
type Overview = {
  updatedAt: string | null
  totals: { tokens: number; tokensWithPool: number; issuersWithPool: number; liquidityUsd: number; medianPremiumPct: number | null; premiumPools: number; launches24h: number }
  pools: Pool[]
  newestLaunches: { token: string; symbol: string | null; name: string | null; quoteSymbol: string | null; createdAt: string }[]
  note: string
}

function useOverview() {
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; data: Overview | null }>({ status: 'loading', data: null })
  useEffect(() => {
    let alive = true
    fetch(API_BASE + '/public/elysium-overview')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: Overview) => alive && setState({ status: 'ready', data }))
      .catch(() => alive && setState({ status: 'error', data: null }))
    return () => {
      alive = false
    }
  }, [])
  return state
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-6">
      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{label}</p>
      <p className="num mt-3 text-3xl font-semibold tracking-tight">{value}</p>
      {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
    </div>
  )
}

function PoolTable({ pools }: { pools: Pool[] }) {
  const th = 'px-5 py-3 font-mono text-[11px] font-normal uppercase tracking-[0.14em] text-muted'
  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-white">
      <table className="num w-full min-w-[640px] text-sm">
        <thead className="border-b border-line bg-[#fafafa] text-left">
          <tr>
            <th className={th}>Token</th>
            <th className={th}>Issuer</th>
            <th className={`${th} text-right`}>Pool price</th>
            <th className={`${th} text-right`}>Perp</th>
            <th className={`${th} text-right`}>Premium</th>
            <th className={`${th} text-right`}>Depth</th>
          </tr>
        </thead>
        <tbody>
          {pools.map((p) => (
            <tr key={p.symbol} className="border-b border-line/70 last:border-0">
              <td className="px-5 py-3">
                <span className="font-semibold">{p.symbol}</span>
                <span className="ml-2 text-muted">{p.name ?? p.ticker}</span>
              </td>
              <td className="px-5 py-3 text-muted">{p.issuer ?? '—'}</td>
              <td className="px-5 py-3 text-right">{usd(p.priceUsd)}</td>
              <td className="px-5 py-3 text-right text-muted">{p.perpMark === null ? '—' : usd(p.perpMark)}</td>
              <td className={`px-5 py-3 text-right ${p.premiumPct === null ? 'text-muted' : tone(p.premiumPct)}`}>{p.premiumPct === null ? '—' : pct(p.premiumPct)}</td>
              <td className="px-5 py-3 text-right text-muted">{p.liquidityUsd === null ? '—' : usdShort(p.liquidityUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function StatsPage() {
  const { status, data } = useOverview()
  return (
    <main className="mx-auto max-w-7xl px-4 py-20 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Stats</p>
          <h1 className="mt-4 max-w-3xl text-5xl font-semibold leading-[1.02] tracking-[-0.04em] sm:text-6xl">The stock token market on Elysium.</h1>
          <p className="mt-5 max-w-xl text-lg text-muted">Every stock token with a pool, how deep it is and how far it trades from the stock's Hyperliquid perp. Read about every hour.</p>
        </div>
        {data?.updatedAt && (
          <span className="flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1 font-mono text-[11px] uppercase tracking-wider text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-up" /> Updated {timeUtc(data.updatedAt)}
          </span>
        )}
      </div>

      {status !== 'ready' || !data ? (
        <p className="mt-16 rounded-2xl border border-line bg-white px-6 py-10 text-center text-muted">
          {status === 'loading' ? 'Loading the market…' : 'The market numbers could not be loaded right now.'}
        </p>
      ) : (
        <>
          <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="Stock tokens" value={String(data.totals.tokens)} sub={`${data.totals.tokensWithPool} with a priced pool, from ${data.totals.issuersWithPool} issuers`} />
            <Kpi label="On-chain liquidity" value={usdShort(data.totals.liquidityUsd)} sub="every trusted pool, both sides" />
            <Kpi
              label="Median premium"
              value={data.totals.medianPremiumPct === null ? '—' : pct(data.totals.medianPremiumPct)}
              sub={`over the perp, ${data.totals.premiumPools} pools with $1K+ depth`}
            />
            <Kpi label="Montra launches" value={data.totals.launches24h.toLocaleString('en-US')} sub="in the last 24 hours" />
          </div>

          <div className="mt-10">
            <PoolTable pools={data.pools} />
          </div>
          <p className="mt-4 text-xs text-muted">{data.note} Data, not investment advice.</p>

          {data.newestLaunches.length > 0 && (
            <div className="mt-14">
              <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Newest Montra launches</p>
              <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {data.newestLaunches.map((l) => (
                  <a key={l.token} href={`${ELYSIUM_EXPLORER}/token/${l.token}`} className="rounded-2xl border border-line bg-white p-5 hover:border-ink/25">
                    <p className="font-semibold">{l.symbol ?? 'Unnamed'}</p>
                    <p className="truncate text-sm text-muted">{l.name ?? l.token}</p>
                    <p className="mt-3 font-mono text-xs text-muted">
                      {ago(l.createdAt)}
                      {l.quoteSymbol && ` · paired with ${l.quoteSymbol}`}
                    </p>
                  </a>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </main>
  )
}
