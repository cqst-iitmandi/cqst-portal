import { orgBranding, orgDisplayName } from '@/lib/branding'
import type { ReportDocument, ReportField, ReportSignature } from './types'

/**
 * Leave decision record — the IIT Mandi scholar leave form.
 *
 * Pure: the caller (the record page or the PDF route) supplies already-formatted
 * labels and the resolved balance. No database client, no clock, so the page and
 * the download always describe the same facts.
 */

export type LeaveReportStatus =
  | 'draft'
  | 'submitted'
  | 'advisor_review'
  | 'chair_review'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'withdrawn'
  | 'active'
  | 'completed'
  | 'cancelled'

export interface LeaveReportApplicant {
  name: string
  rollNumber?: string | null
  programme?: string | null
  department?: string | null
  advisorName?: string | null
  projectLeadName?: string | null
  fundingSource?: string | null
  joinedOn?: string | null
  email?: string | null
}

/** The person the printed form describes; drives the field and signature blocks. */
export type LeaveApplicantKind = 'scholar' | 'project_staff' | 'faculty' | 'office' | 'chair'

/** The decided chain: single-stage PI, office -> chair, or guide -> chair. */
export type LeaveChainKind = 'project_lead' | 'faculty' | 'guide_chair'

export interface LeaveReportApproval {
  stage: number
  decision: string
  approverName: string
  decidedAt: string
  comments?: string | null
  signatureHash?: string | null
}

export interface LeaveReportBalance {
  entitled: number
  used: number
  pending: number
  carryForward: number
  available: number
}

export interface LeaveReportRecord {
  reference: string
  status: LeaveReportStatus
  academicYear: string
  academicHalf: string
  attempt: number
  leaveType: string
  startsOn: string
  endsOn: string
  totalDays: number
  halfDayStart: boolean
  halfDayEnd: boolean
  reason: string
  destination: string | null
  contactDuringLeave: string | null
  leavingStation: boolean
  taDutyHeld: boolean
  taSupervisorName: string | null
  taArrangement: string | null
  apcDcNote: string | null
  emergencyException: boolean
  emergencyReason: string | null
  priorSanctionAcknowledged: boolean
  /** Weekend/holiday days the office exempted from quota. */
  exemptDays?: number
  submittedAt: string
  decidedAt: string | null
  sanctioningAuthority: string
  countsAgainstQuota: boolean
  /** Request-level content seal written at submission (0058). */
  integrityHash?: string | null
}

export interface LeaveProxyNote {
  raiserName: string
  note?: string | null
}

export interface LeaveRecordInput {
  record: LeaveReportRecord
  applicant: LeaveReportApplicant
  approvals: LeaveReportApproval[]
  balance: LeaveReportBalance
  statusLabel: string
  verifyUrl: string
  /**
   * Raw `leave_requests.sanctioning_authority`. When the ordinance reserves the
   * sanction above the chair (`dean_academics`), the record prints the external
   * sanction block. The platform records the chair's endorsement only.
   */
  sanctioningAuthorityKind?: 'chair' | 'dean_academics'
  /** Active org code for the letterhead and signatory lines; CQST when omitted. */
  orgCode?: string | null
  /** Printed org line override; derived from `orgCode` when not supplied. */
  orgName?: string | null
  chainHead?: string | null
  chainValid?: boolean | null
  proxy?: LeaveProxyNote | null
  /** Who the form is for; defaults to a scholar. */
  applicantKind?: LeaveApplicantKind
  /** The chain that was decided; defaults from `applicantKind`. */
  chainKind?: LeaveChainKind
  /** Recorded TA supervisor/incharge concurrence, when one exists. */
  taConcurrence?: {
    personName: string
    decision: string
    recordedAt: string
    comments?: string | null
  } | null
}

const DASH = '—'

function value(input: string | null | undefined): string {
  const trimmed = input?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : DASH
}

function tone(status: LeaveReportStatus): ReportDocument['status']['tone'] {
  if (status === 'approved' || status === 'active' || status === 'completed') {
    return 'approved'
  }
  if (status === 'rejected') return 'rejected'
  if (status === 'draft' || status === 'withdrawn' || status === 'cancelled') {
    return 'neutral'
  }
  if (status === 'returned') return 'neutral'
  return 'pending'
}

function halfDayMarks(record: LeaveReportRecord): string {
  const marks = [
    record.halfDayStart ? 'Start half-day' : null,
    record.halfDayEnd ? 'End half-day' : null,
  ].filter((entry): entry is string => entry !== null)
  return marks.length > 0 ? marks.join(', ') : 'None'
}

