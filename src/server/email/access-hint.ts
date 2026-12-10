/**
 * Access notes appended to account and reset mail.
 *
 * Only the address the server actually answers on is published. A hostname that
 * requires a client-side `hosts` edit is not a sign-in instruction: people read
 * it on a phone or a lab machine they cannot edit, and it only works on port 80
 * after extra setup. The campus IP works everywhere with no setup.
 */

import { PORTAL_URL, emailFonts, emailPalette } from '@/emails/theme'

export { PORTAL_URL }
export const SERVER_IP = '172.18.72.31'

export function portalAccessText(): string {
  return [
    'How to open the portal',
    '',
    `Open: ${PORTAL_URL}`,
    '',
    'Bookmark this address. It works from any campus network with no setup.',
    'Sign in with your institute email address.',
  ].join('\n')
}

export function portalAccessHtml(): string {
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:26px;border-top:1px solid ${emailPalette.line};border-collapse:collapse">
    <tr>
      <td style="padding-top:18px">
        <p style="margin:0 0 6px;font-family:${emailFonts.mono};font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:${emailPalette.goldText}">
          How to open the portal
        </p>
        <p style="margin:0 0 6px;font-family:${emailFonts.sans};font-size:14px;line-height:1.6;color:${emailPalette.ink}">
          <a href="${PORTAL_URL}" style="color:${emailPalette.ink};text-decoration:none;border-bottom:1px solid ${emailPalette.gold}">${PORTAL_URL}</a>
        </p>
        <p style="margin:0;font-family:${emailFonts.sans};font-size:12px;line-height:1.6;color:${emailPalette.inkMuted}">
          Works from any campus network with no setup. Bookmark it; sign in with your institute email address.
        </p>
      </td>
    </tr>
  </table>`
}
