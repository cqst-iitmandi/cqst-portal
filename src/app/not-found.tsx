import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { appDisplayName } from '@/lib/branding'

/**
 * The unmatched-route screen. It is rendered outside any org-aware layout, so
 * it names the deployment rather than guessing a tenant: a refund notice from
 * one school must never appear on another org's portal.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-paper px-6 py-16">
      <div className="w-full max-w-md">
        <p className="text-stamp text-gold-700">404 — Not found</p>
        <h1 className="mt-4 font-display text-3xl leading-tight text-ink">
          This page is not in the ledger.
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-500">
          The link may be out of date, or the record may have moved. Nothing has been
          deleted — ask your office if you expected to find it here.
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard"
            className={buttonVariants({ variant: 'primary', size: 'md' })}
          >
            Back to dashboard
          </Link>
          <Link
            href="/login"
            className={buttonVariants({ variant: 'outline', size: 'md' })}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Sign in
          </Link>
        </div>

        <CircuitRule className="mt-12" />
        <p className="mt-4 font-mono text-[11px] tracking-[0.14em] text-ink-300 uppercase">
          {appDisplayName()} · IIT Mandi
        </p>
      </div>
    </div>
  )
}
