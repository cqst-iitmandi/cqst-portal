import 'server-only'

import { randomUUID } from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import { escapeHtmlMultiline } from '@/lib/escape-html'
import {
  eventKeyForTemplate,
  isWithinCoalesceWindow,
  nextDigestSlot,
  planDelivery,
  resolveEventPolicy,
  type DeliveryPlan,
} from '@/lib/notification-policy'
import type { Json } from '@/types/database'
import { brandedEmail } from './brand'
import { buildDigestEmail } from './digest'
import { getEmailProvider } from './index'
import {
  emptyMeta,
  insertNotifications,
  loadDeliveryMeta,
  type NotificationInsert,
  type RecipientMeta,
} from './recipient-policy'
import type { EmailAddress } from './types'

export interface QueueEmailInput {
  to: EmailAddress[]
  subject: string
  text: string
  html: string
  template?: string
  entityType?: string
  entityId?: string
  /**
   * Store a redacted copy in `email_outbox`. Used for OTP mail, where the code
   * must not be readable by another role through the mail ledger.
   */
  redactPayload?: boolean
  /**
   * When the row may be sent. A quiet-hours message is queued with the next
   * 08:00 IST rather than dropped (docs/NOTIFICATIONS_AND_SCALE.md §2.2).
   */
  scheduledFor?: Date | string
  /**
   * Stable dedupe prefix from `notificationDedupeKey`. The outbox idempotency
   * key is `${prefix}:${email}`, so a retried action inserts nothing.
   */
  idempotencyKey?: string
  /** False = persist only; `/api/cron/dispatch` sends when due. */
  sendNow?: boolean
  /** Event key recorded with the payload, for observability. */
  eventKey?: string
  /**
   * `false` when the caller has already applied the policy per recipient
   * (`sendPortalEmail`) or the row is internal (the digest drain). The default
   * applies the gate, so a direct call site cannot bypass caps or quiet hours.
   */
  applyPolicy?: boolean
}

function toIso(value: Date | string | undefined): string {
  if (!value) return new Date().toISOString()
  return typeof value === 'string' ? value : value.toISOString()
}

interface Planned {
  plan: DeliveryPlan
  meta: RecipientMeta
}

/**
 * Apply the policy engine to a direct `queueAndSendEmail` call.
 *
 * This is the safety net for the call sites that were written before the
 * notification engine: onboarding, committee and calendar mail. The gate reads
 * the recipient's role, preference, today's count and the coalescing timestamp
 * once, then decides per recipient. When the metadata read fails (an older
 * database without the 0048 tables), it returns `null` and the message is sent
 * exactly as before — the portal must keep working.
 */
async function planForQueue(input: QueueEmailInput): Promise<{
  eventKey: string
  plans: Map<string, Planned>
} | null> {
  if (input.applyPolicy === false) return null

  const template = input.template ?? 'notification'
  const eventKey = input.eventKey ?? eventKeyForTemplate(template)
  const policy = resolveEventPolicy(eventKey)
  const now = new Date()

  try {
    const meta = await loadDeliveryMeta(input.to, policy.category, template, now)
    const plans = new Map<string, Planned>()

    for (const recipient of input.to) {
      const key = recipient.email.trim().toLowerCase()
      const info = meta.get(key)
      const plan = planDelivery(eventKey, {
        now,
        role: info?.role ?? 'other',
        preference: info?.preference ?? null,
        hasPreference: info?.hasPreference ?? false,
        emailsSentToday: info?.emailsSentToday ?? 0,
        external: !info?.userId,
      })
      plans.set(key, { plan, meta: info ?? emptyMeta() })
    }

    // The in-app row belongs to the event, not to the email channel: even a
    // capped/quiet-hours message still shows in the bell. Account codes are
    // never mirrored into the notification centre.
    if (eventKey !== 'account.otp' && eventKey !== 'account.recovery') {
      const notifications: NotificationInsert[] = []
      for (const { plan, meta: info } of plans.values()) {
        if (!info.userId || !plan.inApp) continue
        notifications.push({
          user_id: info.userId,
          org_id: info.orgId,
          event_key: input.eventKey ?? `${eventKey}:${input.entityId ?? input.subject}`,
          category: plan.category,
          urgency: plan.urgency,
          title: input.subject.slice(0, 160),
          body: input.text.split('\n').find((line) => line.trim().length > 0)?.slice(0, 500) ?? null,
          deep_link: '/notifications',
          record_type: input.entityType ?? null,
          record_id:
            input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId)
              ? input.entityId
              : null,
        })
      }
      await insertNotifications(notifications)
    }

    return { eventKey, plans }
  } catch {
    return null
  }
}

