import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { ClaimForm } from '@/components/claims/claim-form'

export const metadata: Metadata = { title: 'Submit bills' }

export default function NewClaimPage() {
  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/claims"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All claims
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          Submit bills
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          One receipt per bill. Accepted formats are JPEG, PNG and PDF, up to
          10 MB each.
        </p>
      </div>

      <ClaimForm />
    </div>
  )
}
