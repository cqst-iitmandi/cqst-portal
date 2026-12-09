import type { Metadata } from 'next'
import { Inbox } from 'lucide-react'

import { ApprovalCard } from '@/components/dashboard/approval-card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { APPROVAL_QUEUE, formatRange } from '@/lib/leave-sample'
import { LEAVE_TYPE_CONFIG } from '@/server/services/leave-policy'
import { requirePageAccess } from '@/server/auth/guard'
import { pluralise } from '@/lib/utils'

export const metadata: Metadata = {
  title: 'Approvals',
}

export default async function ApprovalsPage() {
  await requirePageAccess('/approvals')

  const advisor = APPROVAL_QUEUE.filter((row) => row.stage === 1)
  const chair = APPROVAL_QUEUE.filter((row) => row.stage === 2)

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Decisions only you can record</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Approvals
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Every request is recommended by the faculty advisor and decided by the
          Chairperson. Actions taken here are signed and recorded.
        </p>
      </header>

      <section aria-labelledby="chair-heading">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2
              id="chair-heading"
              className="font-display text-xl leading-tight text-ink"
            >
              Awaiting your decision
            </h2>
            <p className="mt-1 text-[12px] text-ink-500">
              Chairperson stage · final decision
            </p>
          </div>
          <StatusStamp variant="pending">{chair.length} items</StatusStamp>
        </div>

        <div className="mt-4 space-y-3">
          {chair.length === 0 ? (
            <EmptyState
              icon={
                <Inbox aria-hidden="true" strokeWidth={1.5} className="size-4" />
              }
              title="Nothing awaiting you"
              description="Requests appear here once the faculty advisor has recommended them."
            />
          ) : (
            chair.map((row) => (
              <ApprovalCard
                key={row.id}
                reference={row.reference}
                title={`${LEAVE_TYPE_CONFIG[row.leaveType].label} — ${pluralise(row.days, 'day')}`}
                requester={row.requesterName}
                designation={row.requesterDesignation}
                dates={formatRange(row.startsOn, row.endsOn)}
                days={row.days}
                submitted="2 h ago"
                status="pending"
                statusLabel="Awaiting you"
                href={`/leave/${row.reference.split('/').pop() ?? row.id}`}
              />
            ))
          )}
        </div>
      </section>

      <section aria-labelledby="advisor-heading">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2
              id="advisor-heading"
              className="font-display text-xl leading-tight text-ink"
            >
              Awaiting your recommendation
            </h2>
            <p className="mt-1 text-[12px] text-ink-500">
              Faculty advisor stage · your advisees and project staff
            </p>
          </div>
          <StatusStamp variant="info">{advisor.length} items</StatusStamp>
        </div>

        <div className="mt-4 space-y-3">
          {advisor.map((row) => (
            <ApprovalCard
              key={row.id}
              reference={row.reference}
              title={`${LEAVE_TYPE_CONFIG[row.leaveType].label} — ${pluralise(row.days, 'day')}`}
              requester={row.requesterName}
              designation={row.requesterDesignation}
              dates={formatRange(row.startsOn, row.endsOn)}
              days={row.days}
              submitted="Yesterday"
              status="info"
              statusLabel="Recommend"
              href={`/leave/${row.reference.split('/').pop() ?? row.id}`}
            />
          ))}
        </div>
      </section>
    </div>
  )
}
