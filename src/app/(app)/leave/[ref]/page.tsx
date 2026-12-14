import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, FileText, Paperclip, Printer, ShieldCheck } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { CancelLeaveForm } from '@/components/leave/cancel-leave-form'
import { ConcurrenceForm } from '@/components/leave/concurrence-form'
import { OfficeLeaveControls } from '@/components/leave/office-controls'
import { ResubmitForm } from '@/components/leave/resubmit-form'
import { computeBridgeExemption } from '@/server/services/leave-policy'
import { DecisionForm } from '@/components/leave/decision-form'
import {
  academicYearLabel,
  daysLabel,
  formatMoment,
  formatRange,
  LEAVE_COPY,
  leaveTypeLabel,
  sanctioningAuthorityLabel,
  STATUS_LABELS,
  statusVariant,
} from '@/components/leave/copy'
import {
  academicYearFor,
  canDecideNow,
  chainFor,
  getLeaveByRef,
  isFacultyApplicant,
  isProxyRequest,
  leaveAuthorityRoute,
  listApprovals,
  listAttachments,
  listConcurrences,
  namesFor,
  readApplicantMeta,
  readBalance,
} from '@/components/leave/data'
import { TimelineRail, type TimelineStep } from '@/components/leave/timeline-rail'
import { orgBranding } from '@/lib/branding'
import { createClient } from '@/lib/supabase/server'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'
import {
  availableDays,
  LEAVE_TYPE_CONFIG,
  type LeaveTypeKey,
} from '@/server/services/leave-policy'

export const metadata: Metadata = {
  title: 'Leave request',
}

const WITHDRAWABLE = new Set(['draft', 'returned', 'advisor_review'])

function requiresMfaStepUp(session: SessionUser): boolean {
  const withMfa = session as SessionUser & {
    mfaRequired?: boolean
    aal?: string | null
  }
  return Boolean(withMfa.mfaRequired) && withMfa.aal !== 'aal2'
}

