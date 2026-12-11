'use client'

import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

import { Button } from '@/components/ui/button'

/**
 * The copyable `/committee/<token>` review link.
 *
 * The absolute origin is read on click, so the server render never guesses the
 * host and the page cannot hydrate with a different URL than it displays.
 */
export function ReviewLink({ token }: { token: string }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState(false)

  async function onCopy() {
    setError(false)
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/committee/${token}`)
      setCopied(true)
    } catch {
      setError(true)
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <code
        className="min-w-0 truncate rounded-xs border border-line bg-paper px-2 py-1 font-mono text-[10px] text-ink-600"
        title={`/committee/${token}`}
      >
        /committee/{token}
      </code>
      <Button type="button" variant="ghost" size="sm" onClick={onCopy}>
        {copied ? (
          <Check
            aria-hidden="true"
            strokeWidth={1.75}
            className="size-3.5 text-success"
          />
        ) : (
          <Copy aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        )}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      {error ? (
        <span role="alert" className="text-[11px] text-danger">
          Copy failed
        </span>
      ) : null}
    </div>
  )
}
