import type { Metadata } from 'next'
import Link from 'next/link'
import { Inbox } from 'lucide-react'

import { ApprovalCard } from '@/components/dashboard/approval-card'
import { CLAIM_COPY } from '@/components/claims/copy'
import { loadClaimQueue } from '@/components/claims/data'
import { inr } from '@/components/claims/format'
import {
  daysLabel,
  formatMoment,
  formatRange,
  LEAVE_COPY,
  leaveTypeLabel,
  sanctioningAuthorityLabel,
} from '@/components/leave/copy'
import { loadLeaveQueue, type QueueItem } from '@/components/leave/data'
import { DecisionForm } from '@/components/leave/decision-form'
import { GuideApprovedList, GuidePortalQueue } from '@/components/onboarding/guide-portal-queue'
import { GUIDE_QUEUE_COPY } from '@/components/onboarding/copy'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import {
  loadGuideOnboardingApproved,
  loadGuideOnboardingQueue,
} from '@/server/queries/onboarding'
import type { SessionUser } from '@/server/auth/session'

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

function requiresMfaStepUp(session: SessionUser): boolean {
  const withMfa = session as SessionUser & {
    mfaRequired?: boolean
    aal?: string | null
  }
  return Boolean(withMfa.mfaRequired) && withMfa.aal !== 'aal2'
}

