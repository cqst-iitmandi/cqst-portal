import 'server-only'

import { brandedEmail } from './brand'
import { emailPalette } from '@/emails/theme'
import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import { UNSUBSCRIBE_PATH } from '@/lib/notification-policy'

/**
 * The batched "what you missed" message (docs/NOTIFICATIONS_AND_SCALE.md
 * §2.2). One email per person per run, never one per item.
 *
 * Only the record title, a short line and an authenticated portal link go into
 * the body: no balance, diagnosis, attachment or other PII (§2.2).
 */

export interface DigestItem {
  title: string
  body: string | null
  deepLink: string | null
}

export interface DigestInput {
  recipientName: string
  items: readonly DigestItem[]
  orgCode?: string | null
}

function absoluteUrl(path: string | null | undefined): string {
  const base = env.appUrl.replace(/\/+$/, '')
  if (!path) return base
  if (/^https?:\/\//i.test(path)) return path
  return `${base}/${path.replace(/^\/+/, '')}`
}

export function buildDigestEmail(input: DigestInput): {
  subject: string
  text: string
  html: string
} {
  const count = input.items.length
  const subject =
    count === 1
      ? 'Your CQST Portal digest: 1 update'
      : `Your CQST Portal digest: ${count} updates`

  const text = [
    `${input.recipientName}, here is what needs your attention.`,
    ...input.items.map((item) =>
      [
        `- ${item.title}`,
        ...(item.body ? [`  ${item.body}`] : []),
        `  ${absoluteUrl(item.deepLink)}`,
      ].join('\n'),
    ),
    'You receive this digest because email for routine notices is enabled in your settings.',
    `Change or switch off routine email: ${absoluteUrl(UNSUBSCRIBE_PATH)}`,
  ].join('\n\n')

  const itemsHtml = input.items
    .map(
      (item) => `
        <div style="border-top:1px solid ${emailPalette.line};padding:12px 0">
          <p style="margin:0;font-weight:600;color:${emailPalette.ink}">${escapeHtml(item.title)}</p>
          ${item.body ? `<p style="margin:4px 0 0;color:${emailPalette.inkMuted};font-size:13px">${escapeHtmlMultiline(item.body)}</p>` : ''}
          <p style="margin:4px 0 0;font-size:12px"><a href="${escapeHtml(absoluteUrl(item.deepLink))}">Open in the portal</a></p>
        </div>`,
    )
    .join('')

  const html = brandedEmail(
    `<p style="margin:0 0 12px">${escapeHtml(input.recipientName)}, here is what needs your attention.</p>${itemsHtml}<p style="margin:12px 0 0;color:${emailPalette.inkMuted};font-size:11px">Change or switch off routine email in your <a href="${escapeHtml(absoluteUrl(UNSUBSCRIBE_PATH))}">notification settings</a>.</p>`,
    {
      eyebrow: 'Digest',
      ...(input.orgCode ? { orgCode: input.orgCode } : {}),
      action: { label: 'Open your notifications', url: absoluteUrl('/notifications') },
    },
  )

  return { subject, text, html }
}
