import { orgBranding } from '@/lib/branding'

import {
  ActionButton,
  BalanceStrip,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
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
  sanctioningAuthority?: 'chair' | 'dean_academics'
  leavingStation?: boolean
  taDutyHeld?: boolean
  balance: EmailBalance
  actionUrl: string
  portalUrl: string
  /** Active org for the letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Submitted → advisor / office. The first stage: recommendation / verification
 * before Chairperson decision or Dean (Academics) forwarding (PLAN §4.2.1).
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
  sanctioningAuthority,
  leavingStation,
  taDutyHeld,
  balance,
  actionUrl,
  portalUrl,
  orgCode,
}: LeaveRequestEmailProps) {
  const org = orgBranding(orgCode)
  const authorityLabel =
    sanctioningAuthority === 'dean_academics'
      ? `Dean (Academics) via Chairperson, ${org.shortName}`
      : `Chairperson, ${org.shortName}`

  return (
    <EmailShell
      previewText={`${applicantName} submitted a request for ${leaveType} (${totalDays} day${
        totalDays === 1 ? '' : 's'
      }) awaiting your recommendation.`}
      eyebrow="Stage 1 · Action required"
      heading="Leave request awaiting your recommendation"
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear {advisorName},</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{applicantName}</strong> has submitted a leave
        request that needs your Stage 1 review. Under IIT Mandi leave rules, every request
        is recommended or verified at Stage 1 before moving to the Chairperson of{' '}
        {org.shortName}.
      </p>

      <DataTable
        rows={[
          { label: 'Leave type', value: leaveType },
          { label: 'From', value: startsOn },
          { label: 'To', value: endsOn },
          { label: 'Total days', value: String(totalDays), mono: true, emphasis: true },
          ...(sanctioningAuthority
            ? [{ label: 'Sanctioning authority', value: authorityLabel }]
            : []),
          ...(leavingStation !== undefined
            ? [
                {
                  label: 'Campus / station',
                  value: leavingStation
                    ? 'Leaving station (details in portal)'
                    : 'On campus',
                },
              ]
            : []),
          ...(taDutyHeld !== undefined
            ? [
                {
                  label: 'TA duty',
                  value: taDutyHeld ? 'Held — alternate arrangement in portal' : 'None',
                },
              ]
            : []),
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
        This link is bound to your account and expires in seven days. If you are not the
        advisor for this request, forward it to the {org.shortName} office and ignore the
        button.
      </p>
      <p style={emailStyles.small}>
        Portal:{' '}
        <a href={portalUrl} style={emailStyles.link}>
          {portalUrl}
        </a>
      </p>
    </EmailShell>
  )
}

export default LeaveRequestEmail

export const preview: LeaveRequestEmailProps = {
  reference: 'CQST/LV/2026/0042',
  applicantName: 'Ananya Sharma',
  advisorName: 'Prof. R. Venkatesan',
  leaveType: 'Personal Leave',
  startsOn: 'Mon 12 Jan 2027',
  endsOn: 'Wed 14 Jan 2027',
  totalDays: 3,
  reason: 'Attending a family function.',
  sanctioningAuthority: 'chair',
  leavingStation: true,
  taDutyHeld: false,
  balance: { entitled: 30, used: 9, pending: 3, available: 18 },
  actionUrl: `${PORTAL_URL}/api/action?t=preview-token`,
  portalUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042`,
  orgCode: 'CQST',
}
