'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { RotateCcw } from 'lucide-react'

import { Button, buttonVariants } from '@/components/ui/button'

/**
 * Route error boundary inside the authenticated shell.
 *
 * The root `error.tsx` replaces the whole viewport, so a failed query used to
 * take the nav and the topbar away mid-task (audit 08 §11). This one renders in
 * the content column, keeps the shell usable, and offers a reset.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // `digest` is the only value a person can quote; log the message in
    // development without leaking it into the rendered page.
    console.error('route error:', error.digest ?? '', error.message)
  }, [error])

  return (
    <div role="alert" className="mx-auto w-full max-w-xl py-10">
      <p className="text-stamp text-danger">Something went wrong</p>
      <h1 className="mt-4 font-display text-2xl leading-tight text-ink">
        This page could not be loaded.
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-ink-500">
        Nothing has been changed. Try the request again; if it keeps failing, quote the
        reference below to the CQST office.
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
    </div>
  )
}
