// Every docs page: its place in the sidebar and its body. The API reference pages are built from the API's own
// endpoint catalog (api/src/discovery.ts), the same list behind openapi.json, llms.txt, the x402 listing and the MCP
// tools, so the reference cannot drift from the API. Any endpoint not placed in a reference group below still shows
// up, on a catch-all page.
import type { ReactNode } from 'react'
import { CATALOG, type Entry } from '../../../api/src/discovery.ts'
import { API_URL as API, SITE_URL as SITE } from '../../../api/src/hosts.ts'
import { BASE_NETWORK, BASE_USDC, FREE_CALLS_PER_DAY, NETWORK, USDG, callPrice } from '../../../api/src/x402.ts'
import { ELYSIUM_CHAIN_ID, ELYSIUM_USDC } from '../../../api/src/elysium-tokens.ts'
import { HOLDER_HEADER } from '../../../api/src/holder.ts'
import { TOKEN_ADDRESS, TOKEN_LIVE, useHolderPrice } from '../data/token'
import { CodeBlock } from './code-block'

const REPO = 'https://github.com/equito-dev/equito-app'
const SKILL_REPO = 'equito-dev/equito-app'

export type DocPage = { slug: string; title: string; lead: string; body: () => ReactNode; endpoints?: Entry[] }
export type DocGroup = { label: string; pages: DocPage[] }

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export function H2({ children, id }: { children: string; id?: string }) {
  return <h2 id={id ?? slugify(children)} className="mt-12 scroll-mt-24 text-2xl font-semibold tracking-tight">{children}</h2>
}
const P = ({ children }: { children: ReactNode }) => <p className="mt-4 leading-relaxed text-muted">{children}</p>
const C = ({ children }: { children: ReactNode }) => <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[13px] text-ink">{children}</code>
const A = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} className="font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink">{children}</a>
const List = ({ items }: { items: ReactNode[] }) => (
  <ul className="mt-4 space-y-2 text-muted">{items.map((it, i) => <li key={i} className="flex gap-3"><span className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-ink/40" /><span>{it}</span></li>)}</ul>
)
const Note = ({ children }: { children: ReactNode }) => (
  <div className="mt-6 rounded-xl border border-line bg-zinc-50 px-5 py-4 text-sm leading-relaxed text-muted">{children}</div>
)
const Block = ({ code, label }: { code: string; label?: string }) => <div className="mt-4"><CodeBlock code={code} label={label} /></div>

function Cards({ items }: { items: { href: string; title: string; body: string }[] }) {
  return (
    <div className="mt-6 grid gap-3 sm:grid-cols-2">
      {items.map((c) => (
        <a key={c.href} href={c.href} className="rounded-xl border border-line bg-white p-5 transition hover:border-ink/30">
          <p className="font-medium">{c.title}</p>
          <p className="mt-1 text-sm text-muted">{c.body}</p>
        </a>
      ))}
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="mt-5 overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 font-mono text-[11px] uppercase tracking-wider text-muted">
          <tr>{head.map((h) => <th key={h} className="px-4 py-2.5 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">{r.map((c, j) => <td key={j} className="px-4 py-3 text-muted">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---- API reference ----

const price = (e: Entry) => (e.units === 0 ? 'Free' : callPrice(e.units))

function example(e: Entry): string {
  const path = e.example.replace('{id}', 'al_…')
  if (e.method === 'POST' && e.path === '/elysium/trade/build') {
    return `curl -X POST ${API}/v1/elysium/trade/build \\\n  -H 'content-type: application/json' \\\n  -d '{"symbol":"wNVDAx","side":"buy","amount":"100","recipient":"0xYourWallet"}'`
  }
  if (e.method === 'POST' && e.path === '/elysium/alerts') {
    return `curl -X POST ${API}/v1/elysium/alerts \\\n  -H 'content-type: application/json' \\\n  -d '{"symbol":"wNVDAx","metric":"premium_pct","op":"above","value":1,"webhookUrl":"https://example.com/hook"}'`
  }
  return `curl${e.method === 'DELETE' ? ' -X DELETE' : ''} "${API}/v1${path}"`
}

const METHOD_TONE: Record<Entry['method'], string> = {
  GET: 'bg-emerald-50 text-up',
  POST: 'bg-sky-50 text-sky-700',
  DELETE: 'bg-rose-50 text-down',
}

export const endpointTitle = (e: Entry) => `${e.method} /v1${e.path}`

function Endpoint({ e }: { e: Entry }) {
  return (
    <section className="mt-12 border-t border-line pt-8">
      <h2 id={e.tool} className="flex scroll-mt-24 flex-wrap items-center gap-3 text-xl font-semibold">
        <span className={`rounded-md px-2 py-0.5 font-mono text-xs font-medium ${METHOD_TONE[e.method]}`}>{e.method}</span>
        <code className="font-mono text-[17px]">/v1{e.path}</code>
      </h2>
      <p className="mt-3 leading-relaxed text-muted">{e.summary}</p>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-xs text-muted">
        <span>price: {price(e)}</span>
        <span>MCP tool: {e.tool}</span>
      </div>
      {e.params && e.params.length > 0 && (
        <Table
          head={['Parameter', 'In', 'Description']}
          rows={e.params.map((p) => [<C>{p.name}</C>, `${p.in}${p.required ? ', required' : ''}`, p.description])}
        />
      )}
      <Block code={example(e)} />
    </section>
  )
}

const REFERENCE: { slug: string; title: string; lead: string; tools: string[] }[] = [
  { slug: 'api/assets', title: 'Assets and prices', lead: 'Every listed stock token on Elysium, the Hyperliquid perp it trades around, and candles.', tools: ['elysium_list_assets', 'elysium_get_asset', 'elysium_get_price', 'elysium_get_history'] },
  { slug: 'api/stats', title: 'Stats and premium', lead: 'How far each token trades from the perp mark, and how deep its pools are.', tools: ['elysium_get_stats', 'elysium_list_stats'] },
  { slug: 'api/trading', title: 'Quotes and trades', lead: 'A real Uniswap v4 or Ramses quote, then unsigned transactions your wallet signs.', tools: ['elysium_get_quote', 'elysium_build_trade'] },
  { slug: 'api/portfolio', title: 'Portfolio', lead: 'Every listed stock token a wallet holds on Elysium, valued live.', tools: ['elysium_get_portfolio'] },
  { slug: 'api/research', title: 'Research', lead: 'SEC fundamentals and filings for the company behind a token.', tools: ['elysium_get_research'] },
  { slug: 'api/launches', title: 'Launches', lead: 'New tokens launched on Montra on Elysium, with ticker reuse counts.', tools: ['elysium_list_launches'] },
  { slug: 'api/alerts', title: 'Alerts', lead: 'Signed webhooks when a metric crosses your line.', tools: ['elysium_create_alert', 'get_alert', 'delete_alert'] },
]

function referencePage(slug: string, title: string, lead: string, endpoints: Entry[]): DocPage {
  return { slug, title, lead, endpoints, body: () => <>{endpoints.map((e) => <Endpoint key={e.method + e.path} e={e} />)}</> }
}

function referencePages(): DocPage[] {
  const placed = new Set(REFERENCE.flatMap((r) => r.tools))
  const pages = REFERENCE.map((r) =>
    referencePage(r.slug, r.title, r.lead, CATALOG.filter((e) => r.tools.includes(e.tool))),
  )
  const rest = CATALOG.filter((e) => !placed.has(e.tool))
  if (rest.length) pages.push(referencePage('api/more', 'More endpoints', 'Endpoints not yet sorted into a group above.', rest))
  return pages
}

// ---- Guides ----

const MCP_JSON = `{\n  "mcpServers": {\n    "equito": { "url": "${API}/mcp" }\n  }\n}`

export const GROUPS: DocGroup[] = [
  {
    label: 'Getting started',
    pages: [
      {
        slug: '',
        title: 'Introduction',
        lead: 'Stock token data on Elysium that your AI agent can call, pay for and act on.',
        body: () => (
          <>
            <P>
              Elysium (chain {ELYSIUM_CHAIN_ID}) carries tokens that track real shares, from several issuers: xStocks, EQX, Tape and
              Stockcore. Equito lists them, reads their real pools, compares each pool price with the Hyperliquid xyz perp for the
              same stock, adds SEC EDGAR facts, and answers in one shape for an agent or a developer. An agent can look a token up,
              judge its price against the perp, research the company, and turn a trade idea into transactions that a person
              approves and signs.
            </P>
            <H2>What an agent can do</H2>
            <List items={[
              'Find every listed stock token, its issuer, contract and reference perp.',
              'Compare each pool price with the perp mark and see how deep the pools are.',
              'Read SEC fundamentals and filings for the company behind a token.',
              'Get a real Uniswap v4 or Ramses quote and the unsigned transactions for the swap.',
              'Value a wallet, watch new Montra launches and set webhook alerts.',
            ]} />
            <H2>How it fits together</H2>
            <Table
              head={['Step', 'What happens']}
              rows={[
                ['Ask', <>The agent calls a tool over <A href="/docs/mcp">MCP</A>, follows the <A href="/docs/skills">agent skill</A>, or sends plain HTTP.</>],
                ['Pay, if needed', <>{FREE_CALLS_PER_DAY} calls a day are free. After that the agent pays {callPrice()} per call with <A href="/docs/x402">x402</A> (USDC on Base or USDG on Robinhood Chain) from its own wallet, or draws it from a <A href="/docs/keys">prepaid key</A>.</>],
                ['Act', 'Trades come back unsigned. A person, or a wallet they control, checks and signs. Equito never holds keys.'],
              ]}
            />
            <H2>Next steps</H2>
            <Cards items={[
              { href: '/docs/quickstart', title: 'Quickstart', body: 'Your first call in a minute, no key.' },
              { href: '/docs/elysium', title: 'How the data works', body: 'Issuers, trusted pools and the Hyperliquid perp as reference.' },
              { href: '/docs/keys', title: 'Prepaid keys', body: 'Fund a key with USDC on Elysium instead of paying per call.' },
              { href: '/docs/mcp', title: 'Connect your agent', body: 'Claude Code, Cursor, Hermes or any MCP client.' },
              { href: '/docs/skills', title: 'Install the skill', body: 'npx skills add, for agents that read skills.' },
              { href: '/docs/api/stats', title: 'API reference', body: 'Every endpoint, parameter and price.' },
            ]} />
          </>
        ),
      },
      {
        slug: 'quickstart',
        title: 'Quickstart',
        lead: 'No key and no signup. Copy a line and run it.',
        body: () => (
          <>
            <H2>1. Read a token</H2>
            <P>The first {FREE_CALLS_PER_DAY} calls of the day from your IP are free.</P>
            <Block code={`curl ${API}/v1/elysium/stats/NVDA`} />
            <P>You get the Hyperliquid perp for NVDA and every issuer's NVDA token, deepest first. Each token has its pool price (<C>priceUsd</C>), its gap to the perp mark (<C>premiumPct</C>), its pool depth (<C>liquidityUsd</C>) and the pools themselves. <A href="/docs/numbers">What the numbers mean</A>.</P>
            <H2>2. Get a quote</H2>
            <Block code={`curl "${API}/v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100"`} />
            <P>A quote is for one token, so give its symbol (<C>wNVDAx</C>) or address. <C>side=buy</C> spends <C>amount</C> USDC (or HYPE with <C>with=HYPE</C>); <C>side=sell</C> spends <C>amount</C> tokens.</P>
            <H2>3. Build the trade</H2>
            <Block code={`curl -X POST ${API}/v1/elysium/trade/build \\\n  -H 'content-type: application/json' \\\n  -d '{"symbol":"wNVDAx","side":"buy","amount":"100","recipient":"0xYourWallet"}'`} />
            <P>The answer holds unsigned transactions, approvals first and the swap last. Check them, then sign and send them from your wallet, in order.</P>
            <H2>4. Hand it to your agent</H2>
            <P>Same calls, as tools: <A href="/docs/mcp">add the MCP server</A> or <A href="/docs/skills">install the skill</A>.</P>
          </>
        ),
      },
      {
        slug: 'elysium',
        title: 'Elysium',
        lead: `Stock tokens on Elysium (chain ${ELYSIUM_CHAIN_ID}), priced from their real pools against the Hyperliquid perp.`,
        body: () => (
          <>
            <P>
              Elysium has several issuers of stock tokens: xStocks, EQX, Tape and Stockcore. The same ticker can have a token from each.
              Equito lists them, reads their pools and compares each pool price with the Hyperliquid xyz perp for the same stock.
              Every data endpoint lives under <C>/v1/elysium</C>.
            </P>
            <H2>How to read it</H2>
            <List items={[
              <><b className="text-ink">Ticker or token.</b> <C>NVDA</C> is a ticker and covers every issuer's token. <C>wNVDAx</C> is one token's symbol. A token address works too. Quotes, trades, candles and alerts need one token, so give the symbol or address there.</>,
              <><b className="text-ink">Trusted pools only.</b> A pool counts when it is quoted in USDC, HYPE or WHYPE. Pools of a stock token against a memecoin are left out.</>,
              <><b className="text-ink">The reference is the perp.</b> The Hyperliquid xyz perp gives a mark price. <C>premiumPct</C> is the token's pool price against that mark, in percent. A token with no pool has <C>priceUsd: null</C>.</>,
              <><b className="text-ink">No copycats.</b> Only the addresses on Equito's list are ever priced. If a contract is not in <C>/v1/elysium/assets</C>, Equito does not recognise it.</>,
            ]} />
            <H2>Endpoints</H2>
            <Table
              head={['Method', 'Path', 'Answers', 'MCP tool']}
              rows={CATALOG.filter((e) => e.path.startsWith('/elysium')).map((e) => [
                <span className={`rounded-md px-2 py-0.5 font-mono text-xs font-medium ${METHOD_TONE[e.method]}`}>{e.method}</span>,
                <span className="font-mono text-xs">/v1{e.path}</span>,
                e.summary,
                <C>{e.tool}</C>,
              ])}
            />
            <P>Each call costs {callPrice()}; trade/build costs {callPrice(2)}. The first {FREE_CALLS_PER_DAY} calls a day per IP are free. Parameters and examples are in the <A href="/docs/api/assets">API reference</A>.</P>
            <H2>Examples</H2>
            <Block code={`# Every issuer's NVDA token, with pool price and premium over the perp mark\ncurl ${API}/v1/elysium/stats/NVDA\n\n# A real quote for one token: spend 100 USDC on wNVDAx\ncurl "${API}/v1/elysium/quote?symbol=wNVDAx&side=buy&amount=100"`} />
            <P>Trades come back unsigned. Check the transactions, then sign and send them from your wallet.</P>
            <Block code={`curl -X POST ${API}/v1/elysium/trade/build \\\n  -H 'content-type: application/json' \\\n  -d '{"symbol":"wNVDAx","side":"buy","amount":"100","recipient":"0xYourWallet"}'`} />
            <Note>You can also pay with a <A href="/docs/keys">prepaid key</A>: send USDC on Elysium once, then call from the balance.</Note>
          </>
        ),
      },
      {
        slug: 'x402',
        title: 'Pricing and x402',
        lead: `${FREE_CALLS_PER_DAY} free calls a day, then ${callPrice()} a call, paid by x402 or from a prepaid key.`,
        body: () => (
          <>
            <H2>Prices</H2>
            <Table head={['', 'Price', 'Note']} rows={[
              ['Free', `${FREE_CALLS_PER_DAY} calls a day per IP`, 'No key, no wallet'],
              ['Per call', callPrice(), 'x402 in USDC on Base or USDG on Robinhood Chain, or a prepaid key'],
              ['trade/build', callPrice(2), 'Unsigned transactions for one swap'],
              ['$EQUITO holders', 'Half', 'Pay from the holding wallet'],
            ]} />
            <P>Two ways to pay once the free calls are gone: x402 per call from the agent's own wallet, or a <A href="/docs/keys">prepaid key</A> funded once with USDC on Elysium.</P>
            <H2>How an agent pays with x402</H2>
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-muted">
              <li>The header <C>x-free-calls-left</C> counts down; only successful answers use a call.</li>
              <li>Past the free calls a call answers <b className="text-ink">402</b> with the terms in the body and, base64, in <C>PAYMENT-REQUIRED</C>. The <C>accepts</C> list holds one entry per option, scheme exact.</li>
              <li>The agent's x402 client picks one entry, signs it and sends the same request again with <C>PAYMENT-SIGNATURE</C>.</li>
              <li>It is charged only when the answer succeeds; the answer then carries <C>PAYMENT-RESPONSE</C> with the transaction.</li>
            </ol>
            <H2>Payment options</H2>
            <Table head={['Option', 'Network', 'Asset', 'Facilitator']} rows={[
              ['USDC on Base (listed first)', <C>{BASE_NETWORK}</C>, <span className="font-mono text-xs">{BASE_USDC}</span>, 'PayAI'],
              ['USDG on Robinhood Chain', <C>{NETWORK}</C>, <span className="font-mono text-xs">{USDG}</span>, 'Priors'],
            ]} />
            <P><C>GET /v1/pricing</C> shows which options this server offers right now, in <C>rails</C>.</P>
            <Note>Give an agent its own wallet with a small balance and a budget, and it can pay for data without asking each time. Gas for the payment is paid by the facilitator, not by the agent.</Note>
            <H2>Paid-only paths</H2>
            <P>Every endpoint also lives under <C>/v1/paid/…</C> with no free calls. x402 directories list these paths: <A href={`${API}/.well-known/x402`}>/.well-known/x402</A>.</P>
          </>
        ),
      },
      {
        slug: 'keys',
        title: 'Prepaid keys',
        lead: 'Fund a key once with USDC on Elysium. Each call is charged from its balance.',
        body: () => (
          <>
            <Note><b className="text-ink">Read this before you send anything.</b> The deposit balance never expires and is never refunded. You can only spend it on calls, until it is empty. Deposit an amount you are happy to use up.</Note>
            <P>A key has no free calls and needs no x402 client. It suits agents and scripts that sit on Elysium or have no x402 wallet. The price per call is the same as everywhere: {callPrice()}, {callPrice(2)} for trade/build, half for $EQUITO holders, on key calls too (the key's owner wallet is the one checked).</P>
            <H2>1. Deposit</H2>
            <P>Ask the API where to send the USDC:</P>
            <Block code={`curl ${API}/v1/pricing`} />
            <P>The <C>deposit</C> object holds the network (<C>eip155:{ELYSIUM_CHAIN_ID}</C>), the USDC contract (<C>{ELYSIUM_USDC}</C>, 6 decimals) and the address to send to in <C>sendTo</C>. Send USDC on Elysium from a plain wallet (not a smart contract wallet) and keep the transaction hash. Anything else you send there is not credited.</P>
            <H2>2. Claim your key</H2>
            <P>Sign the text <C>Equito deposit &lt;txHash&gt;</C>, with the hash in lowercase, using <C>personal_sign</C> from the wallet that sent the USDC. Then post the hash and the signature:</P>
            <Block code={`curl -X POST ${API}/v1/keys \\\n  -H 'content-type: application/json' \\\n  -d '{"txHash":"0x…","signature":"0x…"}'`} />
            <P>The first deposit from a wallet answers 201 with a key, <C>eq_</C> and 64 hex characters. <b className="text-ink">It is shown once.</b> Save it. A second deposit from the same wallet tops up the same key: it answers 200 with the note "Added to this wallet's existing key." and no new key. Each transaction is credited once.</P>
            <H2>3. Use it</H2>
            <P>Send the key as the header <C>x-api-key</C>. Over MCP, pass it as the argument <C>api_key</C>.</P>
            <Block code={`curl -H 'x-api-key: eq_…' ${API}/v1/elysium/stats/NVDA`} />
            <P>When the balance cannot cover a call, the answer is 402 with the code <C>balance_low</C>. A call that fails is not charged.</P>
            <H2>4. Check the balance</H2>
            <P>Every answer carries <C>x-balance-usd</C>, what is left after that call. <C>GET /v1/keys/me</C> reads it without a charge, with the owner wallet, the total deposited and the number of calls.</P>
            <Block code={`curl -H 'x-api-key: eq_…' ${API}/v1/keys/me`} />
            <H2>Lost key</H2>
            <P>Sign the text <C>Equito new key &lt;timestamp&gt;</C> with the depositing wallet. The timestamp is the current time in unix milliseconds and must be within 10 minutes. Each timestamp works once.</P>
            <Block code={`curl -X POST ${API}/v1/keys/rotate \\\n  -H 'content-type: application/json' \\\n  -d '{"timestamp":1767225600000,"signature":"0x…"}'`} />
            <P>The answer holds a new key, shown once. The old key stops working and the balance stays. The timestamp above is an example; sign the current time.</P>
            <H2>Endpoints</H2>
            <Table head={['Method', 'Path', 'Does', 'Price']} rows={[
              ['GET', <C>/v1/pricing</C>, 'Shows the deposit address and the payment options', 'Free'],
              ['POST', <C>/v1/keys</C>, 'Credits a deposit, returns the key on the first one', 'Free'],
              ['GET', <C>/v1/keys/me</C>, 'Reads the balance', 'Free'],
              ['POST', <C>/v1/keys/rotate</C>, 'Replaces a lost key', 'Free'],
            ]} />
          </>
        ),
      },
    ],
  },
  {
    label: 'For AI agents',
    pages: [
      {
        slug: 'agents',
        title: 'Agents overview',
        lead: 'Pick the way in that your agent already speaks.',
        body: () => (
          <>
            <Table head={['Your agent', 'Use', 'Setup']} rows={[
              ['Claude Code, Cursor', <A href="/docs/mcp">MCP server</A>, 'One command or one JSON block'],
              ['Hermes Agent', <A href="/docs/hermes">MCP + skill</A>, 'config.yaml and one install'],
              ['Any agent that reads skills', <A href="/docs/skills">Agent skill</A>, <C>npx skills add {SKILL_REPO}</C>],
              ['Your own code', <A href="/docs/sdk">TypeScript SDK</A>, <C>npm install equito</C>],
              ['Anything that speaks HTTP', <A href="/docs/discovery">llms.txt, OpenAPI</A>, 'Nothing'],
            ]} />
            <H2>The agent loop</H2>
            <List items={[
              <><b className="text-ink">Discover</b>: the agent finds the tools in llms.txt, openapi.json, the agent card or the MCP tool list.</>,
              <><b className="text-ink">Call</b>: one tool per endpoint, the same answers as HTTP.</>,
              <><b className="text-ink">Pay</b>: past the free calls, x402 from the agent's own wallet or a <A href="/docs/keys">prepaid key</A>, {callPrice()} a call.</>,
              <><b className="text-ink">Act</b>: a trade comes back unsigned, for a person to check and sign.</>,
            ]} />
            <H2>What Equito never does</H2>
            <List items={['Hold keys or funds.', 'Sign or send a transaction.', 'Give investment advice. The data says what is, not what to buy.']} />
          </>
        ),
      },
      {
        slug: 'mcp',
        title: 'MCP server',
        lead: 'A remote MCP server with one tool per endpoint.',
        body: () => (
          <>
            <P>Server URL, streamable HTTP, no key: <C>{API}/mcp</C></P>
            <H2>Claude Code</H2>
            <Block code={`claude mcp add --transport http equito ${API}/mcp`} />
            <H2>Cursor</H2>
            <P>Add to <C>.cursor/mcp.json</C> in the project, or <C>~/.cursor/mcp.json</C> for every project:</P>
            <Block label="json" code={MCP_JSON} />
            <H2>Hermes Agent</H2>
            <P>See <A href="/docs/hermes">Hermes Agent</A>.</P>
            <H2>Any other client</H2>
            <P>Most clients take the same block:</P>
            <Block label="json" code={MCP_JSON} />
            <H2>Tools</H2>
            <Table head={['Tool', 'Endpoint', 'Price']} rows={CATALOG.map((e) => [<C>{e.tool}</C>, <span className="font-mono text-xs">{endpointTitle(e)}</span>, price(e)]).concat([[<C>get_pricing</C>, <span className="font-mono text-xs">GET /v1/pricing</span>, 'Free']])} />
            <H2>Paying over MCP</H2>
            <P>Past the free calls a tool answers with the x402 terms. Sign one option from <C>accepts</C> and call the same tool again with <C>payment_signature</C>. Or pass a <A href="/docs/keys">prepaid key</A> as <C>api_key</C>; calls with a key are charged from its balance and skip the free tier.</P>
          </>
        ),
      },
      {
        slug: 'skills',
        title: 'Agent skill',
        lead: 'A short instruction file your agent reads whenever stock tokens come up.',
        body: () => (
          <>
            <P>
              The skill tells an agent which Equito call answers which question, what each number means, what calls cost, and that
              trades come back unsigned for a person to sign. It lives in the repo at <A href={`${REPO}/blob/main/skills/equito/SKILL.md`}>skills/equito/SKILL.md</A> and
              follows the open Agent Skills format, so skills.sh, Claude Code, Cursor, Codex and Hermes all read it.
            </P>
            <H2>Install with skills.sh</H2>
            <Block code={`npx skills add ${SKILL_REPO}`} />
            <P>For every project instead of this one, and for chosen agents:</P>
            <Block code={`npx skills add ${SKILL_REPO} --skill equito -g -a claude-code -a cursor -a codex`} />
            <Table head={['Agent', 'Flag']} rows={[
              ['Claude Code', <C>-a claude-code</C>],
              ['Cursor', <C>-a cursor</C>],
              ['Codex', <C>-a codex</C>],
              ['Hermes Agent', <C>-a hermes-agent</C>],
            ]} />
            <Note>The skills.sh CLI needs Node 22.20 or newer. <C>-g</C> installs into your home folder; without it the skill goes into the current project.</Note>
            <H2>Read it first</H2>
            <P>The same file is served at <A href={`${SITE}/SKILL.md`}>{SITE}/SKILL.md</A>.</P>
          </>
        ),
      },
      {
        slug: 'hermes',
        title: 'Hermes Agent',
        lead: "Give Nous Research's Hermes Agent the Equito tools and the skill that explains them.",
        body: () => (
          <>
            <H2>1. Install Hermes</H2>
            <Block code="curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash" />
            <H2>2. Add the MCP server</H2>
            <P>In <C>~/.hermes/config.yaml</C>:</P>
            <Block label="yaml" code={`mcp_servers:\n  equito:\n    url: "${API}/mcp"`} />
            <H2>3. Add the skill</H2>
            <Block code={`npx skills add ${SKILL_REPO} --skill equito -g -a hermes-agent`} />
            <P>Or straight from the site:</P>
            <Block code={`hermes skills install ${SITE}/SKILL.md`} />
            <H2>4. Ask</H2>
            <P>Try: “Which NVDA token on Elysium trades closest to the perp right now, and how deep are its pools?” Hermes calls <C>elysium_get_stats</C> and explains the answer.</P>
          </>
        ),
      },
      {
        slug: 'discovery',
        title: 'llms.txt and OpenAPI',
        lead: 'Machine-readable descriptions for agents that read before they call.',
        body: () => (
          <>
            <Table head={['File', 'For']} rows={[
              [<A href={`${API}/llms.txt`}>/llms.txt</A>, 'Language models: every endpoint in plain text with its price.'],
              [<A href={`${API}/openapi.json`}>/openapi.json</A>, 'Code generators, x402scan and other directories.'],
              [<A href={`${API}/.well-known/agent.json`}>/.well-known/agent.json</A>, 'A2A agent card.'],
              [<A href={`${API}/.well-known/x402`}>/.well-known/x402</A>, 'x402 listing of the paid paths.'],
              [<A href={`${API}/status`}>/status</A>, 'Live health of the data sources.'],
            ]} />
          </>
        ),
      },
    ],
  },
  {
    label: 'Developers',
    pages: [
      {
        slug: 'sdk',
        title: 'TypeScript SDK',
        lead: 'No dependencies. Node 18+, browsers, Deno, Bun and Workers.',
        body: () => (
          <>
            <Block label="shell" code="npm install equito" />
            <P>
              The package is <A href="https://www.npmjs.com/package/equito">equito on npm</A>, source in <A href={`${REPO}/tree/main/sdk`}>sdk/</A>.
              It calls the same API as HTTP and MCP, so the answers match.
            </P>
            <Block label="ts" code={`import { Equito } from "equito";

const eq = new Equito({
  // optional: sign x402 payments with your own wallet once the free calls are used
  pay: async (requirements) => signWithMyWallet(requirements),
  network: "eip155:8453", // which offer to sign: USDC on Base (default: the first offer)
  // or skip x402 and spend a prepaid key: apiKey: "eq_..."
});

const nvda = await eq.elysium.stats("NVDA"); // every issuer's NVDA token: priceUsd, premiumPct, liquidityUsd
const quote = await eq.elysium.quote({ symbol: "wNVDAx", side: "buy", amount: 100 });
const trade = await eq.elysium.buildTrade({ symbol: "wNVDAx", side: "buy", amount: 100, recipient: "0xYourWallet" });
// trade.transactions: unsigned. Check them, then sign and send from your wallet, in order.`} />
            <H2>Methods</H2>
            <Table head={['Method', 'Endpoint']} rows={[
              ['elysium.assets() · elysium.asset(query)', '/v1/elysium/assets'],
              ['elysium.price(query)', '/v1/elysium/prices/{query}'],
              ['elysium.stats(query) · elysium.stats({ sort })', '/v1/elysium/stats'],
              ['elysium.history(symbol, { interval, days })', '/v1/elysium/history/{symbol}'],
              ['elysium.quote({ symbol, side, amount, with })', '/v1/elysium/quote'],
              ['elysium.buildTrade({ …, recipient, with, slippageBps })', '/v1/elysium/trade/build'],
              ['elysium.portfolio(address)', '/v1/elysium/portfolio/{address}'],
              ['elysium.research(query, { filings })', '/v1/elysium/research/{query}'],
              ['elysium.launches({ hours, limit })', '/v1/elysium/launches'],
              ['elysium.createAlert(…)', '/v1/elysium/alerts'],
              ['alert(id) · deleteAlert(id)', '/v1/alerts/{id}'],
              ['pricing()', '/v1/pricing'],
              ['claimKey({ txHash, signature }) · rotateKey({ timestamp, signature }) · keyInfo()', '/v1/keys'],
            ].map(([m, e]) => [<C>{m}</C>, <span className="font-mono text-xs">{e}</span>])} />
            <P>Errors throw <C>EquitoError</C> with <C>status</C>, <C>code</C> and, on 402, the payment terms.</P>
            <Note>Version 0.2.0 removed the Robinhood Chain data methods (<C>eq.stats</C>, <C>eq.quote</C>, <C>eq.buildTrade</C> and the rest) because the API no longer serves that data. The same calls live under <C>eq.elysium</C>.</Note>
          </>
        ),
      },
    ],
  },
  { label: 'API reference', pages: referencePages() },
  {
    label: 'Reference',
    pages: [
      {
        slug: 'numbers',
        title: 'What the numbers mean',
        lead: 'Where each figure comes from, and when it can mislead.',
        body: () => (
          <Table head={['Field', 'Meaning']} rows={[
            [<C>perp.mark</C>, 'The mark price of the Hyperliquid xyz perp for the same stock, read live. It is the reference every issuer trades around.'],
            [<C>priceUsd</C>, "The token's price in its deepest trusted pool. A pool counts only when the stock token is the base, the DEX is a named one (Uniswap, Ramses) and the quote is USDC, HYPE or WHYPE. null when the token has no such pool, or its pools could not be read."],
            [<C>premiumPct</C>, 'priceUsd against the perp mark, in percent. Positive means the token costs more than the perp. null when either price is missing.'],
            [<C>liquidityUsd</C>, "Every trusted pool of the token added together."],
            [<C>volume24hUsd</C>, 'Trading volume over the last 24 hours, added over the same trusted pools.'],
            [<C>unavailable</C>, 'Sources that could not be read this time, for example hyperliquid or pools:wNVDAx. Their fields come back null.'],
            ['Pools, candles, launches', 'From a collector that runs about every 15 minutes, sometimes later. Pool answers older than 3 hours are not served as current prices.'],
          ]} />
        ),
      },
      {
        slug: 'token',
        title: '$EQUITO',
        lead: 'The Equito token on Elysium: its one contract address and what holding it does.',
        body: () => <TokenDoc />,
      },
    ],
  },
]

// The holder price shows only while the API charges holders less (GET /v1/pricing): nothing is announced before it is on.
function TokenDoc() {
  const holder = useHolderPrice()
  if (!TOKEN_LIVE) {
    return <Note>The token has not launched yet. It launches on Montra on Elysium. Until then no contract is official; anything claiming to be $EQUITO is not ours.</Note>
  }
  return (
    <>
      <P>Contract on Elysium: <C>{TOKEN_ADDRESS}</C>. This is the only Equito token. Links to check it are on <A href="/token">/token</A>.</P>
      {holder ? (
        <P>
          Wallets holding {holder.minTokens} $EQUITO pay {holder.discountPct}% less for every paid call. The balance is read live on each call, and the
          payment must come from that wallet: send <C>{HOLDER_HEADER}: &lt;address&gt;</C> and pay from it.
        </P>
      ) : (
        <P>Nothing is switched on for holders right now.</P>
      )}
    </>
  )
}

export const PAGES: (DocPage & { group: string })[] = GROUPS.flatMap((g) => g.pages.map((p) => ({ ...p, group: g.label })))
export const docHref = (slug: string) => (slug ? `/docs/${slug}` : '/docs')
// The tab title, set by the page in the browser and written into each page's own HTML at build (vite.config.ts).
export const docTitle = (p: { title: string }) => `${p.title} · Equito docs`
