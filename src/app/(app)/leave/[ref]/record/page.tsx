import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import QRCode from 'qrcode'
import { ArrowLeft, ShieldCheck } from 'lucide-react'

import {
  academicHalfLabel,
  academicYearLabel,
  daysLabel,
  formatMoment,
  formatRange,
  leaveTypeLabel,
  sanctioningAuthorityLabel,
  sanctioningStampText,
  STATUS_LABELS,
  statusVariant,
} from '@/components/leave/copy'
import {
  academicHalfFor,
  academicYearFor,
  chainFor,
  getLeaveByRef,
  isFacultyApplicant,
  isProxyRequest,
  listApprovals,
  namesFor,
  readApplicantMeta,
  readBalance,
} from '@/components/leave/data'
import { buttonVariants } from '@/components/ui/button'
import { StatusStamp } from '@/components/ui/stamp'
import { env } from '@/lib/env'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import {
  availableDays,
  LEAVE_TYPE_CONFIG,
  type LeaveTypeKey,
} from '@/server/services/leave-policy'

export const metadata: Metadata = {
  title: 'Official Leave Decision Record',
}

export default async function LeaveRecordPrintPage({
  params,
}: {
  params: Promise<{ ref: string }>
}) {
  await requirePageAccess('/leave')
  const { ref } = await params
  const supabase = await createClient()

  const record = await getLeaveByRef(supabase, ref)
  if (!record) notFound()

  const year =
    record.academicYear ?? academicYearFor(new Date(`${record.startsOn}T00:00:00Z`))
  const half = academicHalfFor(record.startsOn)
  const tail = record.ref?.split('/').pop() ?? record.id

  const [
    names,
    faculty,
    approvals,
    balance,
    applicantMeta,
    chainResult,
    emailRows,
  ] = await Promise.all([
    namesFor(
      supabase,
      [record.applicantId, record.raisedBy, record.onBehalfOf].filter(
        (id): id is string => id !== null,
      ),
    ),
    isFacultyApplicant(supabase, record.applicantId),
    listApprovals(supabase, record.id),
    readBalance(supabase, record.applicantId, year),
    readApplicantMeta(record.applicantId),
    supabase.rpc('verify_approval_chain', { p_request: record.id }),
    supabase
      .from('email_messages')
      .select('id, direction, classification, received_at, hash')
      .eq('linked_entity_type', 'leave_request')
      .eq('linked_entity_id', record.id)
      .order('received_at', { ascending: true }),
  ])

  const approverNames = await namesFor(
    supabase,
    approvals.map((a) => a.approverId),
  )

  const applicant = names.get(record.applicantId) ?? null
  const raiser = record.raisedBy ? (names.get(record.raisedBy) ?? null) : null
  const proxy = isProxyRequest(record)
  const chain = chainFor(faculty)
  const currentAttempt = approvals.filter((a) => a.attempt === record.attempt)
  const stage1Approval = currentAttempt.find((a) => a.stage === 1) ?? null
  const stage2Approval = currentAttempt.find((a) => a.stage === 2) ?? null

  const headHash = approvals.at(-1)?.signatureHash ?? null
  const chainCheck = chainResult.data?.[0]
  const chainValid = approvals.length === 0 ? null : Boolean(chainCheck?.ok)

  const verifyUrl = headHash
    ? `${env.appUrl}/verify/${encodeURIComponent(tail)}?h=${encodeURIComponent(headHash.slice(0, 16))}`
    : `${env.appUrl}/verify/${encodeURIComponent(tail)}`

  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    margin: 1,
    width: 120,
    color: { dark: '#0B2545', light: '#FFFFFF' },
  })

  const typeConfig =
    record.leaveType in LEAVE_TYPE_CONFIG
      ? LEAVE_TYPE_CONFIG[record.leaveType as LeaveTypeKey]
      : null
  const countsAgainstQuota = typeConfig ? typeConfig.countsAgainstQuota : true
  const emails = emailRows.data ?? []

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div className="flex items-center gap-3">
          <Link
            href={`/leave/${tail}`}
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Back to request
          </Link>
          <span className="text-[12px] text-ink-400">
            Print or save as A4 PDF with Ctrl+P / ⌘P
          </span>
        </div>

        <Link
          href={`/verify/${tail}`}
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
        >
          <ShieldCheck aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Open public verifier
        </Link>
      </div>

      <article className="mx-auto max-w-[820px] rounded-sm border border-line bg-surface p-8 text-ink print:max-w-none print:border-0 print:p-0">
        {/* Header with IIT Mandi & CQST marks */}
        <header className="flex items-start justify-between gap-6 border-b-2 border-ink pb-5">
          <div className="flex items-center gap-4">
            <Image
              src="/brand/iitmandi-logo.png"
              alt="IIT Mandi"
              width={48}
              height={48}
              unoptimized
              className="size-12 shrink-0 object-contain"
            />
            <div>
              <p className="text-stamp text-gold-700">
                Indian Institute of Technology Mandi
              </p>
              <h1 className="mt-1 font-display text-xl leading-snug text-ink">
                Centre for Quantum Science and Technologies (CQST)
              </h1>
              <p className="mt-0.5 text-[12px] text-ink-500">
                Official Leave Application &amp; Decision Record (Ordinance Ref.
                IITMandi/Acad/Notf./2022/4706-13)
              </p>
            </div>
          </div>
          <Image
            src="/brand/cqst-logo.png"
            alt="CQST"
            width={44}
            height={44}
            unoptimized
            className="size-11 shrink-0 object-contain"
          />
        </header>

        {/* Reference Plate & Status Stamp */}
        <section className="mt-5 flex flex-wrap items-center justify-between gap-4 border border-line bg-paper px-4 py-3">
          <div>
            <p className="text-stamp text-ink-400">Reference Plate</p>
            <p className="mt-1 font-mono text-[15px] tracking-wider text-ink">
              {record.ref ?? record.id}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusStamp variant={statusVariant(record.status)}>
              {STATUS_LABELS[record.status]}
            </StatusStamp>
            {proxy ? <StatusStamp variant="info">Raised on behalf</StatusStamp> : null}
            <StatusStamp
              variant={
                chainValid === true
                  ? 'approved'
                  : chainValid === false
                    ? 'rejected'
                    : 'neutral'
              }
            >
              {chainValid === true
                ? 'Hash chain verified'
                : chainValid === false
                  ? 'Hash chain mismatch'
                  : 'Pending signature'}
            </StatusStamp>
          </div>
        </section>

        {proxy ? (
          <section className="mt-4 border-l-2 border-gold bg-gold-50/60 px-4 py-2.5 text-[12px] text-ink-600">
            <strong>Raised on behalf:</strong> Entered by{' '}
            {raiser?.fullName ?? 'CQST Office'} for {applicant?.fullName ?? 'Applicant'}.
            {record.raisedByNote ? ` Note: "${record.raisedByNote}"` : ''}
          </section>
        ) : null}

        {/* Applicant & Leave Details */}
        <section className="mt-6 grid gap-6 sm:grid-cols-2">
          <div className="rounded-xs border border-line p-4">
            <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
              Applicant Particulars
            </h2>
            <dl className="mt-3 space-y-2 text-[12px]">
              <RecordRow label="Name" value={applicant?.fullName ?? 'Unknown'} />
              <RecordRow
                label="Roll / ID"
                value={applicantMeta.rollNumber ?? '—'}
              />
              <RecordRow
                label="Programme / Role"
                value={applicant?.roleTitle ?? 'Member'}
              />
              <RecordRow
                label="Faculty Advisor"
                value={applicantMeta.primaryAdvisorName ?? (faculty ? 'N/A (Faculty/Staff)' : '—')}
              />
              <RecordRow
                label="Funding Source"
                value={applicantMeta.fundingSource ?? 'Institute / Regular'}
              />
              <RecordRow
                label="Joining Date"
                value={applicantMeta.joinedOn ?? '—'}
              />
            </dl>
          </div>

          <div className="rounded-xs border border-line p-4">
            <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
              Leave Particulars
            </h2>
            <dl className="mt-3 space-y-2 text-[12px]">
              <RecordRow
                label="Leave Type"
                value={leaveTypeLabel(record.leaveType)}
              />
              <RecordRow
                label="Academic Year"
                value={`${academicYearLabel(year)} · ${academicHalfLabel(half)}`}
              />
              <RecordRow
                label="Dates"
                value={`${formatRange(record.startsOn, record.endsOn)} (${daysLabel(record.totalDays)})`}
              />
              <RecordRow
                label="Half-Day Marks"
                value={
                  record.halfDayStart || record.halfDayEnd
                    ? [
                        record.halfDayStart ? 'Start half-day' : null,
                        record.halfDayEnd ? 'End half-day' : null,
                      ]
                        .filter(Boolean)
                        .join(', ')
                    : 'None'
                }
              />
              <RecordRow
                label="Sanctioning Authority"
                value={sanctioningAuthorityLabel(record.sanctioningAuthority)}
              />
              <RecordRow
                label="Submitted At"
                value={formatMoment(record.submittedAt)}
              />
            </dl>
          </div>
        </section>

        {/* Station, TA, Medical, Reason */}
        <section className="mt-5 rounded-xs border border-line p-4">
          <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
            Campus Departure, TA Duty &amp; Reason
          </h2>
          <dl className="mt-3 grid gap-x-6 gap-y-2 text-[12px] sm:grid-cols-2">
            <RecordRow
              label="Leaving Station"
              value={record.leavingStation ? 'Yes' : 'No (On campus)'}
            />
            <RecordRow
              label="Destination"
              value={record.destination ?? '—'}
            />
            <RecordRow
              label="Contact While Away"
              value={record.contactDuringLeave ?? '—'}
            />
            <RecordRow
              label="TA Duty Held"
              value={record.taDutyHeld ? 'Yes' : 'No'}
            />
            {record.taDutyHeld ? (
              <>
                <RecordRow
                  label="TA Supervisor"
                  value={record.taSupervisorName ?? '—'}
                />
                <RecordRow
                  label="Alternate TA Arrangement"
                  value={record.taArrangement ?? '—'}
                />
              </>
            ) : null}
            {record.apcDcNote ? (
              <RecordRow label="APC / DC Note" value={record.apcDcNote} />
            ) : null}
            {record.leaveType === 'medical' ? (
              <>
                <RecordRow
                  label="Medical Officer Verified"
                  value={record.medicalOfficerVerified ? 'Yes' : 'Pending'}
                />
                <RecordRow
                  label="Fitness Certificate"
                  value={record.fitnessCertificateSubmitted ? 'Submitted' : 'Pending'}
                />
              </>
            ) : null}
          </dl>

          <div className="mt-3 border-t border-line pt-3 text-[12px]">
            <p className="text-stamp text-ink-400">Reason</p>
            <p className="mt-1 whitespace-pre-line text-ink-600">{record.reason}</p>
            {record.emergencyException && record.emergencyReason ? (
              <p className="mt-2 text-warning">
                <strong>Emergency Notice Exception (&lt;10 days):</strong>{' '}
                {record.emergencyReason}
              </p>
            ) : null}
          </div>

          <p className="mt-3 border-t border-line pt-2 text-[11px] text-ink-500">
            <strong>Declaration (Clause 1):</strong>{' '}
            {record.priorSanctionAcknowledged
              ? 'Applicant declared they will not leave campus prior to official sanction.'
              : 'Not acknowledged.'}
          </p>
        </section>

        {/* Balance Impact */}
        <section className="mt-5 rounded-xs border border-line p-4">
          <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
            Balance Impact ({academicYearLabel(year)})
          </h2>
          <div className="mt-3 grid grid-cols-4 gap-3 text-[12px]">
            <div>
              <p className="text-ink-400">Personal Quota</p>
              <p className="tnum font-mono text-sm text-ink">{balance.entitled} d</p>
            </div>
            <div>
              <p className="text-ink-400">Used</p>
              <p className="tnum font-mono text-sm text-ink">{balance.used} d</p>
            </div>
            <div>
              <p className="text-ink-400">Pending</p>
              <p className="tnum font-mono text-sm text-ink">{balance.pending} d</p>
            </div>
            <div>
              <p className="text-ink-400">Available</p>
              <p className="tnum font-mono text-sm text-ink">
                {availableDays(balance)} d
              </p>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-ink-500">
            {countsAgainstQuota
              ? `This request accounts for ${daysLabel(record.totalDays)} from the 30-day annual Personal Leave quota.`
              : `${leaveTypeLabel(record.leaveType)} draws from a separate pool and does not deduct from the 30-day Personal Leave quota.`}
          </p>
        </section>

        {/* Approval Trail & Correspondence */}
        <section className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="rounded-xs border border-line p-4">
            <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
              Approval Chain ({chain.length} stages)
            </h2>
            {approvals.length === 0 ? (
              <p className="mt-3 text-[12px] text-ink-400">
                No decisions recorded yet.
              </p>
            ) : (
              <ol className="mt-3 space-y-2.5 text-[11px]">
                {approvals.map((a) => (
                  <li key={a.id} className="border-l-2 border-line pl-2.5">
                    <p className="font-medium text-ink">
                      Stage {a.stage} (Attempt {a.attempt}) · {a.decision.toUpperCase()}
                    </p>
                    <p className="text-ink-500">
                      {approverNames.get(a.approverId)?.fullName ?? 'Approver'} ·{' '}
                      {formatMoment(a.decidedAt)} ({a.source})
                    </p>
                    {a.comments ? (
                      <p className="mt-0.5 text-ink-600">&ldquo;{a.comments}&rdquo;</p>
                    ) : null}
                    <p className="font-mono text-[10px] text-ink-400">
                      sig:{a.signatureHash.slice(0, 16)}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="rounded-xs border border-line p-4">
            <h2 className="text-stamp border-b border-line pb-2 text-ink-400">
              Correspondence Ledger
            </h2>
            {emails.length === 0 ? (
              <p className="mt-3 text-[12px] text-ink-400">
                No email ledger entries recorded for this request.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 text-[11px]">
                {emails.map((msg) => (
                  <li key={msg.id} className="border-l-2 border-line pl-2.5">
                    <p className="font-medium text-ink">
                      {msg.direction.toUpperCase()} · {msg.classification ?? 'notification'}
                    </p>
                    <p className="text-ink-500">{formatMoment(msg.received_at)}</p>
                    <p className="font-mono text-[10px] text-ink-400">
                      hash:{msg.hash.slice(0, 16)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Official Signatures */}
        <section className="mt-6 grid gap-4 sm:grid-cols-2">
          <SignatureBox
            title={faculty ? 'Stage 1 · CQST Office Verification' : 'Stage 1 · Faculty Advisor'}
            person={
              stage1Approval
                ? (approverNames.get(stage1Approval.approverId)?.fullName ?? 'Recorded')
                : (applicantMeta.primaryAdvisorName ?? 'Pending')
            }
            detail={
              stage1Approval
                ? `${stage1Approval.decision.toUpperCase()} · ${formatMoment(stage1Approval.decidedAt)}`
                : 'Awaiting recommendation'
            }
            hash={stage1Approval?.signatureHash.slice(0, 12)}
          />

          <SignatureBox
            title={`Stage 2 · ${sanctioningStampText(record.sanctioningAuthority)}`}
            person={
              stage2Approval
                ? (approverNames.get(stage2Approval.approverId)?.fullName ?? 'Chairperson')
                : 'Pending'
            }
            detail={
              stage2Approval
                ? `${stage2Approval.decision.toUpperCase()} · ${formatMoment(stage2Approval.decidedAt)}`
                : 'Awaiting Chairperson decision'
            }
            hash={stage2Approval?.signatureHash.slice(0, 12)}
          />

          {record.taDutyHeld ? (
            <SignatureBox
              title="TA Supervisor Concurrence"
              person={record.taSupervisorName ?? 'Supervisor'}
              detail={`Arrangement: ${record.taArrangement ?? 'Recorded'}`}
            />
          ) : null}

          {record.leaveType === 'medical' ? (
            <SignatureBox
              title="Institute Medical Officer"
              person={
                record.medicalOfficerVerified
                  ? 'Verified / Endorsed'
                  : 'Verification Pending'
              }
              detail={`Fitness certificate: ${
                record.fitnessCertificateSubmitted ? 'Submitted' : 'Pending on rejoin'
              }`}
            />
          ) : null}
        </section>

        {/* Office Certification & QR Seal */}
        <footer className="mt-6 flex flex-wrap items-center justify-between gap-6 border-t-2 border-ink pt-5">
          <div className="max-w-md space-y-1.5 text-[11px] text-ink-600">
            <p className="text-stamp text-ink">Office Certifying Seal</p>
            <p>
              Certified true extract from the CQST Portal append-only leave ledger.
              Sanction status:{' '}
              <strong>
                {record.status === 'approved' ||
                record.status === 'active' ||
                record.status === 'completed'
                  ? sanctioningStampText(record.sanctioningAuthority)
                  : STATUS_LABELS[record.status]}
              </strong>
              .
            </p>
            {headHash ? (
              <p className="font-mono text-[10px] text-ink-500">
                Chain Head: {headHash.slice(0, 32)}…
              </p>
            ) : null}
          </div>

          <div className="flex items-center gap-3 rounded-xs border border-line bg-paper p-2.5">
            <Image
              src={qrDataUrl}
              alt={`Verify ${record.ref ?? record.id}`}
              width={96}
              height={96}
              unoptimized
              className="size-24 shrink-0"
            />
            <div className="text-[10px] text-ink-500">
              <p className="text-stamp text-ink">Scan to verify</p>
              <p className="mt-1 font-mono">/verify/{tail}</p>
              <p className="mt-0.5 text-ink-400">Zero-PII seal check</p>
            </div>
          </div>
        </footer>
      </article>
    </div>
  )
}

function RecordRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-400">{label}</dt>
      <dd className="tnum text-right text-ink">{value}</dd>
    </div>
  )
}

function SignatureBox({
  title,
  person,
  detail,
  hash,
}: {
  title: string
  person: string
  detail: string
  hash?: string
}) {
  return (
    <div className="rounded-xs border border-line p-3.5 text-[11px]">
      <p className="text-stamp text-ink-400">{title}</p>
      <p className="mt-2 font-medium text-ink">{person}</p>
      <p className="mt-0.5 text-ink-500">{detail}</p>
      {hash ? (
        <p className="mt-1 font-mono text-[10px] text-ink-400">sig:{hash}</p>
      ) : null}
    </div>
  )
}
