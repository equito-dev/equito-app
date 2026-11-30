import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Bot, Check, Coins, Copy, FileText, Gauge, KeyRound, LineChart, Repeat, Wallet, Zap } from 'lucide-react'
import { TOKEN_LIVE, useHolderPrice, type HolderPrice } from './data/token'
import { useBoard, type Board, type BoardToken } from './data/board'
import { StatsPage } from './pages/Stats'
import { DocsPage } from './pages/Docs'
import { TokenPage } from './pages/Token'
import { HeroCa } from './token-bits'
import { API_URL as API, SITE_URL as SITE } from '../../api/src/hosts.ts'
import { FREE_CALLS_PER_DAY, callPrice } from '../../api/src/x402.ts'

const DOCS = '/docs'
const REPO = 'https://github.com/equito-dev/equito-app'
const X_URL = 'https://x.com/equitopro'

// Official marks from Simple Icons (public/logos), shown as icon-only links with a label for screen readers.
const SOCIALS = [
  { name: 'GitHub', href: REPO, logo: '/logos/github.svg' },
  { name: 'X', href: X_URL, logo: '/logos/x.svg' },
]

// Pages, picked by path: / (home), /stats, /token (once the token is live), /docs and /docs/*; anything else is the
// not-found page. Each known route
// has its own HTML file in dist (vite.config.ts); every other path gets dist/404.html with a real 404 status.
export default function App() {
  const board = useBoard()
  const path = typeof window === 'undefined' ? '/' : window.location.pathname.replace(/\/+$/, '') || '/'
  const docs = path === '/docs' || path.startsWith('/docs/')
  const page = pageFor(path, docs)
  useScrollToHash(page === null, board.status !== 'loading')
  return (
    <div className="min-h-screen bg-paper">
      <Nav home={page === null} />
      {!docs && <TickerTape board={board} />}
      {page ?? (
        <>
          <Hero />
          <Markets board={board} />
          <CodeSection />
          <Agents />
          <Products />
          <Pricing />
          <Token />
          <Closing />
        </>
      )}
      <Footer />
    </div>
  )
}

// null means the home page.
function pageFor(path: string, docs: boolean) {
  if (path === '/') return null
  if (path === '/stats') return <StatsPage />
  if (path === '/token' && TOKEN_LIVE) return <TokenPage />
  if (docs) return <DocsPage slug={path.slice('/docs/'.length)} />
  return <NotFound />
}

// A link such as equito.pro/#pricing: the browser looks for #pricing before React has drawn it, finds nothing and
// stays at the top. Scroll once the page is drawn, and once more after the markets table has loaded (it grows by a
// dozen rows and pushes every section below it down), unless the visitor has scrolled in between.
function useScrollToHash(home: boolean, boardSettled: boolean) {
  const placedAt = useRef<number | null>(null)
  useEffect(() => {
    if (!home || !window.location.hash) return
    const target = document.getElementById(window.location.hash.slice(1))
    if (!target) return
    if (placedAt.current !== null && Math.abs(window.scrollY - placedAt.current) > 2) return
    target.scrollIntoView()
    placedAt.current = window.scrollY
  }, [home, boardSettled])
}

function NotFound() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-32 sm:px-8">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// 404</p>
      <h1 className="mt-4 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">Page not found</h1>
      <p className="mt-4 text-lg text-muted">
        Nothing lives at this address. Try the <a href="/" className="font-medium text-ink underline underline-offset-4">home page</a>, the{' '}
        <a href={DOCS} className="font-medium text-ink underline underline-offset-4">docs</a> or the{' '}
        <a href="/stats" className="font-medium text-ink underline underline-offset-4">market stats</a>.
      </p>
    </main>
  )
}