function pluralDays(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

export function buildLeaveRecordDocument(input: LeaveRecordInput): ReportDocument {
  const { record, applicant, approvals, balance } = input
  const org = orgBranding(input.orgCode)
  const orgName = input.orgName?.trim() || orgDisplayName(org.code)
  const deanSanctioned = input.sanctioningAuthorityKind === 'dean_academics'
  const applicantKind: LeaveApplicantKind = input.applicantKind ?? 'scholar'
  const chainKind: LeaveChainKind =
    input.chainKind ?? (applicantKind === 'project_staff' ? 'project_lead' : 'guide_chair')
  const singleStage = chainKind === 'project_lead'
  const isChairApplicant = applicantKind === 'chair'

  const currentAttempt = approvals.filter(
    (approval) => approval.stage > 0 && approval.stage <= 2,
  )
  const stageOne = currentAttempt.find((approval) => approval.stage === 1) ?? null
  const stageTwo = currentAttempt.find((approval) => approval.stage === 2) ?? null

  const applicantLabel = applicantKind === 'scholar' ? 'Name of student' : 'Name of applicant'

  const applicantFields: ReportField[] = [
    { label: applicantLabel, value: applicant.name },
    { label: 'Roll number', value: value(applicant.rollNumber) },
    { label: 'Programme / designation', value: value(applicant.programme) },
    { label: 'School / Department', value: value(applicant.department) },
  ]

  if (chainKind === 'project_lead') {
    applicantFields.push({
      label: 'Project PI (final authority)',
      value: value(applicant.projectLeadName ?? stageOne?.approverName),
    })
  } else if (chainKind === 'guide_chair') {
    applicantFields.push({
      label: 'Thesis advisor (guide)',
      value: value(applicant.advisorName),
    })
  }

  applicantFields.push(
    { label: 'Funding source', value: value(applicant.fundingSource) },
    { label: 'Date of joining', value: value(applicant.joinedOn) },
    { label: 'Institute email', value: value(applicant.email) },
  )

  const leaveFields: ReportField[] = [
    { label: 'Leave applied for', value: record.leaveType },
    { label: 'Academic year', value: `${record.academicYear} · ${record.academicHalf}` },
    { label: 'From', value: record.startsOn },
    { label: 'To', value: record.endsOn },
    { label: 'Total days', value: pluralDays(record.totalDays) },
    { label: 'Half-day marks', value: halfDayMarks(record) },
    {
      label: 'Sanctioning authority',
      value: singleStage ? 'Project PI — final decision' : record.sanctioningAuthority,
    },
    {
      label: 'Quota',
      value: record.countsAgainstQuota
        ? 'Drawn from the 30-day Personal Leave quota'
        : 'Separate pool — does not deduct from Personal Leave',
    },
  ]

  if ((record.exemptDays ?? 0) > 0) {
    leaveFields.push({
      label: 'Weekend / holiday exemption',
      value: `${record.exemptDays} day(s) excluded from the chargeable total by the office`,
    })
  }

  const contactFields: ReportField[] = [
    {
      label: 'Leaving station',
      value: record.leavingStation ? 'Yes — leaving campus' : 'No — remaining on campus',
    },
    { label: 'Destination', value: value(record.destination) },
    { label: 'Contact during leave', value: value(record.contactDuringLeave) },
    { label: 'TA duty held', value: record.taDutyHeld ? 'Yes' : 'No' },
    { label: 'TA supervisor', value: value(record.taSupervisorName) },
    { label: 'Alternate TA arrangement', value: value(record.taArrangement) },
  ]

  if (record.apcDcNote) {
    contactFields.push({ label: 'APC / DC note', value: record.apcDcNote })
  }

  const approvalRows: string[][] = approvals.map((approval) => [
    String(approval.stage),
    approval.approverName,
    approval.decision.toUpperCase(),
    approval.decidedAt,
    approval.signatureHash ? `sig:${approval.signatureHash.slice(0, 12)}` : DASH,
  ])

  const signatureHash = stageTwo?.signatureHash ?? stageOne?.signatureHash ?? null
  const chairEndorsed =
    stageTwo !== null && ['approved', 'active', 'completed'].includes(record.status)

  const chairSignature = stageTwo
    ? {
        name: stageTwo.approverName,
        detail: `${stageTwo.decision.toUpperCase()} · ${stageTwo.decidedAt}`,
        signature: stageTwo.signatureHash?.slice(0, 12),
      }
    : {
        name: 'Pending sanction',
        detail: singleStage
          ? 'No chair stage on this route'
          : `Chairperson, ${org.shortName}`,
      }

  const stageOneSignature: ReportSignature = singleStage
    ? {
        title: 'Project PI — final decision',
        name: stageOne?.approverName ?? applicant.projectLeadName ?? 'Pending',
        detail: stageOne
          ? `${stageOne.decision.toUpperCase()} · ${stageOne.decidedAt}`
          : 'Signature & date',
        ...(stageOne?.signatureHash
          ? { signature: stageOne.signatureHash.slice(0, 12) }
          : {}),
      }
    : chainKind === 'faculty'
      ? {
          title: 'Office verification',
          name: stageOne?.approverName ?? `${org.shortName} Office`,
          detail: stageOne
            ? `${stageOne.decision.toUpperCase()} · ${stageOne.decidedAt}`
            : 'Signature & date',
          ...(stageOne?.signatureHash
            ? { signature: stageOne.signatureHash.slice(0, 12) }
            : {}),
        }
      : {
          title: 'Thesis Advisor',
          name: stageOne?.approverName ?? applicant.advisorName ?? 'Pending',
          detail: stageOne
            ? `${stageOne.decision.toUpperCase()} · ${stageOne.decidedAt}`
            : 'Signature & date',
          ...(stageOne?.signatureHash
            ? { signature: stageOne.signatureHash.slice(0, 12) }
            : {}),
        }

  const signatures: ReportSignature[] = [
    {
      title: applicantKind === 'scholar' ? 'Student / Applicant' : 'Applicant',
      name: applicant.name,
      detail: `${value(applicant.rollNumber)} · ${value(applicant.programme)}`,
    },
    stageOneSignature,
    ...(singleStage
      ? []
      : [
          {
            title: isChairApplicant
              ? 'Institute sanction recorded (out of scope)'
              : chairEndorsed
                ? `Chairperson, ${org.shortName}`
                : `Chairperson, ${org.shortName} (pending)`,
            name: chairSignature.name,
            detail: chairSignature.detail,
            ...(chairSignature.signature
              ? { signature: chairSignature.signature }
              : {}),
          } satisfies ReportSignature,
        ]),
    {
      title: 'Teaching Assistant Supervisor',
      name: record.taDutyHeld
        ? (input.taConcurrence?.personName ??
          record.taSupervisorName ??
          'Supervisor')
        : 'Not applicable',
      detail: record.taDutyHeld
        ? input.taConcurrence
          ? `${input.taConcurrence.decision.toUpperCase()} · ${input.taConcurrence.recordedAt}`
          : 'Concurrence pending — not a decision stage'
        : 'No TA duty held for this period',
    },
  ]

  const officeRow = [
    `${record.startsOn} – ${record.endsOn} (${pluralDays(record.totalDays)})`,
    `${balance.available} days`,
    record.status === 'approved' ||
    record.status === 'active' ||
    record.status === 'completed'
      ? `${balance.available} days after this sanction`
      : 'Not applicable — sanction pending',
  ]

  const certification: string[] = [
    `Certified that the particulars above are a true extract of the leave request recorded in the ${org.shortName} Portal and its append-only ledger.`,
    'This form is valid only when the sanction line is signed and the verification seal matches the chain head printed below.',
  ]
  if (input.chainValid === true) {
    certification.push('Approval hash chain verified at the time of printing.')
  } else if (input.chainValid === false) {
    certification.push(
      `Approval hash chain could not be verified. Treat this copy as unconfirmed and contact the ${org.shortName} office.`,
    )
  } else {
    certification.push('No signed decision has been recorded yet.')
  }
  if (input.proxy) {
    certification.push(
      `Entered by ${input.proxy.raiserName} on behalf of the applicant.${
        input.proxy.note ? ` Note: "${input.proxy.note}"` : ''
      }`,
    )
  }

  const sections: ReportDocument['sections'] = [
    { title: 'Applicant Particulars', fields: applicantFields },
    { title: 'Leave Applied For', fields: leaveFields },
    { title: 'Campus Departure, TA Duty & Contact', fields: contactFields },
    {
      title: 'Reason for Leave',
      paragraphs: [
        { label: 'Reason as stated by the applicant', text: record.reason },
        ...(record.emergencyException && record.emergencyReason
          ? [
              {
                label: 'Emergency notice exception (< 10 days)',
                text: record.emergencyReason,
              },
            ]
          : []),
        {
          label: 'Declaration (Clause 1)',
          text: record.priorSanctionAcknowledged
            ? 'The applicant declared that they will not leave the campus or station before official sanction.'
            : 'The prior-sanction declaration was not acknowledged on the request.',
        },
      ],
    },
    {
      title: 'Approval Trail',
      table: {
        columns: [
          { label: 'Stage' },
          { label: 'Authority' },
          { label: 'Decision' },
          { label: 'Date' },
          { label: 'Signature' },
        ],
        rows: approvalRows,
        emptyText: 'No decision has been recorded yet.',
      },
    },
    {
      title: 'Balance at the Time of Decision',
      fields: [
        { label: 'Entitled (days)', value: String(balance.entitled) },
        { label: 'Carry forward (days)', value: String(balance.carryForward) },
        { label: 'Used (days)', value: String(balance.used) },
        { label: 'Pending (days)', value: String(balance.pending) },
        { label: 'Available (days)', value: String(balance.available) },
        { label: 'Recorded at', value: record.decidedAt ?? 'Not decided' },
      ],
    },
  ]

  const formTitle =
    applicantKind === 'scholar'
      ? 'Leave Form for M.S./Ph.D. Scholars'
      : applicantKind === 'project_staff'
        ? 'Leave Form for Project Staff'
        : 'Leave Form for Faculty and Staff'

  return {
    reference: record.reference,
    formTitle,
    subtitle: `${orgName} — official leave application and decision record`,
    orgName,
    ordinance: 'Ordinance Ref. IITMandi/Acad/Notf./2022/4706-13',
    status: { label: input.statusLabel, tone: tone(record.status) },
    meta: [
      { label: 'Academic year', value: record.academicYear },
      { label: 'Attempt', value: String(record.attempt) },
      { label: 'Submitted', value: record.submittedAt },
      { label: 'Sanction', value: record.decidedAt ?? 'Pending' },
      { label: 'Days', value: String(record.totalDays) },
      {
        label: 'Chain',
        value: singleStage
          ? 'Project PI — final'
          : isChairApplicant
            ? 'Office → institute sanction (out of scope)'
            : 'Guide/office → chair',
      },
      ...(record.integrityHash
        ? [{ label: 'Request seal', value: `seal:${record.integrityHash.slice(0, 12)}` }]
        : []),
    ],
    sections,
    signatures,
    officeUse: {
      title: 'For School Office Use',
      table: {
        columns: [
          { label: 'Leave availed' },
          { label: 'Leave available' },
          { label: 'Balance if approved' },
        ],
        rows: [officeRow],
      },
      signatures: [
        {
          title: 'Dealing Assistant / Office Staff',
          name: `${org.shortName} Office`,
          detail: 'Signature & date',
        },
        ...(singleStage
          ? []
          : [
              {
                title: isChairApplicant
                  ? 'Institute sanction recorded (out of scope)'
                  : record.sanctioningAuthority.includes('Dean')
                    ? `Chairperson, ${org.shortName} (endorse & forward)`
                    : `Chairperson, ${org.shortName} (sanction)`,
                name: chairSignature.name,
                detail: chairSignature.detail,
                ...(chairSignature.signature
                  ? { signature: chairSignature.signature }
                  : {}),
              } satisfies ReportSignature,
            ]),
      ],
      note: record.taDutyHeld
        ? 'TA duty concurrence is recorded separately and does not replace the guide/PI recommendation or the chair decision.'
        : undefined,
    },
    ...(deanSanctioned && chairEndorsed
      ? {
          externalSanction: {
            title: 'Dean (Academics)',
            note: isChairApplicant
              ? 'The Chairperson\u2019s own leave is outside the chair\u2019s authority. The platform records the office verification and the institute sanction reference; the Dean (Academics) remains the external sanctioning authority.'
              : 'Chair endorsement recorded; institute sanction pending/attached. The platform records the chair\u2019s endorsement and does not model the external authority.',
          },
        }
      : {}),
    certification,
    footer: {
      ...(input.chainHead ? { hash: input.chainHead } : {}),
      verifyUrl: input.verifyUrl,
      note: signatureHash
        ? 'The verification seal is a zero-PII check of the approval chain.'
        : 'This copy is not a sanction until the office signs it.',
    },
  }
}
