'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { RotateCcw } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { appDisplayName } from '@/lib/branding'

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-paper px-6 py-16">
      <div className="w-full max-w-md" role="alert">
        <p className="text-stamp text-danger">Something went wrong</p>
        <h1 className="mt-4 font-display text-3xl leading-tight text-ink">
          The record could not be loaded.
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-500">
          No data has been changed. Try the request again; if it keeps failing,
          quote the reference below to your office.
        </p>

        {error.digest ? (
          <p className="mt-4 font-mono text-[11px] text-ink-400">
            Reference: {error.digest}
          </p>
        ) : null}

        <div className="mt-8 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="md" onClick={reset}>
            <RotateCcw aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Try again
          </Button>
          <Link
            href="/dashboard"
            className={buttonVariants({ variant: 'outline', size: 'md' })}
          >
            Back to dashboard
          </Link>
        </div>

        <CircuitRule className="mt-12" />
        <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-300">
          {appDisplayName()} · IIT Mandi
        </p>
      </div>
    </div>
  )
}
