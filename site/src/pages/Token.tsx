// /token: the only $EQUITO contract address, where to check it and what holding it does. Routed only while TOKEN_LIVE
// (App.tsx); before launch /token is the not-found page. Holder lines come from GET /v1/pricing, never from this file.
import type { ReactNode } from 'react'
import { ELYSIUM_CHAIN_ID } from '../../../api/src/elysium-tokens.ts'
import { HOLDER_HEADER } from '../../../api/src/holder.ts'
import { TOKEN_ADDRESS, tokenLinks, useHolderPrice } from '../data/token'
import { CaBox } from '../token-bits'

export function TokenPage() {
  const holder = useHolderPrice()
  return (
    <main className="mx-auto max-w-7xl px-4 py-20 sm:px-8">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">// $EQUITO</p>
      <h1 className="mt-4 max-w-3xl text-5xl font-semibold leading-[1.02] tracking-[-0.04em] sm:text-6xl">The Equito token.</h1>
      <p className="mt-5 max-w-xl text-lg text-muted">
        This page holds the only contract address Equito uses. Any other address is not us.
      </p>

      <div className="mt-14 grid gap-x-16 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <Block title="Contract">
          <CaBox />
          <p className="mt-4">Elysium (chain {ELYSIUM_CHAIN_ID}), launched on Montra.</p>
          <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-2">
            {tokenLinks(TOKEN_ADDRESS).map(([name, href]) => (
              <li key={name}>
                <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink">
                  {name} ↗
                </a>
              </li>
            ))}
          </ul>
        </Block>

        <Block title="What holding does">
          {holder ? (
            <>
              <p>
                Hold at least <strong className="text-ink">{holder.minTokens} $EQUITO</strong> in one wallet and every paid API call costs{' '}
                {holder.discountPct}% less. The balance is read live on each call.
              </p>
              <p className="mt-4">
                Send <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[13px] text-ink">{HOLDER_HEADER}: &lt;your address&gt;</code> with the
                call and pay from that same wallet. Details in the <a href="/docs/token" className="font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink">docs</a>.
              </p>
            </>
          ) : (
            <p>Nothing is switched on for holders right now. When something is, it shows here first.</p>
          )}
        </Block>

        <Block title="What it is not">
          <p>
            Not a share of Equito and not a claim on any money. Equito never asks for a seed phrase or a private key, never asks you
            to approve a token, and does not message first.
          </p>
        </Block>
      </div>
    </main>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h2 className="border-t border-line pt-5 text-2xl font-semibold tracking-tight lg:pb-10">{title}</h2>
      <div className="min-w-0 max-w-2xl pb-10 pt-3 leading-relaxed text-muted lg:border-t lg:border-line lg:pt-6">{children}</div>
    </>
  )
}
