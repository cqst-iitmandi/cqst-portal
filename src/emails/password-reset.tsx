import { ActionButton, DataTable, EmailShell, emailStyles } from './components'

export interface PasswordResetEmailProps {
  name?: string
  resetUrl: string
  expiresAt: string
  portalUrl?: string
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
}: PasswordResetEmailProps) {
  return (
    <EmailShell
      previewText="Use the single-use link to choose a new CQST Portal password."
      eyebrow="Password reset"
      heading="Reset your CQST Portal password"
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
        CQST will never ask you to send a password, an app password or a one-time code by
        email.
      </p>
    </EmailShell>
  )
}

export default PasswordResetEmail

export const preview: PasswordResetEmailProps = {
  name: 'Ananya Sharma',
  resetUrl: 'https://portal.example.edu/reset-password?token=preview-token',
  expiresAt: '09 Dec 2026, 15:02 IST',
  portalUrl: 'https://portal.example.edu/login',
}
