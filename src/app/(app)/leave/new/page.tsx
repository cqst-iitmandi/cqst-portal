import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { RequestForm } from '@/components/leave/request-form'
import {
  LEAVE_BALANCE,
  MY_REQUESTS,
} from '@/lib/leave-sample'
import type { LeaveWindow } from '@/server/services/leave-policy'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = {
  title: 'New leave request',
}

/** Only live requests can clash; the sample carries the same shape as the query. */
const EXISTING: LeaveWindow[] = MY_REQUESTS.filter((request) =>
  ['submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned'].includes(
    request.status,
  ),
).map((request) => ({
  id: request.id,
  startsOn: request.startsOn,
  endsOn: request.endsOn,
  status: request.status,
  reference: request.reference,
}))

export default async function NewLeavePage() {
  await requirePageAccess('/leave/new')

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/leave"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All requests
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          New leave request
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Dates and balance are checked as you type, against the same rules the
          server applies.
        </p>
      </div>

      <RequestForm balance={LEAVE_BALANCE} existing={EXISTING} />
    </div>
  )
}
