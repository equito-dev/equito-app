import { useState } from 'react'
import { ArrowRight, Check, Copy } from 'lucide-react'
import { TOKEN_ADDRESS, TOKEN_LIVE, shortAddress } from './data/token'

// The $EQUITO contract on the site. Each piece renders nothing until TOKEN_LIVE (data/token.ts).

function useCopy(text: string) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      },
      () => setCopied(false),
    )
  return { copied, copy }
}

// Hero line: "$EQUITO CA 0x1234…abcd". One click copies the full address; "Token" opens /token.
export function HeroCa() {
  const { copied, copy } = useCopy(TOKEN_ADDRESS)
  if (!TOKEN_LIVE) return null
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
      <button
        type="button"
        onClick={copy}
        title="Copy the full contract address"
        aria-label={`Copy the $EQUITO contract address ${TOKEN_ADDRESS}`}
        className="inline-flex items-center gap-2.5 rounded-lg border border-line bg-white px-3.5 py-2 font-mono text-sm hover:border-ink/30"
      >
        <span className="font-semibold">$EQUITO</span>
        <span className="text-muted">CA</span>
        <span>{shortAddress(TOKEN_ADDRESS)}</span>
        <span aria-live="polite" className="text-muted">
          {copied ? <Check size={14} aria-label="Copied" /> : <Copy size={14} aria-hidden />}
        </span>
      </button>
      <a href="/token" className="inline-flex items-center gap-1.5 text-sm font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-ink">
        Token <ArrowRight size={14} />
      </a>
    </div>
  )
}

// The full address with a Copy button.
export function CaBox() {
  const { copied, copy } = useCopy(TOKEN_ADDRESS)
  if (!TOKEN_LIVE) return null
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
      <code className="break-all font-mono text-sm">{TOKEN_ADDRESS}</code>
      <button
        type="button"
        onClick={copy}
        aria-live="polite"
        className="inline-flex w-fit shrink-0 items-center gap-2 rounded-lg bg-ink px-4 py-2 text-sm font-medium text-white hover:bg-black"
      >
        {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}
