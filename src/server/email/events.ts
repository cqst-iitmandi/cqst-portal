import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

import { insertNotifications } from './recipient-policy'
import { officeRecipients, roleRecipients } from './recipients'

/**
 * Delivery events, suppression and the operational alert.
 *
 * `email_outbox` is the queue; `email_events` is what actually happened to a
 * message. A hard bounce (a provider result that is not retryable) suppresses
 * the address, is recorded here, falls back to in-app and alerts the office —
 * the contract in docs/NOTIFICATIONS_AND_SCALE.md §4/§8.8. The alert is in-app
 * rather than another email: mailing the office about a broken mailbox is the
 * loop this table exists to avoid.
 */

export type EmailEventKind =
  | 'queued'
  | 'sent'
  | 'failed'
  | 'bounced'
  | 'complained'
  | 'suppressed'
  | 'unsubscribed'
  | 'deferred'

export interface EmailEventInput {
  outboxId?: number | null
  orgId?: string | null
  toEmail: string
  event: EmailEventKind
  template?: string | null
  providerId?: string | null
  detail?: Json
}

const CHUNK = 100

function chunk<T>(items: readonly T[], size: number = CHUNK): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

/** A suppressed address is never mailed again; in-app delivery still happens. */
export async function suppressedEmails(
  emails: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))]
  const result = new Set<string>()
  if (unique.length === 0) return result

  const admin = createAdminClient()
  for (const batch of chunk(unique)) {
    const { data, error } = await admin
      .from('email_suppressions')
      .select('email')
      .in('email', batch)

    // Fail open for the *gate* only in the sense that a broken suppression read
    // must not stop in-app delivery; the caller decides about mail. A live
    // suppression table answers normally.
    if (error) {
      console.error('email suppression read failed:', error.message)
      continue
    }

    for (const row of data ?? []) result.add(row.email.toLowerCase())
  }

  return result
}

export async function recordEmailEvent(input: EmailEventInput): Promise<void> {
  const admin = createAdminClient()
  const { error } = await admin.from('email_events').insert({
    outbox_id: input.outboxId ?? null,
    org_id: input.orgId ?? null,
    to_email: input.toEmail,
    event: input.event,
    template: input.template ?? null,
    provider_id: input.providerId ?? null,
    detail: input.detail ?? {},
  })

  if (error) console.error('email event insert failed:', error.message)
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!domain) return '***'
  const visible = (local ?? '').slice(0, 1)
  return `${visible}***@${domain}`
}

/**
 * A permanent failure: suppress the address, record the bounce and alert the
 * office in-app. A suppressed row in the outbox is a terminal state, not a
 * retry.
 */
export async function suppressBouncedRecipient(input: {
  email: string
  orgId?: string | null
  outboxId?: number | null
  template?: string | null
  providerId?: string | null
  reason: string
  detail?: Json
}): Promise<void> {
  const admin = createAdminClient()
  const email = input.email.trim().toLowerCase()

  const { error } = await admin.from('email_suppressions').upsert(
    {
      email,
      reason: input.reason.slice(0, 500),
      org_id: input.orgId ?? null,
      source: 'hard_bounce',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'email' },
  )

  if (error) console.error('email suppression write failed:', error.message)

  const detail =
    input.detail &&
    typeof input.detail === 'object' &&
    !Array.isArray(input.detail)
      ? input.detail
      : {}

  await recordEmailEvent({
    outboxId: input.outboxId ?? null,
    orgId: input.orgId ?? null,
    toEmail: email,
    event: 'bounced',
    template: input.template ?? null,
    providerId: input.providerId ?? null,
    detail: { reason: input.reason.slice(0, 500), ...detail },
  })

  await alertDeliveryIncident({
    orgId: input.orgId ?? null,
    email,
    reason: input.reason,
  })
}

/** In-app alert to the office (and the platform owner) about a delivery issue. */
export async function alertDeliveryIncident(input: {
  orgId?: string | null
  email: string
  reason: string
  title?: string
}): Promise<void> {
  const [office, platform] = await Promise.all([
    officeRecipients(input.orgId).catch(() => []),
    roleRecipients(['super_admin']).catch(() => []),
  ])

  const seen = new Set<string>()
  const recipients = [...office, ...platform].filter((recipient) => {
    if (seen.has(recipient.id)) return false
    seen.add(recipient.id)
    return true
  })

  if (recipients.length === 0) return

  const day = new Date().toISOString().slice(0, 10)
  const title = input.title ?? 'Email delivery failed'

  await insertNotifications(
    recipients.map((recipient) => ({
      user_id: recipient.id,
      org_id: input.orgId ?? null,
      event_key: `system.email-bounce:${day}:${maskEmail(input.email)}`,
      category: 'system',
      urgency: 'immediate',
      title,
      body: `Mail to ${maskEmail(input.email)} was suppressed after a permanent delivery failure. In-app notifications still reach the person. Reason: ${input.reason.slice(0, 200)}`,
      deep_link: '/admin/platform',
      record_type: 'email_suppressions',
      record_id: null,
    })),
  )
}