/**
 * Persists an outbound message in `email_outbox` and attempts immediate
 * delivery when an email provider is configured. If immediate delivery fails
 * or credentials are absent, the row remains queued/failed for `/api/cron/dispatch`.
 *
 * The lease/backoff in `processEmailOutbox` remains the only sender; this
 * helper only writes the rows and makes one best-effort attempt. The policy
 * gate (caps, quiet hours, dedupe, digest) runs first unless the caller has
 * already planned per recipient.
 */
export async function queueAndSendEmail(input: QueueEmailInput): Promise<{
  queued: boolean
  sent: boolean
  outboxIds: number[]
}> {
  if (input.to.length === 0) {
    return { queued: false, sent: false, outboxIds: [] }
  }

  const admin = createAdminClient()
  const outboxIds: number[] = []
  const sendableEmails: string[] = []
  let anySent = false

  const planned = await planForQueue(input)
  const policy = planned ? resolveEventPolicy(planned.eventKey) : null
  const now = new Date()

  const payload: Json = {
    text: input.redactPayload ? '[redacted: sensitive message]' : input.text,
    html: input.redactPayload ? '[redacted: sensitive message]' : input.html,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    eventKey: input.eventKey ?? planned?.eventKey ?? null,
  }

  const digestRows: Array<{ to: string; payload: Json }> = []

  for (const recipient of input.to) {
    const key = recipient.email.trim().toLowerCase()
    const entry = planned?.plans.get(key)
    let scheduledFor = toIso(input.scheduledFor)

    if (entry) {
      const plan = entry.plan

      if (plan.email === 'skip') continue

      if (plan.email === 'digest') {
        digestRows.push({
          to: recipient.email,
          payload: {
            title: input.subject.slice(0, 160),
            body: input.text.split('\n').find((line) => line.trim().length > 0)?.slice(0, 500) ?? null,
            deepLink: '/notifications',
            subject: input.subject,
            text: input.text,
            html: input.html,
            template: input.template ?? 'notification',
            to: recipient.email,
          },
        })
        continue
      }

      if (isWithinCoalesceWindow(entry.meta.lastEmailedAt, now, policy?.coalesceMinutes ?? 5)) {
        continue
      }

      if (plan.email === 'deferred' && plan.scheduledFor) {
        scheduledFor = plan.scheduledFor.toISOString()
      }
    }

    const idempotencyKey = input.idempotencyKey
      ? `${input.idempotencyKey}:${recipient.email.trim().toLowerCase()}`
      : null

    const insert = {
      to_email: recipient.email,
      subject: input.subject,
      template: input.template ?? 'notification',
      payload,
      status: 'queued' as const,
      scheduled_for: scheduledFor,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    }

    // `ignoreDuplicates` makes a retried action a no-op: the unique
    // idempotency key is the dedupe guarantee, not the caller's memory.
    const { data: row } = idempotencyKey
      ? await admin
          .from('email_outbox')
          .upsert(insert, { onConflict: 'idempotency_key', ignoreDuplicates: true })
          .select('id')
          .maybeSingle()
      : await admin.from('email_outbox').insert(insert).select('id').maybeSingle()

    if (row?.id) {
      outboxIds.push(row.id)
      if (Date.parse(scheduledFor) <= now.getTime()) {
        sendableEmails.push(recipient.email)
      }
    }
  }

  for (const digest of digestRows) {
    const { data: profile } = await admin
      .from('profiles')
      .select('id, org_id')
      .eq('email', digest.to)
      .maybeSingle()

    if (!profile?.id) {
      // Without a portal account there is no digest to join; the direct message
      // is the only delivery, so queue it rather than silently dropping it.
      await admin.from('email_outbox').insert({
        to_email: digest.to,
        subject: input.subject,
        template: input.template ?? 'notification',
        payload: digest.payload,
        status: 'queued',
        scheduled_for: nextDigestSlot(now).toISOString(),
      })
      continue
    }

    await admin.from('notification_digest_queue').insert({
      user_id: profile.id,
      org_id: profile.org_id,
      event_key: `${planned?.eventKey ?? 'system.generic'}:${input.entityId ?? input.subject}`,
      channel: 'digest',
      payload: digest.payload,
      scheduled_for: nextDigestSlot(now).toISOString(),
    })
  }

  if (input.sendNow === false || outboxIds.length === 0 || sendableEmails.length === 0) {
    return { queued: outboxIds.length > 0, sent: false, outboxIds }
  }

  const mailConfigured = Boolean(
    (env.gmailUser && env.gmailAppPassword) ||
      (env.gmailUser && env.gmailOauthClientId && env.gmailOauthRefreshToken) ||
      (env.smtpHost && env.smtpUser && env.smtpPassword),
  )

  if (!mailConfigured) {
    return { queued: outboxIds.length > 0, sent: false, outboxIds }
  }

  const sendTo = input.to.filter((recipient) =>
    sendableEmails.includes(recipient.email),
  )

  if (sendTo.length === 0) {
    return { queued: outboxIds.length > 0, sent: false, outboxIds }
  }

  try {
    const provider = getEmailProvider()
    const result = await provider.send({
      to: sendTo,
      subject: input.subject,
      text: input.text,
      html: input.html,
    })

    if (result.ok) {
      anySent = true
      await admin
        .from('email_outbox')
        .update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          claimed_at: null,
          claimed_by: null,
        })
        .in('id', outboxIds)
    } else {
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          last_error: result.error ?? 'Send failed',
          attempts: 1,
        })
        .in('id', outboxIds)
    }
  } catch (err) {
    await admin
      .from('email_outbox')
      .update({
        status: 'failed',
        last_error: err instanceof Error ? err.message.slice(0, 500) : 'Send error',
        attempts: 1,
      })
      .in('id', outboxIds)
  }

  return { queued: outboxIds.length > 0, sent: anySent, outboxIds }
}

