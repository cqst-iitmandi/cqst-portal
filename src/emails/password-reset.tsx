import {
  ActionButton,
  DataTable,
  EmailShell,
  PORTAL_URL,
  emailStyles,
} from './components'
import { orgBranding, orgPortalLabel } from '@/lib/branding'

export interface PasswordResetEmailProps {
  name?: string
  resetUrl: string
  expiresAt: string
  portalUrl?: string
  /** Active org for the letterhead and copy; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Single-use recovery link. The message never contains a password, and the
 * copy makes clear that an unsolicited reset changes nothing by itself.
 */
export function PasswordResetEmail({
  name,
  resetUrl,
  expiresAt,
  portalUrl,
  orgCode,
}: PasswordResetEmailProps) {
  const org = orgBranding(orgCode)
  const portalLabel = orgPortalLabel(orgCode)
  return (
    <EmailShell
      previewText={`Use the single-use link to choose a new ${portalLabel} password.`}
      eyebrow="Password reset"
      heading={`Reset your ${portalLabel} password`}
      orgCode={orgCode}
      portalUrl={portalUrl}
    >
      <p style={emailStyles.paragraph}>{name ? `Dear ${name},` : 'Hello,'}</p>
      <p style={emailStyles.paragraph}>
        A password reset was requested for this address. Use the button below to choose a
        new password. The link is single use and expires shortly.
      </p>

      <DataTable rows={[{ label: 'Link expires', value: expiresAt, mono: true }]} />

      <ActionButton href={resetUrl} label="Choose a new password" />

      <p style={emailStyles.paragraph}>
        If you did not request this, no action is needed: your password has not changed
        and the link can be ignored.
      </p>
      <p style={emailStyles.small}>
        {org.code ? org.shortName : 'The portal'} will never ask you to send a password, an
        app password or a one-time code by email.
      </p>
    </EmailShell>
  )
}

export default PasswordResetEmail

export const preview: PasswordResetEmailProps = {
  name: 'Ananya Sharma',
  resetUrl: `${PORTAL_URL}/reset-password?token=preview-token`,
  expiresAt: '09 Dec 2026, 15:02 IST',
  portalUrl: `${PORTAL_URL}/login`,
  orgCode: 'CQST',
}