function Nav({ home }: { home: boolean }) {
  const at = (hash: string) => (home ? hash : '/' + hash)
  return (
    <header className="sticky top-0 z-20 bg-paper/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-8">
        <a href="/" className="font-mono text-[15px] font-medium tracking-[0.22em]">EQUITO</a>
        <nav className="hidden items-center gap-8 text-sm text-muted md:flex">
          <a href={at('#api')} className="hover:text-ink">API</a>
          <a href={at('#products')} className="hover:text-ink">Products</a>
          <a href={at('#pricing')} className="hover:text-ink">Pricing</a>
          <a href={DOCS} className="hover:text-ink">Docs</a>
          <a href="/stats" className="hover:text-ink">Stats</a>
          {TOKEN_LIVE && <a href="/token" className="hover:text-ink">Token</a>}
        </nav>
        <div className="flex items-center gap-1">
          {SOCIALS.map((s) => (
            <a
              key={s.name}
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              className="grid h-9 w-9 place-items-center rounded-lg opacity-70 hover:bg-ink/5 hover:opacity-100 focus-visible:opacity-100"
            >
              <img src={s.logo} alt="" width={18} height={18} className="h-[18px] w-[18px]" />
              <span className="sr-only">Equito on {s.name}</span>
            </a>
          ))}
          <a href={DOCS} className="ml-2 inline-flex items-center gap-2 rounded-lg bg-ink px-4 py-2 text-sm font-medium text-white hover:bg-black">
            Get started <ArrowRight size={15} />
          </a>
        </div>
      </div>
    </header>
  )
}

