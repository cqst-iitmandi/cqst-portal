import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'

/**
 * A missing record inside the shell. `leave/[ref]` and the other detail routes
 * call `notFound()`; without this file they landed on the root 404, which has
 * no navigation and only offers "Back to dashboard" (audit 08 §11).
 */
export default function AppNotFound() {
  return (
    <div className="mx-auto w-full max-w-xl py-10">
      <p className="text-stamp text-gold-700">404 — Not found</p>
      <h1 className="mt-4 font-display text-2xl leading-tight text-ink">
        This record is not in the ledger.
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-ink-500">
        The link may be out of date, or the record may have moved. Nothing has been
        deleted — use the navigation or ask the CQST office if you expected it here.
      </p>

      <div className="mt-8 flex flex-wrap items-center gap-2">
        <Link
          href="/dashboard"
          className={buttonVariants({ variant: 'primary', size: 'md' })}
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
          Back to dashboard
        </Link>
        <Link
          href="/notifications"
          className={buttonVariants({ variant: 'outline', size: 'md' })}
        >
          Notifications
        </Link>
      </div>
    </div>
  )
}
