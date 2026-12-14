/**
 * One branded shell for the hand-built onboarding / committee emails.
 *
 * The React Email templates already share `theme.ts`; the newer public actions
 * compose plain strings, so this keeps them visually identical without pulling
 * a React component into a public route.
 *
 * The org is whatever the caller resolved — there is no default tenant. An
 * action that knows the org passes its code (and name); an action that does not
 * gets the neutral "Portal" footer, never CQST's.
 */
import { orgBranding, orgPortalLabel } from '@/lib/branding'
import { emailInstitute, emailPalette, PORTAL_URL } from '@/emails/theme'

export interface BrandedEmailOptions {
  /** Short line above the body, e.g. "New application". */
  eyebrow?: string
  /** Call-to-action label + absolute URL. */
  action?: { label: string; url: string }
  /** Active org code; the deployment wordmark when omitted. */
  orgCode?: string | null
  /** `org_units.name` when the sender resolved the row; overrides the code. */
  orgName?: string | null
}

export function brandedEmail(
  bodyHtml: string,
  options: BrandedEmailOptions = {},
): string {
  const org = orgBranding({ code: options.orgCode, name: options.orgName })
  const portalLabel = orgPortalLabel({ code: options.orgCode, name: options.orgName })
  const eyebrow = options.eyebrow
    ? `<p style="margin:0 0 10px;font:600 11px/1.4 Helvetica,Arial,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:${emailPalette.goldText}">${escape(options.eyebrow)}</p>`
    : ''

  const action = options.action
    ? `<p style="margin:22px 0 0"><a href="${escapeAttr(options.action.url)}" style="display:inline-block;background:${emailPalette.gold};color:${emailPalette.navy};padding:11px 18px;border-radius:2px;font:600 13px/1 Helvetica,Arial,sans-serif;text-decoration:none">${escape(options.action.label)}</a></p>`
    : ''

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:${emailPalette.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${emailPalette.paper};padding:28px 12px">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:${emailPalette.surface};border:1px solid ${emailPalette.line}">
<tr><td style="padding:22px 26px;border-bottom:3px solid ${emailPalette.navy}">
  <p style="margin:0;font:700 13px/1.4 Georgia,serif;letter-spacing:.06em;color:${emailPalette.navy}">${escape(emailInstitute.name.toUpperCase())}</p>
  <p style="margin:3px 0 0;font:400 11px/1.4 Helvetica,Arial,sans-serif;color:${emailPalette.inkMuted}">${escape(emailInstitute.address)} &nbsp;·&nbsp; ${escape(emailInstitute.website)}</p>
  <p style="margin:10px 0 0;font:600 12px/1.4 Helvetica,Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:${emailPalette.goldText}">${escape(org.name)}</p>
</td></tr>
<tr><td style="padding:26px">
  ${eyebrow}
  <div style="font:400 14px/1.65 Helvetica,Arial,sans-serif;color:${emailPalette.ink}">${bodyHtml}</div>
  ${action}
</td></tr>
<tr><td style="padding:16px 26px;border-top:1px solid ${emailPalette.line};font:400 11px/1.5 Helvetica,Arial,sans-serif;color:${emailPalette.inkSoft}">
  This message came from the ${escape(portalLabel)}. Do not reply to it; use the portal at
  <a href="${PORTAL_URL}" style="color:${emailPalette.inkMuted}">${PORTAL_URL}</a>.
</td></tr>
</table>
</td></tr></table>
</body></html>`
}

function escape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeAttr(value: string): string {
  return escape(value)
}
