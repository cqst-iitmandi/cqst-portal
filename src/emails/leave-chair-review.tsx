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
 * Advisor approved → chair. The chair's decision/endorsement is required at
 * Stage 2 for every request (PLAN §4.2.1).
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
  sanctioningAuthority,
  leavingStation,
  taDutyHeld,
  balance,
  actionUrl,
  portalUrl,
  orgCode,
}: LeaveChairReviewEmailProps) {
  const org = orgBranding(orgCode)
  const isDeanForward = sanctioningAuthority === 'dean_academics'
  const authorityLabel = isDeanForward
    ? `Dean (Academics) — endorse & forward via Chairperson, ${org.shortName}`
    : `Chairperson, ${org.shortName}`

  return (
    <EmailShell
      previewText={`${advisorName} recommended ${applicantName}'s ${leaveType} request. Your decision is required.`}
      eyebrow="Stage 2 · Action required"
      heading={
        isDeanForward
          ? 'Stage 1 recorded — chair endorsement required for Dean (Academics)'
          : 'Advisor recommendation recorded — chair decision required'
      }
      reference={reference}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>Dear Chairperson,</p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{advisorName}</strong> has recorded Stage 1
        recommendation for the leave request below from{' '}
        <strong style={emailStyles.strong}>{applicantName}</strong>.{' '}
        {isDeanForward
          ? 'Your endorsement is required before forwarding for Dean (Academics) sanction.'
          : 'As the sanctioning authority, your confirmation is required.'}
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

      {advisorComment ? (
        <NoteBox label={`Recommendation from ${advisorName}`} text={advisorComment} />
      ) : null}
      {reason ? (
        <NoteBox label="Reason as stated by the applicant" text={reason} />
      ) : null}

      <ActionButton
        href={actionUrl}
        label={isDeanForward ? 'Endorse, return or reject' : 'Approve, return or reject'}
      />

      <p style={emailStyles.paragraph}>
        Approval is only recorded after you confirm on the page the button opens. A reply
        to this message is captured in the record, but a final approval or rejection is
        never applied from free text alone.
      </p>
      <p style={emailStyles.small}>
        This link is bound to your account and expires in seven days.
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

export default LeaveChairReviewEmail

export const preview: LeaveChairReviewEmailProps = {
  reference: 'CQST/LV/2026/0042',
  applicantName: 'Ananya Sharma',
  advisorName: 'Prof. R. Venkatesan',
  leaveType: 'Personal Leave',
  startsOn: 'Mon 12 Jan 2027',
  endsOn: 'Wed 14 Jan 2027',
  totalDays: 3,
  reason: 'Attending a family function.',
  advisorComment: 'Recommended. Coursework is submitted and the group has been informed.',
  sanctioningAuthority: 'chair',
  leavingStation: true,
  taDutyHeld: false,
  balance: { entitled: 30, used: 9, pending: 3, available: 18 },
  actionUrl: `${PORTAL_URL}/api/action?t=preview-token`,
  portalUrl: `${PORTAL_URL}/leave/CQST-LV-2026-0042`,
  orgCode: 'CQST',
}
