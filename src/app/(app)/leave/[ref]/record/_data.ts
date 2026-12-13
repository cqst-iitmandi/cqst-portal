import 'server-only'

import QRCode from 'qrcode'

import {
  academicHalfLabel,
  academicYearLabel,
  daysLabel,
  formatDay,
  formatMoment,
  leaveTypeLabel,
  sanctioningAuthorityLabel,
  STATUS_LABELS,
} from '@/components/leave/copy'
import {
  academicHalfFor,
  academicYearFor,
  getLeaveByRef,
  isProxyRequest,
  leaveAuthorityRoute,
  listApprovals,
  namesFor,
  readApplicantMeta,
  readBalance,
} from '@/components/leave/data'
import { env } from '@/lib/env'
import { getActiveOrg } from '@/lib/org'
import { createClient } from '@/lib/supabase/server'
import {
  availableDays,
  LEAVE_TYPE_CONFIG,
  type LeaveTypeKey,
} from '@/server/services/leave-policy'
import { buildLeaveRecordDocument } from '@/server/reports/leave'
import type { ReportDocument } from '@/server/reports/types'

/**
 * Loads everything the leave record needs, once.
 *
 * The printable page and the PDF download share this loader so the two copies
 * cannot drift. Authorisation stays with the caller (`requirePageAccess`), which
 * is the same guard the request page uses.
 */

interface ConcurrenceRow {
  kind: string
  person_id: string
  decision: string
  comments: string | null
  source: string
  recorded_at: string
}

function parseConcurrences(data: unknown): ConcurrenceRow[] {
  if (!Array.isArray(data)) return []
  const rows: ConcurrenceRow[] = []
  for (const value of data) {
    if (value === null || typeof value !== 'object') continue
    const row = value as Record<string, unknown>
    if (
      typeof row.kind !== 'string' ||
      typeof row.person_id !== 'string' ||
      typeof row.decision !== 'string' ||
      typeof row.recorded_at !== 'string'
    ) {
      continue
    }
    rows.push({
      kind: row.kind,
      person_id: row.person_id,
      decision: row.decision,
      comments: typeof row.comments === 'string' ? row.comments : null,
      source: typeof row.source === 'string' ? row.source : 'portal',
      recorded_at: row.recorded_at,
    })
  }
  return rows
}

function applicantKindFor(
  roles: readonly string[],
  route: 'faculty' | 'guide_chair' | 'project_lead',
): 'scholar' | 'project_staff' | 'faculty' | 'office' | 'chair' {
  if (roles.includes('chair')) return 'chair'
  if (roles.includes('office')) return 'office'
  if (roles.includes('prof')) return 'faculty'
  if (route === 'project_lead') return 'project_staff'
  return 'scholar'
}

export interface LeaveRecordReportBundle {
  doc: ReportDocument
  qrDataUrl: string
  /** Trailing reference serial, used in links. */
  tail: string
  reference: string
  title: string
  /** Active org code, for the letterhead and printed signatory lines. */
  orgCode: string | null
  orgName: string | null
}

