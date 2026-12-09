import type { Metadata } from 'next'
import { Inbox } from 'lucide-react'

import { ApprovalCard } from '@/components/dashboard/approval-card'
import {
  daysLabel,
  formatMoment,
  formatRange,
  leaveTypeLabel,
} from '@/components/leave/copy'
import { loadLeaveQueue, type QueueItem } from '@/components/leave/data'
import { DecisionForm } from '@/components/leave/decision-form'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = {
  title: 'Approvals',
}

function tailOf(item: QueueItem): string {
  return item.ref?.split('/').pop() ?? item.id
}

function relative(iso: string | null): string {
  if (!iso) return '—'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return '—'

  const hours = Math.max(0, Math.round((Date.now() - then) / 3_600_000))
  if (hours < 1) return 'Just now'
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'Yesterday' : `${days} days ago`
}

export default async function ApprovalsPage() {
  const session = await requirePageAccess('/approvals')
  const supabase = await createClient()

  const { decidable, readOnly } = await loadLeaveQueue(supabase, session)

  const isChair = hasAnyRole(session.roles, ['chair', 'super_admin'])
  const isOffice = hasAnyRole(session.roles, ['office', 'super_admin'])

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Decisions only you can record</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Approvals</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          A scholar&rsquo;s request is recommended by their advisor; a professor&rsquo;s
          is verified by the office. The Chairperson records the final decision. Every
          action here is signed into the request&rsquo;s hash chain.
        </p>
      </header>

      {isOffice && !isChair ? (
        <p className="max-w-2xl border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          The office verifies a professor&rsquo;s own leave at the first stage. Scholar
          requests sit with their advisor, so they appear below as read-only until the
          Chairperson decides.
        </p>
      ) : null}

      <section aria-labelledby="decidable-heading">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2
              id="decidable-heading"
              className="font-display text-xl leading-tight text-ink"
            >
              Awaiting your decision
            </h2>
            <p className="mt-1 text-[12px] text-ink-500">
              {isChair
                ? 'Final decisions at the chair stage, and first-stage recommendations.'
                : isOffice
                  ? 'Professor leave to verify before it reaches the Chairperson.'
                  : 'Your advisees and project staff at the first stage.'}
            </p>
          </div>
          <StatusStamp variant="pending">
            {decidable.length} {decidable.length === 1 ? 'item' : 'items'}
          </StatusStamp>
        </div>

        <div className="mt-4 space-y-4">
          {decidable.length === 0 ? (
            <EmptyState
              icon={<Inbox aria-hidden="true" strokeWidth={1.5} className="size-4" />}
              title="Nothing awaiting you"
              description="Requests appear here the moment the previous stage is recorded."
            />
          ) : (
            decidable.map((item) => (
              <div key={item.id}>
                <ApprovalCard
                  reference={item.ref ?? item.id}
                  title={`${leaveTypeLabel(item.leaveType)} — ${daysLabel(item.totalDays)}`}
                  requester={item.applicantName}
                  designation={item.applicantTitle ?? 'Member'}
                  dates={formatRange(item.startsOn, item.endsOn)}
                  days={item.totalDays}
                  submitted={relative(item.submittedAt)}
                  status={item.currentStage === 2 ? 'pending' : 'info'}
                  statusLabel={item.currentStage === 2 ? 'Chair stage' : 'Your stage'}
                  href={`/leave/${tailOf(item)}`}
                />

                <div className="mt-2 rounded-sm border border-line bg-paper px-4 py-3">
                  <DecisionForm
                    requestId={item.id}
                    reference={item.ref ?? item.id}
                    finalStage={item.currentStage === 2}
                    approveLabel={
                      item.currentStage === 2
                        ? undefined
                        : item.applicantIsFaculty
                          ? 'Verify for the chair'
                          : 'Recommend'
                    }
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {readOnly.length > 0 ? (
        <section aria-labelledby="readonly-heading">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2
                id="readonly-heading"
                className="font-display text-xl leading-tight text-ink"
              >
                Elsewhere in the chain
              </h2>
              <p className="mt-1 text-[12px] text-ink-500">
                Read-only for you. Open a record to see its trail.
              </p>
            </div>
            <StatusStamp variant="neutral">
              {readOnly.length} {readOnly.length === 1 ? 'item' : 'items'}
            </StatusStamp>
          </div>

          <div className="mt-4 space-y-3">
            {readOnly.map((item) => (
              <ApprovalCard
                key={item.id}
                reference={item.ref ?? item.id}
                title={`${leaveTypeLabel(item.leaveType)} — ${daysLabel(item.totalDays)}`}
                requester={item.applicantName}
                designation={item.applicantTitle ?? 'Member'}
                dates={formatRange(item.startsOn, item.endsOn)}
                days={item.totalDays}
                submitted={relative(item.submittedAt)}
                status="neutral"
                statusLabel={
                  item.currentStage === 2
                    ? 'With the chair'
                    : item.applicantIsFaculty
                      ? 'With the office'
                      : 'With the advisor'
                }
                href={`/leave/${tailOf(item)}`}
              />
            ))}
          </div>

          <p className="mt-3 text-[11px] text-ink-400">
            Last refreshed {formatMoment(new Date().toISOString())}.
          </p>
        </section>
      ) : null}
    </div>
  )
}
