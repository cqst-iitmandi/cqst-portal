import {
  ActionButton,
  BalanceStrip,
  DataTable,
  EmailShell,
  NoteBox,
  emailStyles,
  type EmailBalance,
} from './components'

export interface LeaveRequestEmailProps {
  reference: string
  applicantName: string
  advisorName: string
  leaveType: string
  startsOn: string
  endsOn: string
  totalDays: number
  reason?: string
  balance: EmailBalance
  actionUrl: string
  portalUrl: string
}

/**
 * Submitted → advisor. The first stage: the advisor's approval is a
 * recommendation, the chair makes the decision (PLAN §4.2.1).
 */
export function LeaveRequestEmail({
  reference,
  applicantName,
  advisorName,
  leaveType,
  startsOn,
  endsOn,
  totalDays,
  reason,
  balance,
  actionUrl,
  portalUrl,
}: LeaveRequestEmailProps) {
  return (
    <EmailShell
      previewText={`${applicantName} submitted a request for ${leaveType} (${totalDays} day${
        totalDays === 1 ? '' : 's'
      }) awaiting your recommendation.`}
      eyebrow="Action required"
      heading="Leave request awaiting your recommendation"
      reference={reference}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear {advisorName},</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{applicantName}</strong> has submitted a leave
        request that needs your recommendation. Every request is recommended by the
        faculty advisor and then decided by the Chairperson of CQST.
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

      {reason ? (
        <NoteBox label="Reason as stated by the applicant" text={reason} />
      ) : null}

      <ActionButton href={actionUrl} label="Review and decide" />

      <p style={emailStyles.paragraph}>
        The button opens a confirmation page. Nothing is recorded until you confirm there,
        because mail scanners pre-fetch links and must never be able to approve a request.
      </p>
      <p style={emailStyles.small}>
        Or open the portal:{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
      </p>
      <p style={emailStyles.small}>
        This link is bound to your account and expires in seven days. If you are not the
        advisor for this request, forward it to the CQST office and ignore the button.
      </p>
    </EmailShell>
  )
}

export default LeaveRequestEmail

export const preview: LeaveRequestEmailProps = {
  reference: 'CQST/LV/2026/0042',
  applicantName: 'Ananya Sharma',
  advisorName: 'Prof. R. Venkatesan',
  leaveType: 'Casual Leave',
  startsOn: 'Mon 12 Jan 2027',
  endsOn: 'Wed 14 Jan 2027',
  totalDays: 3,
  reason: 'Attending a family function in Kochi.',
  balance: { entitled: 30, used: 9, pending: 3, available: 18 },
  actionUrl: 'https://portal.example.edu/api/action?t=preview-token',
  portalUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0042',
}