const pct = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : 'text-muted')
const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function TickerTape({ board }: { board: Board }) {
  const items = [...board.tokens, ...board.tokens]
  return (
    <div className="h-9 overflow-hidden bg-ink text-white">
      {items.length > 0 && (
        <div className="ticker flex w-max gap-10 py-2.5 font-mono text-xs">
          {items.map((m, i) => (
            <span key={i} className="num flex items-center gap-2 whitespace-nowrap">
              <span className="font-medium tracking-wider">{m.symbol}</span>
              <span className="text-zinc-300">{usd(m.priceUsd)}</span>
              {m.changePct !== null && <span className={m.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{pct(m.changePct)}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

const usdShort = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : usd(n))
const timeUtc = (iso: string) => new Date(iso).toISOString().slice(11, 16) + ' UTC'

function Spark({ data, up }: { data: number[]; up: boolean }) {
  const min = Math.min(...data)
  const max = Math.max(...data)
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${28 - ((v - min) / (max - min || 1)) * 24 - 2}`).join(' ')
  return (
    <svg viewBox="0 0 100 28" className="h-7 w-24" preserveAspectRatio="none" aria-hidden>
      <polyline points={pts} fill="none" stroke={up ? 'var(--color-up)' : 'var(--color-down)'} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function Markets({ board }: { board: Board }) {
  return (
    <section className="mx-auto max-w-7xl px-4 py-24 sm:px-8">
      <div className="relative flex min-h-[300px] flex-col justify-between gap-6 overflow-hidden rounded-3xl bg-[#f1f2f3] p-8 sm:p-12">
        <img
          src="/media/panel-markets.webp"
          alt=""
          style={{ maskImage: PANEL_FADE, WebkitMaskImage: PANEL_FADE }}
          className="pointer-events-none absolute inset-y-0 right-0 h-full w-full object-cover object-right opacity-30 md:w-[62%] md:opacity-100"
        />
        <div className="relative">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Markets</p>
          <h2 className="mt-4 max-w-xl text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
            The pool price, the perp price, and the gap between them.
          </h2>
        </div>
        {board.status === 'ready' && board.updatedAt && (
          <span className="relative flex w-fit items-center gap-2 rounded-full border border-line bg-white px-3 py-1 font-mono text-[11px] uppercase tracking-wider text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-up" /> Live · updated {timeUtc(board.updatedAt)}
          </span>
        )}
      </div>
      <div className="mt-12 overflow-x-auto rounded-2xl border border-line bg-white">
        <table className="num w-full min-w-[720px] text-sm">
          <thead>
            <tr className="border-b border-line bg-[#fafafa] text-left font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              <th className="px-6 py-4 font-normal">Token</th>
              <th className="px-6 py-4 text-right font-normal">Price</th>
              <th className="px-6 py-4 text-right font-normal">Day</th>
              <th className="px-6 py-4 text-right font-normal">Premium vs perp</th>
              <th className="px-6 py-4 text-right font-normal">Pool depth</th>
              <th className="px-6 py-4 text-right font-normal">Last day</th>
            </tr>
          </thead>
          <tbody>
            {board.tokens.map((m: BoardToken) => (
              <tr key={m.symbol} className="border-b border-line/70 last:border-0 hover:bg-[#fafafa]">
                <td className="px-6 py-4">
                  <span className="font-semibold">{m.symbol}</span>
                  <span className="ml-3 inline-block max-w-[280px] truncate align-bottom text-muted">{m.issuer ? `${m.ticker} · ${m.issuer}` : m.name}</span>
                </td>
                <td className="px-6 py-4 text-right font-medium">{usd(m.priceUsd)}</td>
                <td className={`px-6 py-4 text-right ${m.changePct === null ? 'text-muted' : tone(m.changePct)}`}>{m.changePct === null ? '—' : pct(m.changePct)}</td>
                <td className="px-6 py-4 text-right text-muted">{m.premiumPct === null ? '—' : pct(m.premiumPct)}</td>
                <td className="px-6 py-4 text-right text-muted">{m.liquidityUsd === null ? '—' : usdShort(m.liquidityUsd)}</td>
                <td className="px-6 py-4">
                  <div className="flex justify-end">{m.spark.length > 1 && <Spark data={m.spark} up={(m.changePct ?? 0) >= 0} />}</div>
                </td>
              </tr>
            ))}
            {board.status !== 'ready' && (
              <tr>
                <td colSpan={6} className="px-6 py-10 text-center text-muted">
                  {board.status === 'loading' ? 'Loading live prices…' : 'Live prices could not be loaded right now.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-xs text-muted">
        Price: the token's deepest pool on Elysium quoted in USDC, HYPE or WHYPE. Premium: that price against the stock's Hyperliquid perp. Pool depth: every one of those pools, both sides. Only tokens from the listed issuers, so copycats never show up. Data, not investment advice.
      </p>
    </section>
  )
}

const FADE = 'linear-gradient(to right, transparent, black 28%, black 90%, transparent), linear-gradient(to bottom, transparent, black 8%, black 92%, transparent)'
// White on the left (headline), easing into the Flow image's own gray (#f3f3f3) on the right.
const HERO_BG = 'linear-gradient(90deg, #ffffff 0%, #ffffff 25%, #f3f3f3 62%, #f3f3f3 100%)'

function Hero() {
  return (
    <section className="relative overflow-hidden" style={{ background: HERO_BG }}>
      <img
        src="/media/hero-candles.webp"
        alt=""
        style={{ maskImage: FADE, WebkitMaskImage: FADE, maskComposite: 'intersect', WebkitMaskComposite: 'source-in' }}
        className="pointer-events-none absolute right-0 top-[5%] h-[90%] w-auto max-w-none opacity-20 lg:right-[2%] lg:opacity-100 2xl:right-[6%]"
      />
      {/* Hero melts into the white page below. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-white" />
      <div className="relative mx-auto max-w-7xl px-4 pb-16 pt-20 sm:px-8 md:pb-24 md:pt-28">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
          Stock token data for AI agents · Elysium
        </p>
        <h1 className="mt-6 max-w-3xl text-5xl font-semibold leading-[0.98] tracking-[-0.045em] sm:text-7xl xl:text-[80px]">
          Every stock token.
          <br className="hidden sm:block" /> One call from your agent.
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
          Your AI agent looks up any stock token on Elysium, weighs its pool price against the stock's perp, reads the SEC
          filings and builds the trade. You sign. <span className="text-ink">MCP, an agent skill or plain HTTP, {callPrice()} a call over x402 or a prepaid key.</span>
        </p>
        <HeroCa />
        <div className="mt-9 flex flex-wrap gap-3">
          <a href="/docs/agents" className="inline-flex items-center gap-2 rounded-lg bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-black">
            Connect your agent <ArrowRight size={15} />
          </a>
          <a href="#api" className="rounded-lg border border-line bg-white px-5 py-3 text-sm font-medium hover:border-ink/30">
            Try a free call
          </a>
        </div>
        <div className="mt-14 grid max-w-2xl gap-6 sm:grid-cols-3">
          <Feature icon={<Bot size={16} />} title="Speaks agent" sub="MCP, skills.sh, Hermes" />
          <Feature icon={<Wallet size={16} />} title="Pays its own way" sub={`${FREE_CALLS_PER_DAY} free, then ${callPrice()} via x402`} />
          <Feature icon={<KeyRound size={16} />} title="Never holds keys" sub="You sign every trade" />
        </div>
      </div>
    </section>
  )
}

function Feature({ icon, title, sub }: { icon: React.ReactNode; title: string; sub: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white">{icon}</span>
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm text-muted">{sub}</p>
      </div>
    </div>
  )
}

const SAMPLES: Record<string, string> = {
  MCP: `# Claude Code
claude mcp add --transport http equito ${API}/mcp

# Cursor and most other clients: .cursor/mcp.json
{
  "mcpServers": {
    "equito": { "url": "${API}/mcp" }
  }
}`,
  'Agent skill': `# skills.sh: Claude Code, Cursor, Codex, Hermes and more
npx skills add equito-dev/equito-app

# Your agent now knows which call answers which question,
# what each number means, and that trades come back unsigned.`,
  Hermes: `# ~/.hermes/config.yaml
mcp_servers:
  equito:
    url: "${API}/mcp"

# then add the skill
hermes skills install ${SITE}/SKILL.md`,
  cURL: `# Free: ${FREE_CALLS_PER_DAY} calls a day per IP, no key
curl ${API}/v1/elysium/stats/NVDA

# Real quote on Uniswap v4 or Ramses: spend 100 USDC on wNVDAx
curl "${API}/v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100"

# Unsigned approvals + swap. You sign it, we never do.
curl -X POST ${API}/v1/elysium/trade/build \\
  -H 'content-type: application/json' \\
  -d '{"symbol":"wNVDAx","side":"buy","amount":"100","recipient":"0x..."}'`,
  x402: `// Past the free calls the API answers 402 with the price.
// Any x402 client pays ${callPrice()} in USDC on Base (or USDG on Robinhood Chain) and retries.
const res = await fetchWithPayment("${API}/v1/elysium/stats/NVDA")
const stats = await res.json()

stats.perp.mark              // the stock's Hyperliquid perp
stats.tokens[0].priceUsd     // the deepest NVDA token's pool price
stats.tokens[0].premiumPct   // how far it trades from the perp`,
}

function CodeSection() {
  const tabs = Object.keys(SAMPLES)
  const [tab, setTab] = useState(tabs[0])
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(SAMPLES[tab]).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <section id="api" className="mx-auto grid max-w-7xl gap-12 px-4 py-24 sm:px-8 lg:grid-cols-[1fr_1.25fr] lg:items-center">
      <div>
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Plug in</p>
        <h2 className="mt-4 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
          Price it. Research it.
          <br />
          Trade it.
        </h2>
        <p className="mt-5 max-w-md text-lg leading-relaxed text-muted">
          One server covers the whole job, from the token list to a swap your wallet only has to sign. Every endpoint is
          also an MCP tool, so an agent gets the same answers a developer gets with cURL.
        </p>
        <ul className="mt-8 space-y-3 text-sm">
          {['Tokens from xStocks, EQX, Tape and Stockcore, copycats left out', 'Prices from the Uniswap v4 and Ramses pools on chain', 'Filings and fundamentals from SEC EDGAR'].map((t) => (
            <li key={t} className="flex items-center gap-3">
              <Check size={16} className="text-ink" /> {t}
            </li>
          ))}
        </ul>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-[#0c0c0e] text-[13px] text-zinc-200 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between border-b border-white/10 px-4">
          <div className="flex">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`border-b-2 px-3 py-3 font-mono text-xs ${t === tab ? 'border-white text-white' : 'border-transparent text-zinc-500 hover:text-zinc-300'}`}
              >
                {t}
              </button>
            ))}
          </div>
          <button onClick={copy} className="flex items-center gap-1.5 font-mono text-xs text-zinc-400 hover:text-white">
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre className="overflow-x-auto p-5 font-mono leading-relaxed">
          <code>{SAMPLES[tab]}</code>
        </pre>
      </div>
    </section>
  )
}

const AGENT_LOOP = [
  { step: '01', name: 'Discover', body: 'llms.txt, OpenAPI, an agent card and the MCP tool list tell the agent what it can ask.' },
  { step: '02', name: 'Call', body: 'Prices, premium, pool depth, filings, portfolios and launches, one tool per question.' },
  { step: '03', name: 'Pay', body: `Past ${FREE_CALLS_PER_DAY} free calls the agent pays ${callPrice()} a call from its own wallet over x402, or from a prepaid key. No account.` },
  { step: '04', name: 'Act', body: 'A quote, then an unsigned approve and swap. A person checks it and signs. We never hold keys.' },
]

const WORKS_WITH = [
  { name: 'Claude Code', logo: '/logos/claude.svg', href: '/docs/mcp' },
  { name: 'Cursor', logo: '/logos/cursor.svg', href: '/docs/mcp' },
  { name: 'Hermes Agent', logo: '/logos/hermes-agent.png', href: '/docs/hermes' },
  { name: 'skills.sh', logo: '/logos/skills-sh.png', href: '/docs/skills' },
]

function Agents() {
  return (
    <section id="agents" className="mx-auto max-w-7xl px-4 py-24 sm:px-8">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Built for agents</p>
      <h2 className="mt-4 max-w-3xl text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
        An agent can find it, use it and pay for it, without a person filling in a form.
      </h2>
      <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {AGENT_LOOP.map((s) => (
          <div key={s.step} className="rounded-2xl border border-line bg-white p-7">
            <p className="font-mono text-xs text-muted">{s.step}</p>
            <h3 className="mt-6 text-lg font-semibold">{s.name}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{s.body}</p>
          </div>
        ))}
      </div>
      <div className="mt-10 flex flex-col gap-5 rounded-2xl border border-line bg-white p-7 md:flex-row md:items-center md:justify-between">
        <p className="text-sm text-muted">Works with the agents people use today</p>
        <ul className="flex flex-wrap items-center gap-x-8 gap-y-4">
          {WORKS_WITH.map((w) => (
            <li key={w.name}>
              <a href={w.href} className="flex items-center gap-2.5 text-sm font-medium hover:opacity-70">
                <img src={w.logo} alt="" width={22} height={22} className="h-[22px] w-[22px] rounded-[5px] object-contain" />
                {w.name}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

const PRODUCTS = [
  { icon: <LineChart size={18} />, name: 'Market data', body: 'Every listed stock token from xStocks, EQX, Tape and Stockcore, with its issuer, contract and reference perp. Live perp prices and candles.', paths: 'elysium/ assets · prices · history' },
  { icon: <Gauge size={18} />, name: 'Stats', body: 'Pool price, liquidity and the premium of each token over the Hyperliquid perp in one answer, plus new Montra launches.', paths: 'elysium/ stats · launches' },
  { icon: <FileText size={18} />, name: 'Research', body: 'SEC filings and fundamentals for the company behind each token.', paths: 'elysium/ research' },
  { icon: <Repeat size={18} />, name: 'Trade', body: 'A real Uniswap v4 or Ramses quote, then the unsigned approvals and swap. We never hold keys or send anything.', paths: 'elysium/ quote · trade/build' },
  { icon: <Coins size={18} />, name: 'Portfolio', body: 'Every listed stock token a wallet holds on Elysium, valued at the live price.', paths: 'elysium/ portfolio/:address' },
  { icon: <Bot size={18} />, name: 'Alerts', body: "A webhook when a token's price, premium, perp mark or liquidity crosses the line you set.", paths: 'elysium/ alerts' },
]

function Products() {
  return (
    <section id="products" className="bg-paper">
      <div className="mx-auto max-w-7xl px-4 py-24 sm:px-8">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Products</p>
        <h2 className="mt-4 max-w-2xl text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
          Everything an app or an agent needs to work with stock tokens.
        </h2>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PRODUCTS.map((p) => (
            <div key={p.name} className="rounded-2xl border border-line bg-white p-7 transition hover:border-ink/25">
              <span className="grid h-10 w-10 place-items-center rounded-lg border border-line">{p.icon}</span>
              <h3 className="mt-6 text-lg font-semibold">{p.name}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{p.body}</p>
              <p className="mt-6 font-mono text-xs text-muted">{p.paths}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function Pricing() {
  const holder = useHolderPrice()
  const rows = [
    ['Free', `${FREE_CALLS_PER_DAY} calls a day per IP`, 'No key, no wallet'],
    ['Per call', callPrice(), 'x402 in USDC or USDG, or a prepaid key'],
    ['trade/build', callPrice(2), 'Unsigned approvals + swap'],
  ]
  return (
    <section id="pricing" className="mx-auto max-w-7xl px-4 py-24 sm:px-8">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Pricing</p>
      <h2 className="mt-4 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">Pay per call. Nothing else.</h2>
      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {rows.map(([name, price, note]) => (
          <div key={name} className="rounded-2xl border border-line bg-white p-7">
            <p className="font-mono text-xs uppercase tracking-[0.14em] text-muted">{name}</p>
            <p className="num mt-4 text-4xl font-semibold tracking-tight">{price}</p>
            <p className="mt-2 text-sm text-muted">{note}</p>
          </div>
        ))}
      </div>
      {holder && (
        <p className="mt-6 text-sm text-muted">
          Holders of {holder.minTokens} $EQUITO or more pay {holder.discountPct}% less on every paid call.
        </p>
      )}
    </section>
  )
}

// Fades a panel image into the panel on its left edge, so text on the left stays clean.
const PANEL_FADE = 'linear-gradient(to right, transparent, black 35%)'

// The $EQUITO panel. Before launch: where the contract will appear. After: the contract, and the holder price only
// while the API really charges holders less (GET /v1/pricing), so no utility is announced before it is switched on.
function tokenPanelText(holder: HolderPrice): { title: string; body: string } {
  if (holder) {
    return {
      title: `Hold it, and every paid call costs ${holder.discountPct}% less.`,
      body: `Wallets holding ${holder.minTokens} $EQUITO pay ${holder.discountPct}% less for every paid API call, checked live on each call.`,
    }
  }
  if (TOKEN_LIVE) {
    return { title: 'The Equito token, on Elysium.', body: 'The contract on this site is the only Equito token. Any other address is not us.' }
  }
  return {
    title: '$EQUITO launches on Montra, on Elysium.',
    body: 'Its contract address will show here, in the hero and on its own page. Until then no token is official.',
  }
}

function Token() {
  const { title, body } = tokenPanelText(useHolderPrice())
  return (
    <section className="mx-auto max-w-7xl px-4 pb-24 sm:px-8">
      <div className="relative grid min-h-[340px] overflow-hidden rounded-3xl bg-[#f1f2f3] md:grid-cols-2">
        <div className="relative z-10 flex flex-col justify-center p-8 sm:p-12">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// $EQUITO</p>
          <h2 className="mt-4 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">{title}</h2>
          <p className="mt-4 max-w-md text-muted">{body}</p>
          {TOKEN_LIVE && (
            <a href="/token" className="mt-7 inline-flex w-fit items-center gap-2 rounded-lg bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-black">
              Contract and links <ArrowRight size={15} />
            </a>
          )}
        </div>
        <img
          src="/media/panel-token.webp"
          alt=""
          style={{ maskImage: PANEL_FADE, WebkitMaskImage: PANEL_FADE }}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-25 md:static md:opacity-100"
        />
      </div>
    </section>
  )
}

function Closing() {
  return (
    <section className="mx-auto max-w-7xl px-4 pb-24 sm:px-8">
      <div className="relative overflow-hidden rounded-3xl bg-[#eef0f1]">
        <img src="/media/panel-closing.webp" alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-50 md:opacity-100" />
        <div className="relative flex min-h-[320px] flex-col justify-between gap-8 p-8 sm:p-12 md:flex-row md:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// Start</p>
            <h2 className="mt-4 max-w-xl text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">Stock tokens, readable by any agent.</h2>
          </div>
          <div className="flex flex-col items-start gap-3 md:items-end">
            <div className="flex gap-3">
              <a href={DOCS} className="inline-flex items-center gap-2 rounded-lg bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-black">
                Start building <ArrowRight size={15} />
              </a>
              <a href={REPO} className="rounded-lg border border-line bg-white px-5 py-3 text-sm font-medium hover:border-ink/30">
                GitHub
              </a>
            </div>
            <span className="font-mono text-xs text-muted">{FREE_CALLS_PER_DAY} free calls a day · no key</span>
          </div>
        </div>
      </div>
    </section>
  )
}

function Footer() {
  return (
    <footer>
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-10 text-sm text-muted sm:px-8 md:flex-row md:justify-between">
        <span className="font-mono tracking-[0.18em] text-ink">EQUITO</span>
        <span>Data on Elysium. Not investment advice. We never hold keys or execute trades.</span>
      </div>
    </footer>
  )
}