export default async function ApprovalsPage() {
  const session = await requirePageAccess('/approvals')
  const supabase = await createClient()

  const { decidable, readOnly } = await loadLeaveQueue(supabase, session)
  const claimQueue = await loadClaimQueue(supabase, session)
  const guideQueue = session.roles.includes('prof')
    ? await loadGuideOnboardingQueue(session.id)
    : []
  const guideApproved = session.roles.includes('prof')
    ? await loadGuideOnboardingApproved(session.id)
    : []

  const isChair =
    session.isOrgChair || session.isSuperAdmin || hasAnyRole(session.roles, ['chair'])
  const isOffice =
    session.isOrgOffice || session.isSuperAdmin || hasAnyRole(session.roles, ['office'])
  const isActive = session.status === 'active'
  const mfaBlocked = requiresMfaStepUp(session)

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Decisions only you can record</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Approvals</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {LEAVE_COPY.approvalsIntro} Personal, Casual, and Vacation leaves are sanctioned
          by the Chairperson; Medical, Maternity, Paternity, Special, Duty, and Research
          leaves are endorsed and forwarded for Dean (Academics) sanction.
        </p>
      </header>

      {!isActive ? (
        <p className="max-w-2xl border-l-2 border-danger bg-danger-soft/40 px-4 py-3 text-[12px] leading-relaxed text-danger">
          Your account status is <strong>{session.status}</strong>. Decisions are
          disabled.
        </p>
      ) : null}

      {mfaBlocked ? (
        <p className="max-w-2xl border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning">
          Two-factor authentication (AAL2) is required before you can decide leave
          requests.{' '}
          <Link href="/mfa" className="underline underline-offset-4">
            Complete MFA verification
          </Link>
          .
        </p>
      ) : null}

      {isOffice && !isChair ? (
        <p className="max-w-2xl border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          The office verifies faculty and office staff leave at the first stage. Scholar
          requests (PhD, M.Tech, Project Staff) sit with their advisor, so they appear
          below as read-only until the Chairperson decides.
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
                ? 'Chair-stage decisions/endorsements, and first-stage recommendations.'
                : isOffice
                  ? 'Faculty and staff leave to verify before it reaches the Chairperson.'
                  : 'Your advisees (PhD, M.Tech, Project Staff) at the first stage.'}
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
                  status={item.finalStage ? 'pending' : 'info'}
                  statusLabel={
                    item.finalStage
                      ? item.authorityRoute === 'project_lead'
                        ? 'Project PI — final'
                        : 'Chair stage'
                      : 'Your stage'
                  }
                  href={`/leave/${tailOf(item)}`}
                />

                {isActive && !mfaBlocked ? (
                  <div className="mt-2 rounded-sm border border-line bg-paper px-4 py-3">
                    <p className="mb-2 text-[11px] text-ink-400">
                      Authority:{' '}
                      {item.authorityRoute === 'project_lead'
                        ? 'Project PI — final decision'
                        : sanctioningAuthorityLabel(
                            item.sanctioningAuthority,
                            item.applicantIsChair,
                          )}
                      {item.leavingStation ? ' · Leaving station' : ''}
                      {item.taDutyHeld ? ' · TA duty held' : ''}
                      {item.emergencyException ? ' · Emergency notice exception' : ''}
                    </p>
                    <DecisionForm
                      requestId={item.id}
                      reference={item.ref ?? item.id}
                      finalStage={item.finalStage}
                      approveLabel={
                        item.finalStage
                          ? item.authorityRoute === 'project_lead'
                            ? 'Approve — final'
                            : item.sanctioningAuthority === 'dean_academics'
                              ? item.applicantIsChair
                                ? 'Record institute sanction'
                                : 'Endorse & forward'
                              : undefined
                          : item.applicantIsFaculty || item.applicantIsChair
                            ? 'Verify for the chair'
                            : 'Recommend'
                      }
                    />
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </section>

      {session.roles.includes('prof') ? (
        <section aria-labelledby="guide-onboarding-heading">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2
                id="guide-onboarding-heading"
                className="font-display text-xl leading-tight text-ink"
              >
                {GUIDE_QUEUE_COPY.title}
              </h2>
              <p className="mt-1 max-w-2xl text-[12px] text-ink-500">
                {GUIDE_QUEUE_COPY.description}
              </p>
            </div>
            <StatusStamp variant={guideQueue.length > 0 ? 'pending' : 'neutral'}>
              {guideQueue.length} {guideQueue.length === 1 ? 'applicant' : 'applicants'}
            </StatusStamp>
          </div>
          <GuidePortalQueue rows={guideQueue} />

          <div className="mt-8 border-t border-line pt-5">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h3 className="font-display text-lg leading-tight text-ink">
                  Approved by you as guide
                </h3>
                <p className="mt-1 max-w-2xl text-[12px] text-ink-500">
                  Students whose onboarding application you approved. Their account is
                  created or reviewed by the office.
                </p>
              </div>
              <StatusStamp variant="approved">
                {guideApproved.length} {guideApproved.length === 1 ? 'student' : 'students'}
              </StatusStamp>
            </div>
            <GuideApprovedList rows={guideApproved} />
          </div>
        </section>
      ) : null}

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
                  item.finalStage
                    ? item.authorityRoute === 'project_lead'
                      ? 'With the project PI'
                      : 'With the chair'
                    : item.authorityRoute === 'project_lead'
                      ? 'With the project PI'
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

      <section aria-labelledby="claims-heading">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2
              id="claims-heading"
              className="font-display text-xl leading-tight text-ink"
            >
              {CLAIM_COPY.claimsSection}
            </h2>
            <p className="mt-1 max-w-2xl text-[12px] text-ink-500">
              Bills waiting for the office, and contingency claims at the guide and chair
              stages.
            </p>
          </div>
          <StatusStamp variant="pending">
            {claimQueue.length} {claimQueue.length === 1 ? 'item' : 'items'}
          </StatusStamp>
        </div>

        {claimQueue.length === 0 ? (
          <p className="mt-4 text-[12px] text-ink-400">{CLAIM_COPY.claimsSectionEmpty}</p>
        ) : (
          <div className="mt-4 space-y-3">
            {claimQueue.map((item) => (
              <article
                key={item.id}
                className="hairline rounded-sm bg-surface px-4 py-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] tracking-wide text-ink-400">
                      {item.ref ?? item.id.slice(0, 8)}
                    </p>
                    <h3 className="mt-1 truncate font-display text-base leading-snug text-ink">
                      {item.title}
                    </h3>
                    <p className="mt-1 text-[12px] text-ink-500">
                      {item.claimantName}
                      <span aria-hidden="true" className="mx-1.5 text-ink-300">
                        ·
                      </span>
                      {item.claimantTitle ?? 'Member'}
                      <span aria-hidden="true" className="mx-1.5 text-ink-300">
                        ·
                      </span>
                      {item.kind === 'contingency' ? 'Contingency' : 'Bill'}
                      {item.kind === 'contingency' && item.scheme
                        ? ` · ${item.scheme}`
                        : ''}
                    </p>
                    <p className="tnum mt-1 text-[11px] text-ink-400">
                      {item.summary} · {inr(item.totalAmount)} · submitted{' '}
                      {relative(item.submittedAt)}
                    </p>
                  </div>

                  <Link
                    href={`/claims/${item.id}`}
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  >
                    Review claim
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
