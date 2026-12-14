import {
  ActionButton,
  DataTable,
  EmailShell,
  NoteBox,
  PORTAL_URL,
  emailFonts,
  emailPalette,
  emailStyles,
} from './components'
import { orgBranding, orgPortalLabel } from '@/lib/branding'

export interface AccountCreatedEmailProps {
  name?: string
  /** The address the office created; the message goes to this mailbox. */
  accountEmail: string
  /** Generated temporary password, shown once and never stored in clear text. */
  temporaryPassword: string
  signInUrl: string
  roleLabel?: string
  expiresAt?: string
  portalUrl?: string
  /** Active org for the letterhead and copy; neutral "Portal" when omitted. */
  orgCode?: string | null
}

/**
 * Account created by the office.
 *
 * This is the one message that must carry a credential, because there is no
 * other channel to the new member. The copy is explicit that it is temporary,
 * that the portal never asks for it by email again, and that it must be
 * changed at first sign-in.
 */
export function AccountCreatedEmail({
  name,
  accountEmail,
  temporaryPassword,
  signInUrl,
  roleLabel,
  expiresAt,
  portalUrl,
  orgCode,
}: AccountCreatedEmailProps) {
  const org = orgBranding(orgCode)
  const portalLabel = orgPortalLabel(orgCode)
  const officeLabel = org.code ? `the ${org.shortName} office` : 'your office'
  return (
    <EmailShell
      previewText={`Your ${portalLabel} account is ready. Sign in with the temporary password and change it.`}
      eyebrow="Account created"
      heading={`Your ${portalLabel} account is ready`}
      orgCode={orgCode}
      portalUrl={portalUrl ?? PORTAL_URL}
    >
      <p style={emailStyles.paragraph}>{name ? `Dear ${name},` : 'Hello,'}</p>
      <p style={emailStyles.paragraph}>
        {org.code ? `The ${org.shortName} office has` : 'The office has'} created an
        account for you. Use the details below to sign in for the first time, then choose
        a new password immediately.
      </p>

      <DataTable
        rows={[
          { label: 'Sign-in address', value: accountEmail, mono: true },
          ...(roleLabel ? [{ label: 'Role', value: roleLabel }] : []),
          ...(expiresAt
            ? [{ label: 'Temporary password valid until', value: expiresAt, mono: true }]
            : []),
        ]}
      />

      <table
        role="presentation"
        width="100%"
        cellPadding={0}
        cellSpacing={0}
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          margin: '6px 0 8px',
          backgroundColor: emailPalette.cream,
          border: `1px solid ${emailPalette.line}`,
          borderLeft: `3px solid ${emailPalette.gold}`,
        }}
      >
        <tbody>
          <tr>
            <td style={{ padding: '12px 14px' }}>
              <div
                style={{
                  fontFamily: emailFonts.mono,
                  fontSize: '8px',
                  letterSpacing: '0.16em',
                  textTransform: 'uppercase',
                  color: emailPalette.goldText,
                }}
              >
                Temporary password
              </div>
              <div
                style={{
                  marginTop: '7px',
                  fontFamily: emailFonts.mono,
                  fontSize: '15px',
                  letterSpacing: '0.06em',
                  color: emailPalette.navy,
                  wordBreak: 'break-all',
                }}
              >
                {temporaryPassword}
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <ActionButton href={signInUrl} label="Sign in and set a password" />

      <NoteBox
        label="Keep this message private"
        text={
          `This password is temporary and single-use for the first sign-in. ${org.code ? org.shortName : 'The portal'} will never ask you to send it, or an app password, by email. If you did not expect an account, tell ${officeLabel}.`
        }
      />

      <p style={emailStyles.small}>
        The portal is on the campus network:{' '}
        <a href={portalUrl ?? PORTAL_URL} style={emailStyles.link}>
          {portalUrl ?? PORTAL_URL}
        </a>
        . Bookmark it; it works from any campus network with no setup.
      </p>
    </EmailShell>
  )
}

export default AccountCreatedEmail

export const preview: AccountCreatedEmailProps = {
  name: 'Ananya Sharma',
  accountEmail: 'ananya@iitmandi.ac.in',
  temporaryPassword: 'kQ7m2Xr9-Tb4v-Ld8s',
  signInUrl: `${PORTAL_URL}/login`,
  roleLabel: 'PhD Scholar',
  expiresAt: 'First sign-in',
  portalUrl: PORTAL_URL,
  orgCode: 'CQST',
}