export async function loadLeaveRecordReport(
  ref: string,
): Promise<LeaveRecordReportBundle | null> {
  const supabase = await createClient()
  const record = await getLeaveByRef(supabase, ref)
  if (!record) return null

  // The record's org context for the letterhead. Today this is CQST for every
  // row; the caller never invents a code.
  const org = await getActiveOrg()

  const year =
    record.academicYear ?? academicYearFor(new Date(`${record.startsOn}T00:00:00Z`))
  const half = academicHalfFor(record.startsOn)
  const tail = record.ref?.split('/').pop() ?? record.id

  const [names, approvalsAll, balance, applicantMeta, chainResult, directoryRow, concurrenceRpc] =
    await Promise.all([
      namesFor(
        supabase,
        [record.applicantId, record.raisedBy, record.onBehalfOf].filter(
          (id): id is string => id !== null,
        ),
      ),
      listApprovals(supabase, record.id),
      readBalance(supabase, record.applicantId, year),
      readApplicantMeta(record.applicantId),
      supabase.rpc('verify_approval_chain', { p_request: record.id }),
      supabase
        .from('directory')
        .select('department, role_title, email')
        .eq('id', record.applicantId)
        .maybeSingle(),
      supabase.rpc('leave_concurrences_for', { p_request: record.id }),
    ])

  const concurrenceRows = parseConcurrences(concurrenceRpc.data)
  const concurrenceNames = await namesFor(
    supabase,
    concurrenceRows.map((row) => row.person_id),
  )
  const taConcurrence = concurrenceRows.find((row) => row.kind === 'ta_supervisor') ?? null

  const approverNames = await namesFor(
    supabase,
    approvalsAll.map((approval) => approval.approverId),
  )

  const applicant = names.get(record.applicantId) ?? null
  const raiser = record.raisedBy ? (names.get(record.raisedBy) ?? null) : null
  const currentAttempt = approvalsAll.filter(
    (approval) => approval.attempt === record.attempt,
  )
  const headApproval = currentAttempt.at(-1) ?? null
  const chainCheck = chainResult.data?.[0]
  const chainValid = currentAttempt.length === 0 ? null : Boolean(chainCheck?.ok)
  const available = availableDays(balance)
  const typeConfig =
    record.leaveType in LEAVE_TYPE_CONFIG
      ? LEAVE_TYPE_CONFIG[record.leaveType as LeaveTypeKey]
      : null

  const route = leaveAuthorityRoute(applicantMeta.roles)
  const applicantKind = applicantKindFor(applicantMeta.roles, route)

  const verifyToken = record.publicToken ?? tail
  const verifyUrl = headApproval
    ? `${env.appUrl}/verify/${encodeURIComponent(verifyToken)}?h=${encodeURIComponent(
        headApproval.signatureHash.slice(0, 16),
      )}`
    : `${env.appUrl}/verify/${encodeURIComponent(verifyToken)}`

  const doc = buildLeaveRecordDocument({
    record: {
      reference: record.ref ?? record.id,
      status: record.status,
      academicYear: academicYearLabel(year),
      academicHalf: academicHalfLabel(half),
      attempt: record.attempt,
      leaveType: leaveTypeLabel(record.leaveType),
      startsOn: formatDay(record.startsOn),
      endsOn: formatDay(record.endsOn),
      totalDays: record.totalDays,
      halfDayStart: record.halfDayStart,
      halfDayEnd: record.halfDayEnd,
      reason: record.reason,
      destination: record.destination,
      contactDuringLeave: record.contactDuringLeave,
      leavingStation: record.leavingStation,
      taDutyHeld: record.taDutyHeld,
      taSupervisorName: record.taSupervisorName,
      taArrangement: record.taArrangement,
      apcDcNote: record.apcDcNote,
      emergencyException: record.emergencyException,
      emergencyReason: record.emergencyReason,
      priorSanctionAcknowledged: record.priorSanctionAcknowledged,
      exemptDays: record.exemptDays,
      integrityHash: record.integrityHash,
      submittedAt: formatMoment(record.submittedAt),
      decidedAt: record.decidedAt ? formatMoment(record.decidedAt) : null,
      sanctioningAuthority: sanctioningAuthorityLabel(record.sanctioningAuthority),
      countsAgainstQuota: typeConfig ? typeConfig.countsAgainstQuota : true,
    },
    applicant: {
      name: applicant?.fullName ?? 'Unknown applicant',
      rollNumber: applicantMeta.rollNumber,
      programme: applicant?.roleTitle ?? directoryRow.data?.role_title ?? null,
      department: directoryRow.data?.department ?? null,
      advisorName: applicantMeta.primaryAdvisorName,
      projectLeadName: applicantMeta.projectLeadName,
      fundingSource: applicantMeta.fundingSource,
      joinedOn: applicantMeta.joinedOn,
      email: applicant?.email ?? directoryRow.data?.email ?? null,
    },
    approvals: currentAttempt.map((approval) => ({
      stage: approval.stage,
      decision: approval.decision,
      approverName:
        approverNames.get(approval.approverId)?.fullName ?? 'Recorded approver',
      decidedAt: formatMoment(approval.decidedAt),
      comments: approval.comments,
      signatureHash: approval.signatureHash,
    })),
    balance: {
      entitled: balance.entitled,
      used: balance.used,
      pending: balance.pending,
      carryForward: balance.carryForward,
      available,
    },
    orgCode: org?.code ?? null,
    orgName: org?.name ?? null,
    statusLabel: STATUS_LABELS[record.status],
    sanctioningAuthorityKind: record.sanctioningAuthority,
    chainKind: route,
    applicantKind,
    taConcurrence: taConcurrence
      ? {
          personName:
            concurrenceNames.get(taConcurrence.person_id)?.fullName ?? 'TA Supervisor',
          decision: taConcurrence.decision,
          recordedAt: formatMoment(taConcurrence.recorded_at),
          comments: taConcurrence.comments,
        }
      : null,
    verifyUrl,
    chainHead: headApproval?.signatureHash ?? null,
    chainValid,
    proxy: isProxyRequest(record)
      ? {
          raiserName: raiser?.fullName ?? 'CQST Office',
          note: record.raisedByNote,
        }
      : null,
  })

  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    margin: 1,
    width: 240,
    color: { dark: '#0B2545', light: '#FFFFFF' },
  })

  return {
    doc,
    qrDataUrl,
    tail,
    reference: record.ref ?? record.id,
    title: `Leave record — ${daysLabel(record.totalDays)} ${leaveTypeLabel(record.leaveType)}`,
    orgCode: org?.code ?? null,
    orgName: org?.name ?? null,
  }
}