// ── Digest queue ────────────────────────────────────────────────────────────

interface DigestRow {
  id: number
  user_id: string
  org_id: string | null
  event_key: string
  channel: string
  payload: Json | null
  attempts: number
}

interface DigestPayload {
  subject?: string
  text?: string
  html?: string
  title?: string
  body?: string | null
  deepLink?: string | null
  template?: string
  to?: string
}

function readPayload(value: Json | null): DigestPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const plain = value as Record<string, Json | undefined>
  const text = (key: string): string | undefined =>
    typeof plain[key] === 'string' ? (plain[key] as string) : undefined

  return {
    subject: text('subject'),
    text: text('text'),
    html: text('html'),
    title: text('title'),
    body: typeof plain.body === 'string' || plain.body === null
      ? (plain.body as string | null)
      : undefined,
    deepLink: typeof plain.deepLink === 'string' || plain.deepLink === null
      ? (plain.deepLink as string | null)
      : undefined,
    template: text('template'),
    to: text('to'),
  }
}

/**
 * The due digest rows are either a single deferred message (`channel=email`,
 * held for quiet hours) or items for the person's daily/weekly batch
 * (`channel=digest`). Digest items are grouped per person into one message.
 *
 * Rows are claimed with `sent_at` before anything is sent, so two overlapping
 * cron runs cannot double-send.
 */