export default async function LeaveDetailPage({
  params,
}: {
  params: Promise<{ ref: string }>
}) {
  const session = await requirePageAccess('/leave')
  const { ref } = await params
  const supabase = await createClient()
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const record = await getLeaveByRef(supabase, ref)
  if (!record) notFound()

  const year =
    record.academicYear ?? academicYearFor(new Date(`${record.startsOn}T00:00:00Z`))

  const [names, faculty, approvals, attachments, balance, applicantMeta, concurrences, taInchargeRpc] =
    await Promise.all([
      namesFor(
        supabase,
        [record.applicantId, record.raisedBy, record.onBehalfOf, record.taSupervisorId].filter(
          (id): id is string => id !== null,
        ),
      ),
      isFacultyApplicant(supabase, record.applicantId),
      listApprovals(supabase, record.id),
      listAttachments(supabase, record.id),
      readBalance(supabase, record.applicantId, year),
      readApplicantMeta(record.applicantId),
      listConcurrences(supabase, record.id),
      supabase.rpc('is_ta_incharge', { p_user: session.id }),
    ])

  const approverNames = await namesFor(
    supabase,
    approvals.map((approval) => approval.approverId),
  )

  const applicant = names.get(record.applicantId) ?? null
  const proxy = isProxyRequest(record)
  const raiser = record.raisedBy ? (names.get(record.raisedBy) ?? null) : null
  const isApplicant = record.applicantId === session.id
  const tail = record.ref?.split('/').pop() ?? record.id
  const typeConfig =
    record.leaveType in LEAVE_TYPE_CONFIG
      ? LEAVE_TYPE_CONFIG[record.leaveType as LeaveTypeKey]
      : null
  const countsAgainstQuota = typeConfig ? typeConfig.countsAgainstQuota : true

  const chain = chainFor(leaveAuthorityRoute(applicantMeta.roles))
  const singleStage = leaveAuthorityRoute(applicantMeta.roles) === 'project_lead'
  const applicantIsChair = applicantMeta.roles.includes('chair')
  const currentAttempt = approvals.filter(
    (approval) => approval.attempt === record.attempt,
  )
  const earlierAttempts = approvals.filter(
    (approval) => approval.attempt !== record.attempt,
  )
  const byStage = new Map<number, (typeof approvals)[number]>()
  for (const approval of currentAttempt) byStage.set(approval.stage, approval)

  const steps: TimelineStep[] = [
    {
      id: 'raised',
      label: proxy ? 'Raised on behalf' : 'Request submitted',
      actor: proxy
        ? `${raiser?.fullName ?? 'Office'} for ${applicant?.fullName ?? 'the applicant'}`
        : (applicant?.fullName ?? 'Applicant'),
      actorRole: proxy ? `${org.shortName} office` : (applicant?.roleTitle ?? undefined),
      at: formatMoment(record.submittedAt ?? record.createdAt),
      state: 'done',
    },
  ]

  for (const stage of chain) {
    const decision = byStage.get(stage.stage)
    const label =
      stage.stage === 1
        ? stage.role === 'project'
          ? 'Project PI — final decision'
          : stage.role === 'office'
            ? 'Office verification'
            : 'Advisor recommendation'
        : record.sanctioningAuthority === 'dean_academics'
          ? applicantIsChair
            ? 'Institute sanction recorded (out of scope)'
            : 'Chairperson endorsement (for Dean Academics)'
          : 'Chairperson sanction'

    if (decision) {
      steps.push({
        id: `stage-${stage.stage}`,
        label:
          decision.decision === 'return'
            ? `${label} — returned`
            : decision.decision === 'reject'
              ? `${label} — rejected`
              : label,
        actor: approverNames.get(decision.approverId)?.fullName ?? 'Approver',
        actorRole: stage.label,
        at: formatMoment(decision.decidedAt),
        state: decision.decision === 'reject' ? 'rejected' : 'done',
        note: decision.comments ?? undefined,
        hash: decision.signatureHash.slice(0, 8),
      })
      continue
    }

    const awaiting =
      (record.status === 'advisor_review' || record.status === 'chair_review') &&
      record.currentStage === stage.stage

    steps.push({
      id: `stage-${stage.stage}`,
      label,
      at: awaiting ? 'Awaiting decision' : 'Not reached',
      state: awaiting ? 'current' : 'upcoming',
    })
  }

  if (record.status === 'approved') {
    steps.push({
      id: 'recorded',
      label: 'Record closed',
      at: formatMoment(record.decidedAt),
      state: 'done',
    })
  }

  const pendingHold =
    countsAgainstQuota &&
    (record.status === 'submitted' ||
      record.status === 'advisor_review' ||
      record.status === 'chair_review')

  const usedHold =
    countsAgainstQuota &&
    (record.status === 'approved' ||
      record.status === 'active' ||
      record.status === 'completed')

  const availableNow = availableDays(balance)
  const releasedIfClosed = availableNow + (pendingHold ? record.totalDays : 0)

  const live = record.status === 'advisor_review' || record.status === 'chair_review'
  const canDecide =
    live && !isApplicant && session.status === 'active'
      ? await canDecideNow(
          supabase,
          session,
          record.applicantId,
          record.currentStage,
          record.emergencyException,
        )
      : false
  const mfaBlocked = canDecide && requiresMfaStepUp(session)

  const canManageLeave =
    (session.isOrgOffice || session.isSuperAdmin) && !isApplicant

  // A returned proxy request may be corrected by the office that raised it
  // (P1-4); the applicant still sees the same card for their own requests.
  const canCorrectReturned =
    record.status === 'returned' &&
    session.status === 'active' &&
    (isApplicant || (proxy && canManageLeave))

  const taConcurrence =
    concurrences.find((entry) => entry.kind === 'ta_supervisor') ?? null
  const taSupervisorName = record.taSupervisorId
    ? (names.get(record.taSupervisorId)?.fullName ?? record.taSupervisorName)
    : record.taSupervisorName
  const canRecordConcurrence =
    record.taDutyHeld &&
    !isApplicant &&
    !taConcurrence &&
    session.status === 'active' &&
    (record.taSupervisorId === session.id ||
      taInchargeRpc.data === true ||
      canManageLeave)

  // The office may accept a bridge exemption that hinges on an academic
  // holiday rather than a weekend; the action loads the same calendar, so the
  // button must be computed against it too. One extra query, only for viewers
  // who can actually use the control.
  const bridgeHolidayDates = new Set<string>()
  if (canManageLeave) {
    const { data: holidays } = await supabase
      .from('academic_calendar_items')
      .select('starts_on, ends_on')
      .eq('item_type', 'holiday')
      .lte('starts_on', record.endsOn)
      .gte('ends_on', record.startsOn)

    for (const holiday of holidays ?? []) {
      const start = new Date(`${holiday.starts_on}T00:00:00Z`)
      const end = new Date(`${holiday.ends_on}T00:00:00Z`)
      for (let day = start.getTime(); day <= end.getTime(); day += 86_400_000) {
        bridgeHolidayDates.add(new Date(day).toISOString().slice(0, 10))
      }
    }
  }

  const awaitingLabel =
    singleStage
      ? 'the project PI'
      : record.currentStage === 1
        ? record.status === 'advisor_review'
          ? faculty
            ? 'the office'
            : 'the faculty advisor'
          : 'the first approver'
        : 'the Chairperson'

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

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] tracking-wide text-ink-400">
              {record.ref ?? record.id}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {leaveTypeLabel(record.leaveType)}
            </h1>
            <p className="tnum mt-1 text-[13px] text-ink-500">
              {formatRange(record.startsOn, record.endsOn)} ·{' '}
              {daysLabel(record.totalDays)}
              {record.halfDayStart || record.halfDayEnd
                ? ` · ${LEAVE_COPY.historicalHalfDay}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StatusStamp variant={statusVariant(record.status)}>
              {STATUS_LABELS[record.status]}
            </StatusStamp>
            {proxy ? <StatusStamp variant="info">On behalf</StatusStamp> : null}
            {record.emergencyException ? (
              <StatusStamp variant="pending">Emergency notice</StatusStamp>
            ) : null}
            <Link
              href={`/leave/${tail}/record`}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Printer aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {LEAVE_COPY.printRecord}
            </Link>
            <Link
              href={`/verify/${record.publicToken ?? tail}`}
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              <ShieldCheck aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {LEAVE_COPY.verifyLink}
            </Link>
          </div>
        </div>
      </div>

      {proxy ? (
        <div
          role="note"
          className="relative overflow-hidden rounded-sm border border-gold bg-gold-50/60 px-4 py-3.5"
        >
          <p className="text-stamp text-gold-700">
            Watermark · raised on behalf — not the applicant&rsquo;s own entry
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            Entered by <strong>{raiser?.fullName ?? 'the office'}</strong> for{' '}
            <strong>{applicant?.fullName ?? 'the applicant'}</strong>. The applicant did
            not submit this request themselves.
          </p>
          {record.raisedByNote ? (
            <p className="mt-1 text-[12px] leading-relaxed text-ink-500 italic">
              &ldquo;{record.raisedByNote}&rdquo;
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Reason</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
                {record.reason}
              </p>
              {record.emergencyException && record.emergencyReason ? (
                <div className="border-l-2 border-warning bg-warning-soft/40 px-3 py-2 text-[12px] text-ink-600">
                  <p className="text-stamp text-warning">Emergency exception reason</p>
                  <p className="mt-1">{record.emergencyReason}</p>
                </div>
              ) : null}
              {record.leaveType === 'medical' ? (
                <p className="border-l-2 border-info bg-info-soft/40 px-3 py-2 text-[12px] text-ink-600">
                  {LEAVE_COPY.medicalNotice}
                </p>
              ) : null}
            </CardContent>
          </Card>

          {canDecide ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Your decision</CardTitle>
                <p className="text-[12px] text-ink-500">
                  {singleStage
                    ? 'Final decision by the project PI. This decision closes the request.'
                    : record.currentStage === 2
                      ? record.sanctioningAuthority === 'dean_academics'
                        ? applicantIsChair
                          ? 'Record the out-of-scope institute sanction; the Dean (Academics) is outside the platform.'
                          : 'Chair endorsement for Dean (Academics) sanction.'
                        : 'Final decision at the chair stage.'
                      : faculty
                        ? 'Verify your colleague’s leave for the Chairperson.'
                        : 'Recommend or return it to your advisee.'}
                </p>
              </CardHeader>
              <CardContent>
                {mfaBlocked ? (
                  <p className="border-l-2 border-warning bg-warning-soft/50 px-3 py-2 text-[12px] text-warning">
                    Two-factor authentication (AAL2) is required before you can record a
                    leave decision.{' '}
                    <Link href="/mfa" className="underline underline-offset-4">
                      Verify MFA
                    </Link>
                    .
                  </p>
                ) : (
                  <DecisionForm
                    requestId={record.id}
                    reference={record.ref ?? record.id}
                    finalStage={record.currentStage === 2 || singleStage}
                    approveLabel={
                      singleStage
                        ? 'Approve — final'
                        : record.currentStage === 2
                          ? record.sanctioningAuthority === 'dean_academics'
                            ? applicantIsChair
                              ? 'Record institute sanction'
                              : 'Endorse & forward'
                            : undefined
                          : faculty
                            ? 'Verify for the chair'
                            : 'Recommend'
                    }
                  />
                )}
              </CardContent>
            </Card>
          ) : null}

          {canCorrectReturned ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{LEAVE_COPY.resubmitTitle}</CardTitle>
                <p className="text-[12px] text-ink-500">
                  {isApplicant
                    ? LEAVE_COPY.resubmitHint
                    : 'The office raised this request. Correct it here and send it back to the first approver.'}
                </p>
              </CardHeader>
              <CardContent>
                <ResubmitForm
                  requestId={record.id}
                  reference={record.ref ?? record.id}
                  startsOn={record.startsOn}
                  endsOn={record.endsOn}
                  reason={record.reason}
                />
              </CardContent>
            </Card>
          ) : null}

          {isApplicant && session.status === 'active' && WITHDRAWABLE.has(record.status) ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Withdraw</CardTitle>
                <p className="text-[12px] text-ink-500">
                  {record.status === 'advisor_review'
                    ? 'This is with the first approver. Withdrawing releases the days immediately.'
                    : 'A returned request can be withdrawn instead of corrected.'}
                </p>
              </CardHeader>
              <CardContent>
                <CancelLeaveForm
                  requestId={record.id}
                  reference={record.ref ?? record.id}
                />
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Approval trail</CardTitle>
              <StatusStamp variant="neutral">
                {pluralise(chain.length, 'stage')}
              </StatusStamp>
            </CardHeader>
            <CardContent>
              <TimelineRail steps={steps} />

              {earlierAttempts.length > 0 ? (
                <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-ink-400">
                  {pluralise(earlierAttempts.length, 'decision')} from an earlier attempt
                  are retained in the record but not shown here.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Correspondence</CardTitle>
              <span className="font-mono text-[10px] text-ink-400">email ledger</span>
            </CardHeader>
            <CardContent>
              <EmptyState
                icon={
                  <FileText aria-hidden="true" strokeWidth={1.5} className="size-4" />
                }
                title="No messages yet"
                description={`Each decision email for ${record.ref ?? 'this request'} is recorded here with its receipt number once the mail worker is connected.`}
              />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-[12px]">
              <DetailRow label="Applicant" value={applicant?.fullName ?? 'Unknown'} />
              {applicantMeta.rollNumber ? (
                <DetailRow label="Roll number" value={applicantMeta.rollNumber} />
              ) : null}
              <DetailRow label="Designation" value={applicant?.roleTitle ?? 'Member'} />
              {applicantMeta.primaryAdvisorName ? (
                <DetailRow
                  label="Faculty Advisor"
                  value={applicantMeta.primaryAdvisorName}
                />
              ) : null}
              {applicantMeta.projectLeadName ? (
                <DetailRow label="Project PI" value={applicantMeta.projectLeadName} />
              ) : null}
              {applicantMeta.fundingSource ? (
                <DetailRow label="Funding source" value={applicantMeta.fundingSource} />
              ) : null}
              <DetailRow
                label="Sanctioning authority"
                value={
                  singleStage
                    ? 'Project PI — final decision'
                    : sanctioningAuthorityLabel(
                        record.sanctioningAuthority,
                        applicantIsChair,
                      )
                }
              />
              <DetailRow label="Raised" value={formatMoment(record.createdAt)} />
              <DetailRow label="Submitted" value={formatMoment(record.submittedAt)} />
              <DetailRow
                label="Current stage"
                value={live ? `Awaiting ${awaitingLabel}` : STATUS_LABELS[record.status]}
              />
              {record.decidedAt ? (
                <DetailRow label="Decided" value={formatMoment(record.decidedAt)} />
              ) : null}
              <DetailRow
                label="Leaving station"
                value={record.leavingStation ? 'Yes' : 'No (on campus)'}
              />
              {record.destination ? (
                <DetailRow label="Destination" value={record.destination} />
              ) : null}
              {record.contactDuringLeave ? (
                <DetailRow label="Contact while away" value={record.contactDuringLeave} />
              ) : null}
              <DetailRow
                label="TA duty held"
                value={record.taDutyHeld ? 'Yes' : 'No'}
              />
              {record.taDutyHeld && record.taSupervisorName ? (
                <DetailRow label="TA Supervisor" value={record.taSupervisorName} />
              ) : null}
              {record.taDutyHeld && record.taArrangement ? (
                <DetailRow label="TA arrangement" value={record.taArrangement} />
              ) : null}
              {record.apcDcNote ? (
                <DetailRow label="APC / DC note" value={record.apcDcNote} />
              ) : null}
              {record.leaveType === 'medical' ? (
                <>
                  <DetailRow
                    label="Medical Officer verified"
                    value={record.medicalOfficerVerified ? 'Yes' : 'Pending'}
                  />
                  <DetailRow
                    label="Fitness certificate"
                    value={record.fitnessCertificateSubmitted ? 'Submitted' : 'Pending'}
                  />
                </>
              ) : null}
              <DetailRow
                label="Prior sanction declaration"
                value={record.priorSanctionAcknowledged ? 'Acknowledged' : 'Not signed'}
              />
              {record.cancellationReason ? (
                <DetailRow label="Withdrawal reason" value={record.cancellationReason} />
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Balance impact</CardTitle>
              <p className="mt-1 text-[12px] text-ink-400">
                Academic year {academicYearLabel(year)}
              </p>
            </CardHeader>
            <CardContent className="space-y-3 text-[12px]">
              <DetailRow
                label="Personal quota available"
                value={`${availableNow} d`}
                strong={!pendingHold && !usedHold}
              />
              <DetailRow label="This request" value={daysLabel(record.totalDays)} />
              {record.exemptDays > 0 ? (
                <DetailRow
                  label="Weekend/holiday exemption"
                  value={`${record.exemptDays} d`}
                />
              ) : null}
              {pendingHold ? (
                <DetailRow
                  label="If withdrawn or refused"
                  value={`${releasedIfClosed} d`}
                  strong
                />
              ) : null}
              {usedHold ? (
                <DetailRow
                  label="Counted as used"
                  value={daysLabel(record.totalDays)}
                  strong
                />
              ) : null}
              <p className="border-t border-line pt-3 text-[11px] leading-relaxed text-ink-400">
                {!countsAgainstQuota
                  ? LEAVE_COPY.separatePoolNote
                  : pendingHold
                    ? 'Pending days are already held against the 30-day Personal Leave entitlement.'
                    : usedHold
                      ? 'These days are drawn from the 30-day Personal Leave entitlement for the academic year.'
                      : 'This request no longer holds any days.'}
              </p>
            </CardContent>
          </Card>

          {record.taDutyHeld ? (
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="text-base">TA concurrence</CardTitle>
                <StatusStamp variant={taConcurrence ? 'neutral' : 'pending'}>
                  {taConcurrence ? 'Recorded' : 'Pending'}
                </StatusStamp>
              </CardHeader>
              <CardContent className="space-y-3 text-[12px] text-ink-600">
                <p>
                  {taSupervisorName
                    ? `TA supervisor / incharge: ${taSupervisorName}.`
                    : 'No named TA supervisor was resolved from the directory.'}
                </p>
                {taConcurrence ? (
                  <p>
                    {taConcurrence.decision === 'concur' ? 'Concurred' : 'Objected'} on{' '}
                    {formatMoment(taConcurrence.recordedAt)}
                    {taConcurrence.comments ? ` — “${taConcurrence.comments}”` : '.'}
                  </p>
                ) : (
                  <p className="text-ink-500">
                    Concurrence is recorded against the request; it is not a third approval
                    stage and does not move the request.
                  </p>
                )}
                {canRecordConcurrence ? <ConcurrenceForm requestId={record.id} /> : null}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Documents</CardTitle>
              <Paperclip
                aria-hidden="true"
                strokeWidth={1.5}
                className="size-4 text-ink-300"
              />
            </CardHeader>
            <CardContent className="space-y-2">
              {attachments.length === 0 ? (
                <p className="text-[12px] text-ink-400">No documents attached.</p>
              ) : (
                attachments.map((attachment) => (
                  <div
                    key={attachment.id}
                    className="flex items-center gap-3 rounded-xs border border-line px-3 py-2.5"
                  >
                    <FileText
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="size-4 shrink-0 text-ink-300"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] text-ink">
                        {attachment.fileName}
                      </p>
                      <p className="text-[10px] text-ink-400">
                        {Math.ceil(attachment.sizeBytes / 1024)} KB · signed link, 60
                        seconds
                      </p>
                    </div>
                    {attachment.url ? (
                      <a
                        href={attachment.url}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 rounded-xs px-2 py-1 text-[11px] font-medium text-ink underline underline-offset-4 hover:text-ink-700"
                      >
                        Open
                      </a>
                    ) : null}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {canManageLeave ? (
            <OfficeLeaveControls
              requestId={record.id}
              canGrantBridge={
                (record.status === 'submitted' ||
                  record.status === 'advisor_review' ||
                  record.status === 'chair_review') &&
                !record.officeExemptWeekends &&
                computeBridgeExemption(
                  record.startsOn,
                  record.endsOn,
                  record.leaveType,
                  bridgeHolidayDates,
                ).eligible
              }
              canRaiseBack={
                record.status === 'advisor_review' ||
                record.status === 'chair_review' ||
                record.status === 'approved'
              }
              canAdjustEnd={
                canManageLeave &&
                (record.status === 'approved' || record.status === 'active')
              }
              currentEnd={record.endsOn}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

function DetailRow({
  label,
  value,
  strong = false,
}: {
  label: string
  value: string
  strong?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-ink-400">{label}</span>
      <span
        className={strong ? 'tnum text-right text-ink' : 'tnum text-right text-ink-600'}
      >
        {value}
      </span>
    </div>
  )
}
