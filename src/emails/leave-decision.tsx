import { orgBranding } from '@/lib/branding'

import {
  ActionButton,
  BalanceStrip,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
  StatusLine,
  emailStyles,
  type EmailBalance,
} from './components'

export type LeaveDecision = 'approved' | 'rejected' | 'returned'

export interface LeaveDecisionEmailProps {
  reference: string
  applicantName: string
  leaveType: string
  startsOn: string
  endsOn: string
  totalDays: number
  decision: LeaveDecision
  decidedBy: string
  decidedAt?: string
  decisionNote?: string
  sanctioningAuthority?: 'chair' | 'dean_academics'
  leavingStation?: boolean
  taDutyHeld?: boolean
  balance: EmailBalance
  /** Present for `returned`, where the applicant must edit and resubmit. */
  actionUrl?: string
  /** Optional direct link to `/leave/[ref]/record` on approval. */
  recordUrl?: string
  portalUrl: string
  /** Active org for the letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
}

const DECISION_COPY: Record<
  LeaveDecision,
  {
    heading: string
    eyebrow: string
    status: string
    tone: 'success' | 'warning' | 'danger'
  }
> = {
  approved: {
    heading: 'Your leave request is approved',
    eyebrow: 'Decision recorded',
    status: 'Approved',
    tone: 'success',
  },
  rejected: {
    heading: 'Your leave request was not approved',
    eyebrow: 'Decision recorded',
    status: 'Rejected',
    tone: 'danger',
  },
  returned: {
    heading: 'Your leave request was returned for changes',
    eyebrow: 'Action required',
    status: 'Returned for changes',
    tone: 'warning',
  },
}

/** Final outcome for the applicant, with the decision reason in full. */
export function LeaveDecisionEmail({
  reference,
  applicantName,
  leaveType,
  startsOn,
  endsOn,
  totalDays,
  decision,
  decidedBy,
  decidedAt,
  decisionNote,
  sanctioningAuthority,
  leavingStation,
  taDutyHeld,
  balance,
  actionUrl,
  recordUrl,
  portalUrl,
  orgCode,
}: LeaveDecisionEmailProps) {
  const copy = DECISION_COPY[decision]
  const org = orgBranding(orgCode)
  const authorityLabel =
    sanctioningAuthority === 'dean_academics'
      ? `Endorsed by Chairperson, ${org.shortName} (for Dean (Academics) sanction)`
      : `Sanctioned by Chairperson, ${org.shortName}`
  const approvedRecordUrl = recordUrl ?? `${portalUrl.replace(/\/+$/, '')}/record`

  return (
    <EmailShell
      previewText={`${copy.status}: ${leaveType}, ${totalDays} day${
        totalDays === 1 ? '' : 's'
      } (${reference}).`}
      eyebrow={copy.eyebrow}
      heading={copy.heading}
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear {applicantName},</p>

      <StatusLine label="Decision" value={copy.status} tone={copy.tone} />

      {decision === 'approved' ? (
        <p style={emailStyles.paragraph}>
          The leave is now recorded ({authorityLabel}). Once approved, the dates are
          frozen: a change must be raised as a cancellation and a new request, so the
          record always shows what was actually approved.
        </p>
      ) : null}

      {decision === 'rejected' ? (
        <p style={emailStyles.paragraph}>
          The Chairperson has recorded this request as not approved. The reason, if one
          was given, appears below exactly as written.
        </p>
      ) : null}

      {decision === 'returned' ? (
        <p style={emailStyles.paragraph}>
          The request has been reopened for editing. Your original submission and this
          decision are both preserved in the record — nothing has been overwritten.
        </p>
      ) : null}

      <DataTable
        rows={[
          { label: 'Leave type', value: leaveType },
          { label: 'From', value: startsOn },
          { label: 'To', value: endsOn },
          { label: 'Total days', value: String(totalDays), mono: true, emphasis: true },
          ...(sanctioningAuthority
            ? [{ label: 'Authority', value: authorityLabel }]
            : []),
          ...(leavingStation !== undefined
            ? [
                {
                  label: 'Campus / station',
                  value: leavingStation ? 'Leaving station' : 'On campus',
                },
              ]
            : []),
          ...(taDutyHeld !== undefined
            ? [
                {
                  label: 'TA duty',
                  value: taDutyHeld ? 'Alternate arrangement recorded' : 'None',
                },
              ]
            : []),
          { label: 'Decided by', value: decidedBy },
          ...(decidedAt ? [{ label: 'Decided at', value: decidedAt, mono: true }] : []),
        ]}
      />

      <p style={emailStyles.small}>Annual leave balance, in days:</p>
      <BalanceStrip balance={balance} />

      {decisionNote ? (
        <NoteBox label="Reason as recorded by the approver" text={decisionNote} />
      ) : null}

      {decision === 'returned' && actionUrl ? (
        <ActionButton href={actionUrl} label="Edit and resubmit" />
      ) : null}

      {decision === 'approved' ? (
        <ActionButton href={approvedRecordUrl} label="View official decision record" />
      ) : null}

      {decision === 'rejected' ? (
        <p style={emailStyles.paragraph}>
          If you believe this decision is wrong, contact the {org.shortName} office. Replying
          to this message records your reply in the file, but it does not change the
          decision by itself.
        </p>
      ) : null}

      <p style={emailStyles.small}>
        The complete record, including every message and hash, is available at{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
        .
      </p>
    </EmailShell>
  )
}

export default LeaveDecisionEmail

const basePreview: LeaveDecisionEmailProps = {
  reference: 'CQST/LV/2026/0042',
  applicantName: 'Ananya Sharma',
  leaveType: 'Personal Leave',
  startsOn: 'Mon 12 Jan 2027',
  endsOn: 'Wed 14 Jan 2027',
  totalDays: 3,
  decision: 'approved',
  decidedBy: 'Prof. Meera Iyer, Chairperson',
  decidedAt: '09 Dec 2026, 10:42 IST',
  decisionNote: 'Approved. Please inform the group before travelling.',
  sanctioningAuthority: 'chair',
  leavingStation: true,
  taDutyHeld: false,
  balance: { entitled: 30, used: 12, pending: 0, available: 18 },
  portalUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042`,
  orgCode: 'CQST',
}

export const preview: LeaveDecisionEmailProps = {
  ...basePreview,
  recordUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042/record`,
}

export const previewApproved = preview

export const previewRejected: LeaveDecisionEmailProps = {
  ...basePreview,
  decision: 'rejected',
  decisionNote:
    'The dates overlap a mandatory coursework review. Please apply for the following week.',
  balance: { entitled: 30, used: 9, pending: 0, available: 21 },
}

export const previewReturned: LeaveDecisionEmailProps = {
  ...basePreview,
  decision: 'returned',
  decidedBy: 'Prof. R. Venkatesan, Faculty Advisor',
  decisionNote: 'Please attach the conference invitation before resubmitting.',
  actionUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042/edit`,
  balance: { entitled: 30, used: 9, pending: 3, available: 18 },
}
