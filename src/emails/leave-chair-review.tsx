import {
  ActionButton,
  BalanceStrip,
  DataTable,
  EmailShell,
  NoteBox,
  emailStyles,
  type EmailBalance,
} from './components'

export interface LeaveChairReviewEmailProps {
  reference: string
  applicantName: string
  advisorName: string
  leaveType: string
  startsOn: string
  endsOn: string
  totalDays: number
  reason?: string
  advisorComment?: string
  balance: EmailBalance
  actionUrl: string
  portalUrl: string
}

/**
 * Advisor approved → chair. The chair's decision is final for every request,
 * with no duration shortcut (PLAN §4.2.1).
 */
export function LeaveChairReviewEmail({
  reference,
  applicantName,
  advisorName,
  leaveType,
  startsOn,
  endsOn,
  totalDays,
  reason,
  advisorComment,
  balance,
  actionUrl,
  portalUrl,
}: LeaveChairReviewEmailProps) {
  return (
    <EmailShell
      previewText={`${advisorName} recommended ${applicantName}'s ${leaveType} request. Your decision is required.`}
      eyebrow="Action required"
      heading="Advisor recommendation recorded — chair decision required"
      reference={reference}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear Chairperson,</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{advisorName}</strong> has recommended the
        leave request below from{' '}
        <strong style={emailStyles.strong}>{applicantName}</strong>. As the deciding
        authority, your confirmation is required.
      </p>

      <DataTable
        rows={[
          { label: 'Leave type', value: leaveType },
          { label: 'From', value: startsOn },
          { label: 'To', value: endsOn },
          { label: 'Total days', value: String(totalDays), mono: true, emphasis: true },
        ]}
      />

      <p style={emailStyles.small}>Annual leave balance, in days:</p>
      <BalanceStrip balance={balance} />

      {advisorComment ? (
        <NoteBox label={`Recommendation from ${advisorName}`} text={advisorComment} />
      ) : null}
      {reason ? (
        <NoteBox label="Reason as stated by the applicant" text={reason} />
      ) : null}

      <ActionButton href={actionUrl} label="Approve, return or reject" />

      <p style={emailStyles.paragraph}>
        Approval is only recorded after you confirm on the page the button opens. A reply
        to this message is captured in the record, but a final approval or rejection is
        never applied from free text alone.
      </p>
      <p style={emailStyles.small}>
        Or open the portal:{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
      </p>
      <p style={emailStyles.small}>
        This link is bound to your account and expires in seven days.
      </p>
    </EmailShell>
  )
}

export default LeaveChairReviewEmail

export const preview: LeaveChairReviewEmailProps = {
  reference: 'CQST/LV/2026/0042',
  applicantName: 'Ananya Sharma',
  advisorName: 'Prof. R. Venkatesan',
  leaveType: 'Casual Leave',
  startsOn: 'Mon 12 Jan 2027',
  endsOn: 'Wed 14 Jan 2027',
  totalDays: 3,
  reason: 'Attending a family function in Kochi.',
  advisorComment: 'Recommended. Coursework is submitted and the group has been informed.',
  balance: { entitled: 30, used: 9, pending: 3, available: 18 },
  actionUrl: 'https://portal.example.edu/api/action?t=preview-token',
  portalUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0042',
}
