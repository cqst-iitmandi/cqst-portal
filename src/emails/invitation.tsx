import {
  ActionButton,
  DataTable,
  EmailShell,
  PORTAL_URL,
  emailStyles,
} from './components'
import { orgBranding, orgPortalLabel } from '@/lib/branding'

export interface InvitationEmailProps {
  inviteeName?: string
  inviterName: string
  roleLabel: string
  acceptUrl: string
  expiresAt: string
  portalUrl?: string
  /** Active org for the letterhead and copy; neutral "Portal" when omitted. */
  orgCode?: string | null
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
  orgCode,
}: InvitationEmailProps) {
  const org = orgBranding(orgCode)
  const portalLabel = orgPortalLabel(orgCode)
  const officeLabel = org.code ? `the ${org.shortName} office` : 'your office'
  return (
    <EmailShell
      previewText={`${inviterName} invited you to the ${portalLabel} as ${roleLabel}.`}
      eyebrow="Invitation"
      heading={`You are invited to the ${portalLabel}`}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>
        {inviteeName ? `Dear ${inviteeName},` : 'Hello,'}
      </p>
      <p style={emailStyles.paragraph}>
        <strong style={emailStyles.strong}>{inviterName}</strong> has invited you to the{' '}
        {portalLabel} for academic leave, events and portal communications. Access is by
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
        becomes active. Nobody at {org.code ? org.shortName : 'the portal'} will ever ask
        you for that password by email.
      </p>
      <p style={emailStyles.small}>
        The invitation is single use. If you were not expecting it, ignore this message
        and tell {officeLabel}.
      </p>
    </EmailShell>
  )
}

export default InvitationEmail

export const preview: InvitationEmailProps = {
  inviteeName: 'Ananya Sharma',
  inviterName: 'Prof. Meera Iyer, Chairperson',
  roleLabel: 'PhD Scholar',
  acceptUrl: `${PORTAL_URL}/invite/preview-token`,
  expiresAt: '12 Dec 2026, 18:00 IST',
  portalUrl: `${PORTAL_URL}/login`,
  orgCode: 'CQST',
}
