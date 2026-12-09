import { ActionButton, DataTable, EmailShell, emailStyles } from './components'

export interface InvitationEmailProps {
  inviteeName?: string
  inviterName: string
  roleLabel: string
  acceptUrl: string
  expiresAt: string
  portalUrl?: string
}

/**
 * Invitation-only onboarding (PLAN §3.3). The link is single use and expires;
 * the email carries no password and no account detail beyond the role label.
 */
export function InvitationEmail({
  inviteeName,
  inviterName,
  roleLabel,
  acceptUrl,
  expiresAt,
  portalUrl,
}: InvitationEmailProps) {
  return (
    <EmailShell
      previewText={`${inviterName} invited you to the CQST Portal as ${roleLabel}.`}
      eyebrow="Invitation"
      heading="You are invited to the CQST Portal"
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>
        {inviteeName ? `Dear ${inviteeName},` : 'Hello,'}
      </p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{inviterName}</strong> has invited you to the
        CQST Portal for academic leave, events and centre communications. Access is by
        invitation only.
      </p>

      <DataTable
        rows={[
          { label: 'Invited by', value: inviterName },
          { label: 'Role', value: roleLabel },
          { label: 'Expires', value: expiresAt, mono: true },
        ]}
      />

      <ActionButton href={acceptUrl} label="Accept invitation" />

      <p style={emailStyles.paragraph}>
        You will be asked to set a password and enrol a second factor before the account
        becomes active. Nobody at CQST will ever ask you for that password by email.
      </p>
      <p style={emailStyles.small}>
        The invitation is single use. If you were not expecting it, ignore this message
        and tell the CQST office.
      </p>
    </EmailShell>
  )
}

export default InvitationEmail

export const preview: InvitationEmailProps = {
  inviteeName: 'Ananya Sharma',
  inviterName: 'Prof. Meera Iyer, Chairperson',
  roleLabel: 'PhD Scholar',
  acceptUrl: 'https://portal.example.edu/invite/preview-token',
  expiresAt: '12 Dec 2026, 18:00 IST',
  portalUrl: 'https://portal.example.edu/login',
}