export async function drainNotificationDigestQueue(limit = 100): Promise<{
  messages: number
  rows: number
}> {
  const admin = createAdminClient()
  const nowIso = new Date().toISOString()

  const { data } = await admin
    .from('notification_digest_queue')
    .select('id, user_id, org_id, event_key, channel, payload, attempts')
    .is('sent_at', null)
    .lte('scheduled_for', nowIso)
    .order('scheduled_for', { ascending: true })
    .limit(limit)

  const rows = (data ?? []) as DigestRow[]
  if (rows.length === 0) return { messages: 0, rows: 0 }

  const claimed: DigestRow[] = []
  for (const row of rows) {
    const { data: owned } = await admin
      .from('notification_digest_queue')
      .update({ sent_at: nowIso, attempts: (row.attempts ?? 0) + 1 })
      .eq('id', row.id)
      .is('sent_at', null)
      .select('id')
      .maybeSingle()
    if (owned?.id) claimed.push(row)
  }

  if (claimed.length === 0) return { messages: 0, rows: 0 }

  const deferred = claimed.filter((row) => row.channel === 'email')
  const digestRows = claimed.filter((row) => row.channel === 'digest')

  let messages = 0

  for (const row of deferred) {
    const payload = readPayload(row.payload)
    const to = payload.to?.trim()
    const subject = payload.subject ?? payload.title
    if (!to || !subject) continue

    // A security row from the seat/role trigger carries no HTML: build the
    // same branded shell here so the body stays reference + link only.
    const deepLink = payload.deepLink ?? '/settings'
    const url = /^https?:\/\//i.test(deepLink)
      ? deepLink
      : `${env.appUrl.replace(/\/+$/, '')}/${deepLink.replace(/^\/+/, '')}`
    const text =
      payload.text ??
      [
        payload.body ?? payload.title ?? 'Your portal access changed.',
        `Review your account: ${url}`,
      ].join('\n\n')
    const html =
      payload.html ??
      brandedEmail(
        `<p style="margin:0 0 12px">${escapeHtmlMultiline(payload.body ?? payload.title ?? 'Your portal access changed.')}</p><p style="margin:0;color:#3E5670;font-size:12px">If you did not expect this, contact the CQST office.</p>`,
        {
          eyebrow: 'Security',
          action: { label: 'Review your account', url },
        },
      )

    await queueAndSendEmail({
      to: [{ email: to }],
      subject,
      text,
      html,
      template: payload.template ?? 'notification',
      idempotencyKey: `digest-queue:${row.id}`,
      sendNow: true,
      // These rows were already planned; gating them again would re-digest.
      applyPolicy: false,
    })
    messages += 1
  }

  const byUser = new Map<string, DigestRow[]>()
  for (const row of digestRows) {
    const current = byUser.get(row.user_id) ?? []
    current.push(row)
    byUser.set(row.user_id, current)
  }

  for (const [userId, userRows] of byUser) {
    const items = userRows
      .map((row) => {
        const payload = readPayload(row.payload)
        return {
          title: payload.title ?? payload.subject ?? 'Portal update',
          body: payload.body ?? null,
          deepLink: payload.deepLink ?? null,
        }
      })
      .filter((item) => item.title.length > 0)

    if (items.length === 0) continue

    const [{ data: profile }, { data: org }] = await Promise.all([
      admin.from('profiles').select('email, full_name, display_name').eq('id', userId).maybeSingle(),
      userRows[0]?.org_id
        ? admin.from('org_units').select('code').eq('id', userRows[0].org_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    if (!profile?.email) continue

    const digest = buildDigestEmail({
      recipientName: profile.display_name?.trim() || profile.full_name,
      items,
      orgCode: org?.code ?? null,
    })

    await queueAndSendEmail({
      to: [{ email: profile.email, name: profile.full_name }],
      subject: digest.subject,
      text: digest.text,
      html: digest.html,
      template: 'notification-digest',
      idempotencyKey: `digest:${userId}:${userRows.map((row) => row.id).join(',')}`,
      sendNow: true,
      applyPolicy: false,
    })
    messages += 1
  }

  return { messages, rows: claimed.length }
}

/**
 * Drains queued/retryable rows from `email_outbox` in batches.
 * Used by `/api/cron/dispatch`.
 */
export async function processEmailOutbox(limit = 20): Promise<{
  processed: number
  sent: number
  failed: number
}> {
  // Deferred and capped mail becomes outbox rows here, so the existing cron
  // endpoint needs no second job: the outbox stays the only sender.
  await drainNotificationDigestQueue(limit * 5).catch(() => undefined)

  const admin = createAdminClient()
  const nowIso = new Date().toISOString()
  const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`

  // Return abandoned leases to the retry pool. Without this a crash after the
  // claim left rows in `sending` for ever, because neither select branch ever
  // looks at them again.
  await admin
    .from('email_outbox')
    .update({ status: 'failed', claimed_at: null, last_error: 'lease expired' })
    .eq('status', 'sending')
    .lt('claimed_at', new Date(Date.now() - 10 * 60_000).toISOString())

  const { data: rows } = await admin
    .from('email_outbox')
    .select('id, to_email, subject, payload, attempts')
    .in('status', ['queued', 'failed'])
    .lt('attempts', 5)
    .lte('scheduled_for', nowIso)
    .order('scheduled_for', { ascending: true })
    .limit(limit)

  const batch = rows ?? []
  if (batch.length === 0) {
    return { processed: 0, sent: 0, failed: 0 }
  }

  const provider = getEmailProvider()
  let sent = 0
  let failed = 0

  for (const row of batch) {
    const nextAttempt = (row.attempts ?? 0) + 1

    // Claim atomically: only the worker whose update matches a still-claimable
    // row owns it. Two overlapping cron runs can no longer double-send.
    const { data: claimed } = await admin
      .from('email_outbox')
      .update({
        status: 'sending',
        attempts: nextAttempt,
        claimed_at: nowIso,
        claimed_by: workerId,
      })
      .eq('id', row.id)
      .in('status', ['queued', 'failed'])
      .select('id')
      .maybeSingle()

    if (!claimed) continue

    const payloadObj =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, Json | undefined>)
        : {}
    const text = typeof payloadObj.text === 'string' ? payloadObj.text : ''
    const html = typeof payloadObj.html === 'string' ? payloadObj.html : `<p>${text}</p>`

    try {
      const result = await provider.send({
        to: [{ email: row.to_email }],
        subject: row.subject,
        text,
        html,
      })

      if (result.ok) {
        sent += 1
        await admin
          .from('email_outbox')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            claimed_at: null,
            claimed_by: null,
          })
          .eq('id', row.id)
      } else {
        failed += 1
        await admin
          .from('email_outbox')
          .update({
            status: 'failed',
            last_error: result.error ?? 'Provider rejected message',
            claimed_at: null,
            claimed_by: null,
          })
          .eq('id', row.id)
      }
    } catch (err) {
      failed += 1
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          last_error: err instanceof Error ? err.message.slice(0, 500) : 'Unknown error',
          claimed_at: null,
          claimed_by: null,
        })
        .eq('id', row.id)
    }
  }

  return { processed: batch.length, sent, failed }
}
