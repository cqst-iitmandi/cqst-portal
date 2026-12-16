import 'server-only'

import { randomUUID } from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import { escapeHtmlMultiline } from '@/lib/escape-html'
import {
  BULK_BCC_THRESHOLD,
  dailyEmailCap,
  decisionRefFor,
  eventKeyForTemplate,
  isExemptClass,
  isQuietHours,
  isUnsubscribable,
  isWithinCoalesceWindow,
  nextCapResetSlot,
  nextDigestSlot,
  nextQuietHoursEnd,
  notificationDedupeKey,
  planDelivery,
  resolveEventPolicy,
  type DeliveryPlan,
} from '@/lib/notification-policy'
import type { Json } from '@/types/database'
import { brandedEmail } from './brand'
import { buildBroadcastMessages, dedupeRecipients } from './broadcast'
import { resolveCcRecipients } from './cc'
import { buildDigestEmail } from './digest'
import { recordEmailEvent, suppressBouncedRecipient, suppressedEmails } from './events'
import { getEmailProvider } from './index'
import { emailOfficeLabel, resolveEmailOrg } from './org-brand'
import {
  countEmailsSentToday,
  emptyMeta,
  insertNotifications,
  loadDeliveryMeta,
  lookupRecipientIdentities,
  type NotificationInsert,
  type RecipientMeta,
} from './recipient-policy'
import { unsubscribeUrlFor } from './unsubscribe'
import { listUnsubscribeHeaders } from './unsubscribe-token'
import { resolveRecordOrg, withOrgId } from '@/server/services/org-scope'
import type { EmailAddress, SendResult } from './types'

export interface QueueEmailInput {
  to: EmailAddress[]
  /**
   * Accountable-role copy (office/chair seat). Never part of the audience: a CC
   * address is the same for every message in the batch and is deduplicated
   * against `to` before sending (docs/NOTIFICATIONS_AND_SCALE.md §3).
   */
  cc?: EmailAddress[]
  subject: string
  text: string
  html: string
  template?: string
  entityType?: string
  entityId?: string
  /**
   * Where the in-app notification and digest item should send the recipient.
   * Without it both fall back to `/notifications`, which is only a landing page:
   * an approval or decision notification must point at the screen holding the
   * record (for example `/approvals`).
   */
  deepLink?: string | null
  /**
   * The org of the record this message belongs to (the event, claim, leave...).
   * The service role bypasses RLS, so an outbox row written without it lands in
   * the default org; 0060 put `email_outbox` in the org plane and its policy is
   * restrictive. Falls back to the recipient's own org, then the DB default.
   */
  orgId?: string | null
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
  /** True when the message carries an unsubscribe/preference link. */
  unsubscribable?: boolean
  /**
   * Per-address one-click unsubscribe URLs, when the caller resolved the
   * recipient ids itself (`sendPortalEmail`, the digest drain). A direct queue
   * call uses the policy metadata instead.
   */
  unsubscribeUrls?: Readonly<Record<string, string>>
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

function firstLine(text: string): string | undefined {
  return text.split('\n').find((line) => line.trim().length > 0)
}

function platformIdentity(): EmailAddress {
  return {
    email: env.gmailUser ?? env.smtpUser ?? 'cqst.internal@gmail.com',
    name: env.emailFromName,
  }
}

interface Planned {
  plan: DeliveryPlan
  meta: RecipientMeta
}

interface PlanForQueue {
  eventKey: string
  plans: Map<string, Planned>
  /** True when a metadata read failed: write in-app rows, skip mail. */
  degraded: boolean
}

/**
 * Apply the policy engine to a direct `queueAndSendEmail` call.
 *
 * This is the safety net for the call sites that were written before the
 * notification engine: onboarding, committee and calendar mail. The gate reads
 * the recipient's role, preference, today's count and the coalescing timestamp
 * once, then decides per recipient. A failed metadata read is **not** a licence
 * to send ungated: the caller writes the in-app rows and skips the mail
 * (audit 06 H2).
 */
async function planForQueue(input: QueueEmailInput): Promise<PlanForQueue | null> {
  if (input.applyPolicy === false) return null

  const template = input.template ?? 'notification'
  const eventKey = input.eventKey ?? eventKeyForTemplate(template)
  const policy = resolveEventPolicy(eventKey)
  const now = new Date()
  const notifications: NotificationInsert[] = []
  const decisionRef = decisionRefFor(
    input.entityId ?? input.subject,
    input.subject,
    firstLine(input.text) ?? input.text,
  )
  const notificationKey = `${eventKey}:${decisionRef}`

  let meta = new Map<string, RecipientMeta>()
  let degraded = false

  try {
    const loaded = await loadDeliveryMeta(input.to, policy.category, template, now)
    meta = loaded.meta
    degraded = !loaded.ok
  } catch (error) {
    degraded = true
    console.error(
      'queue metadata read failed:',
      error instanceof Error ? error.message : error,
    )
  }

  if (degraded) {
    const identities = await lookupRecipientIdentities(
      input.to.map((recipient) => recipient.email),
    ).catch(() => new Map())

    for (const recipient of input.to) {
      const identity = identities.get(recipient.email.trim().toLowerCase())
      if (!identity) continue
      notifications.push({
        user_id: identity.userId,
        // The row follows the record's org first, then the recipient's own; a
        // degraded read must not stamp the actor's default org on the bell.
        org_id: resolveRecordOrg(input.orgId, identity.orgId),
        event_key: notificationKey,
        category: policy.category,
        urgency: policy.urgency,
        title: input.subject.slice(0, 160),
        body: firstLine(input.text)?.slice(0, 500) ?? null,
        deep_link: input.deepLink ?? '/notifications',
        record_type: input.entityType ?? null,
        record_id:
          input.entityType && input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId)
            ? input.entityId
            : null,
      })
    }

    await insertNotifications(notifications)
    console.error(`queue mail skipped for ${eventKey}: recipient metadata unavailable`)
    return { eventKey, plans: new Map(), degraded: true }
  }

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

    // The in-app row belongs to the event, not to the email channel: even a
    // capped/quiet-hours message still shows in the bell. Account codes are
    // never mirrored into the notification centre.
    if (
      info?.userId &&
      plan.inApp &&
      eventKey !== 'account.otp' &&
      eventKey !== 'account.recovery'
    ) {
      notifications.push({
        user_id: info.userId,
        // Record org, then recipient's org (0060 §1/§3).
        org_id: resolveRecordOrg(input.orgId, info.orgId),
        event_key: notificationKey,
        category: plan.category,
        urgency: plan.urgency,
        title: input.subject.slice(0, 160),
        body: firstLine(input.text)?.slice(0, 500) ?? null,
        deep_link: input.deepLink ?? '/notifications',
        record_type: input.entityType ?? null,
        record_id:
          input.entityType && input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId)
            ? input.entityId
            : null,
      })
    }
  }

  await insertNotifications(notifications)
  return { eventKey, plans, degraded: false }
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
 *
 * Bulk privacy: more than `BULK_BCC_THRESHOLD` recipients in one provider call
 * are addressed to the platform identity with the audience in `Bcc`, at most 40
 * per message (§2.2). The recipient list is never in `To`.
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
  const idsByEmail = new Map<string, number[]>()
  let anySent = false

  const planned = await planForQueue(input)
  const eventKey =
    planned?.eventKey ??
    input.eventKey ??
    eventKeyForTemplate(input.template ?? 'notification')
  const policy = resolveEventPolicy(eventKey)
  const now = new Date()
  // A call site does not have to remember the class: routine mail (workflow or
  // digest) always carries the one-click link (audit 06 G2).
  const unsubscribable = input.unsubscribable === true || isUnsubscribable(policy.email)

  const payload: Json = {
    text: input.redactPayload ? '[redacted: sensitive message]' : input.text,
    html: input.redactPayload ? '[redacted: sensitive message]' : input.html,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    eventKey: input.eventKey ?? planned?.eventKey ?? null,
  }

  const digestRows: Array<{ to: string; payload: Json }> = []

  if (planned?.degraded) {
    // In-app rows were written by the planner; no mail without a policy read.
    return { queued: false, sent: false, outboxIds: [] }
  }

  const suppressed = await suppressedEmails(input.to.map((recipient) => recipient.email))

  // Default idempotency when a caller did not pass one: event + record
  // transition + recipient. Direct call sites get the same C1 protection.
  const defaultPrefix = notificationDedupeKey(
    eventKey,
    'outbox',
    decisionRefFor(
      input.entityId ?? input.subject,
      input.subject,
      firstLine(input.text) ?? input.text,
    ),
  )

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
            body: firstLine(input.text)?.slice(0, 500) ?? null,
            deepLink: input.deepLink ?? '/notifications',
            subject: input.subject,
            text: input.text,
            html: input.html,
            template: input.template ?? 'notification',
            to: recipient.email,
          },
        })
        continue
      }

      if (
        policy.email !== 'decision' &&
        !isExemptClass(policy.email) &&
        isWithinCoalesceWindow(entry.meta.lastEmailedAt, now, policy.coalesceMinutes ?? 5)
      ) {
        // Fold, don't drop: a distinct record becomes one digest item.
        digestRows.push({
          to: recipient.email,
          payload: {
            title: input.subject.slice(0, 160),
            body: firstLine(input.text)?.slice(0, 500) ?? null,
            deepLink: input.deepLink ?? '/notifications',
            subject: input.subject,
            text: input.text,
            html: input.html,
            template: input.template ?? 'notification',
            to: recipient.email,
          },
        })
        continue
      }

      if (plan.email === 'deferred' && plan.scheduledFor) {
        scheduledFor = plan.scheduledFor.toISOString()
      }
    }

    const idempotencyKey = `${input.idempotencyKey ?? defaultPrefix}:${key}`
    const isSuppressed = suppressed.has(key)
    // The row belongs to the record's org, then the recipient's own org; an
    // unresolved value is omitted so the column default still applies.
    const outboxOrgId = resolveRecordOrg(input.orgId, entry?.meta.orgId)

    const insert = withOrgId(
      {
        to_email: recipient.email,
        subject: input.subject,
        template: input.template ?? 'notification',
        payload,
        status: isSuppressed ? ('suppressed' as const) : ('queued' as const),
        scheduled_for: scheduledFor,
        ...(isSuppressed ? { last_error: 'address suppressed' } : {}),
        idempotency_key: idempotencyKey,
      },
      outboxOrgId,
    )

    // `ignoreDuplicates` makes a retried action a no-op: the unique
    // idempotency key is the dedupe guarantee, not the caller's memory.
    const { data: row } = await admin
      .from('email_outbox')
      .upsert(insert, { onConflict: 'idempotency_key', ignoreDuplicates: true })
      .select('id')
      .maybeSingle()

    if (!row?.id) continue

    if (isSuppressed) {
      await recordEmailEvent({
        outboxId: row.id,
        orgId: resolveRecordOrg(input.orgId, entry?.meta.orgId),
        toEmail: recipient.email,
        event: 'suppressed',
        template: input.template ?? null,
        detail: { reason: 'address suppressed' },
      })
      continue
    }

    outboxIds.push(row.id)
    const ids = idsByEmail.get(key) ?? []
    ids.push(row.id)
    idsByEmail.set(key, ids)

    if (Date.parse(scheduledFor) <= now.getTime()) {
      sendableEmails.push(recipient.email)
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
      await admin.from('email_outbox').insert(
        withOrgId(
          {
            to_email: digest.to,
            subject: input.subject,
            template: input.template ?? 'notification',
            payload: digest.payload,
            status: 'queued',
            scheduled_for: nextDigestSlot(now).toISOString(),
          },
          resolveRecordOrg(input.orgId),
        ),
      )
      continue
    }

    await admin.from('notification_digest_queue').insert({
      user_id: profile.id,
      // The digest item is about the caller's record, so the record's org wins
      // over the recipient's home org; a row with neither keeps the DB default.
      org_id: resolveRecordOrg(input.orgId, profile.org_id),
      event_key: `${planned?.eventKey ?? 'system.generic'}:${decisionRefFor(
        input.entityId ?? input.subject,
        input.subject,
        firstLine(input.text) ?? input.text,
      )}`,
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

  const sendSet = new Set(sendableEmails.map((email) => email.toLowerCase()))
  const sendTo = dedupeRecipients(
    input.to.filter((recipient) => sendSet.has(recipient.email.trim().toLowerCase())),
  )

  if (sendTo.length === 0) {
    return { queued: outboxIds.length > 0, sent: false, outboxIds }
  }

  // The accountable role sits in CC (never in the audience list): dedupe it
  // against the addressees so a person who is both actor and office holder gets
  // one copy. `sendPortalEmail` passes the copy it already resolved; a direct
  // queue call (onboarding, bug report) gets the same seat rule here.
  const candidateCc =
    input.cc && input.cc.length > 0
      ? input.cc
      : planned
        ? await resolveCcRecipients(eventKey, input.to, input.orgId).catch(() => [])
        : []

  const ccSet = new Set(sendTo.map((recipient) => recipient.email.trim().toLowerCase()))
  const cc = dedupeRecipients(candidateCc).filter((recipient) => {
    const key = recipient.email.trim().toLowerCase()
    if (ccSet.has(key)) return false
    ccSet.add(key)
    return true
  })

  /**
   * One-click headers belong to one address. A message that carries several
   * addressees cannot carry several unsubscribe URLs, so an unsubscribable
   * batch is sent per recipient; the audience is never exposed because each
   * message has exactly one addressee. Bulk non-routine mail (statutory) still
   * uses the BCC path.
   */
  const headersFor = (email: string): Record<string, string> => {
    if (!unsubscribable) return {}
    const key = email.trim().toLowerCase()
    const resolved =
      input.unsubscribeUrls?.[key] ??
      (planned?.plans.get(key)?.meta.userId
        ? unsubscribeUrlFor(planned.plans.get(key)?.meta.userId ?? '')
        : null)
    return listUnsubscribeHeaders(resolved)
  }

  const provider = getEmailProvider()
  const results = new Map<string, SendResult>()

  const recordFailure = async (
    emails: readonly EmailAddress[],
    error: string,
    permanent: boolean,
  ): Promise<void> => {
    const ids = emails.flatMap(
      (recipient) => idsByEmail.get(recipient.email.trim().toLowerCase()) ?? [],
    )

    await admin
      .from('email_outbox')
      .update({
        status: permanent ? 'suppressed' : 'failed',
        last_error: error,
        attempts: 1,
        ...(permanent ? { claimed_at: null } : {}),
      })
      .in('id', ids)

    for (const recipient of emails) {
      const key = recipient.email.trim().toLowerCase()
      const outboxId = idsByEmail.get(key)?.[0] ?? null
      const eventOrgId = resolveRecordOrg(
        input.orgId,
        planned?.plans.get(key)?.meta.orgId,
      )
      if (permanent) {
        await suppressBouncedRecipient({
          email: recipient.email,
          orgId: eventOrgId,
          outboxId,
          template: input.template ?? null,
          reason: error,
        })
      } else {
        await recordEmailEvent({
          outboxId,
          orgId: eventOrgId,
          toEmail: recipient.email,
          event: 'failed',
          template: input.template ?? null,
          detail: { error },
        })
      }
    }
  }

  try {
    if (unsubscribable && sendTo.length > 1) {
      // Per-recipient: each message carries that person's own one-click link.
      for (const recipient of sendTo) {
        const key = recipient.email.trim().toLowerCase()
        const result = await provider.send({
          to: [recipient],
          ...(cc.length > 0 ? { cc } : {}),
          subject: input.subject,
          text: input.text,
          html: input.html,
          headers: headersFor(recipient.email),
        })
        results.set(key, result)
      }
    } else if (sendTo.length > BULK_BCC_THRESHOLD) {
      const result = await sendBulkPrivacyMail(provider, {
        to: sendTo,
        subject: input.subject,
        text: input.text,
        html: input.html,
        ...(cc.length > 0 ? { cc } : {}),
      })
      for (const recipient of sendTo) {
        results.set(recipient.email.trim().toLowerCase(), result)
      }
    } else {
      const single = sendTo.length === 1 ? sendTo[0] : undefined
      const result = await provider.send({
        to: sendTo,
        ...(cc.length > 0 ? { cc } : {}),
        subject: input.subject,
        text: input.text,
        html: input.html,
        ...(single ? { headers: headersFor(single.email) } : {}),
      })
      for (const recipient of sendTo) {
        results.set(recipient.email.trim().toLowerCase(), result)
      }
    }
  } catch (err) {
    // Attribute the failure to every address that has no result yet.
    const error = err instanceof Error ? err.message.slice(0, 500) : 'Send error'
    for (const recipient of sendTo) {
      results.set(recipient.email.trim().toLowerCase(), {
        ok: false,
        error,
        retryable: true,
      })
    }
  }

  const sentEmails = sendTo.filter(
    (recipient) => results.get(recipient.email.trim().toLowerCase())?.ok === true,
  )
  const failedEmails = sendTo.filter(
    (recipient) => results.get(recipient.email.trim().toLowerCase())?.ok !== true,
  )

  if (sentEmails.length > 0) {
    anySent = true
    const sent = sentEmails.flatMap(
      (recipient) => idsByEmail.get(recipient.email.trim().toLowerCase()) ?? [],
    )

    await admin
      .from('email_outbox')
      .update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        claimed_at: null,
        claimed_by: null,
      })
      .in('id', sent)

    for (const recipient of sentEmails) {
      const key = recipient.email.trim().toLowerCase()
      const result = results.get(key)
      await recordEmailEvent({
        outboxId: idsByEmail.get(key)?.[0] ?? null,
        orgId: resolveRecordOrg(input.orgId, planned?.plans.get(key)?.meta.orgId),
        toEmail: recipient.email,
        event: 'sent',
        template: input.template ?? null,
        providerId: result?.providerId ?? null,
      })
    }
  }

  if (failedEmails.length > 0) {
    // A bulk send cannot say which address failed, so a permanent result is
    // only a bounce when the provider message had one addressee (the
    // per-recipient path above, or a single-recipient call). A multi-address
    // failure is retried individually by the dispatcher.
    const result = results.get(failedEmails[0]?.email.trim().toLowerCase() ?? '')
    const attributable = sendTo.length === 1 || unsubscribable
    const permanent = result?.retryable === false && attributable
    await recordFailure(failedEmails, result?.error ?? 'Send failed', permanent)
  }

  return { queued: outboxIds.length > 0, sent: anySent, outboxIds }
}

/**
 * One provider call per 40-recipient chunk, addressed to the platform identity
 * with the audience hidden in Bcc. Re-uses `buildBroadcastMessages`, the module
 * that already encoded the privacy rule.
 */
async function sendBulkPrivacyMail(
  provider: ReturnType<typeof getEmailProvider>,
  input: {
    to: EmailAddress[]
    cc?: EmailAddress[]
    subject: string
    text: string
    html: string
  },
): Promise<{ ok: boolean; providerId?: string; error?: string; retryable?: boolean }> {
  const messages = buildBroadcastMessages({
    subject: input.subject,
    text: input.text,
    html: input.html,
    recipients: input.to,
    privacy: 'bcc',
    fixedTo: platformIdentity(),
    maxRecipientsPerMessage: 40,
  })

  for (const message of messages) {
    const result = await provider.send(
      input.cc && input.cc.length > 0
        ? { ...message, cc: [...(message.cc ?? []), ...input.cc] }
        : message,
    )
    if (!result.ok) return result
  }

  return { ok: true }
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
    body:
      typeof plain.body === 'string' || plain.body === null
        ? (plain.body as string | null)
        : undefined,
    deepLink:
      typeof plain.deepLink === 'string' || plain.deepLink === null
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
 * cron runs cannot double-send. Inside quiet hours the drain reschedules
 * instead of sending: a digest queued at 19:55 must not fire at 20:10.
 */
export async function drainNotificationDigestQueue(limit = 100): Promise<{
  messages: number
  rows: number
}> {
  const admin = createAdminClient()
  const now = new Date()
  const nowIso = now.toISOString()

  if (isQuietHours(now)) {
    // Security rows are exempt and must still go; everything else waits for
    // 08:00. A blanket reschedule would silence a seat/role alert.
    const { data: due } = await admin
      .from('notification_digest_queue')
      .select('id, payload')
      .is('sent_at', null)
      .lte('scheduled_for', nowIso)
      .limit(limit)

    const quietEnd = nextQuietHoursEnd(now).toISOString()
    const deferredIds = (due ?? [])
      .filter((row) => {
        const template = readPayload(row.payload).template ?? 'notification'
        return !isExemptClass(resolveEventPolicy(eventKeyForTemplate(template)).email)
      })
      .map((row) => row.id)

    if (deferredIds.length > 0) {
      await admin
        .from('notification_digest_queue')
        .update({ scheduled_for: quietEnd })
        .in('id', deferredIds)
    }

    if (deferredIds.length === (due ?? []).length) {
      return { messages: 0, rows: 0 }
    }
  }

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

    // The shell belongs to the row's org; a tenant with no office reads a
    // neutral sign-off rather than another org's office.
    let html = payload.html
    if (!html) {
      const org = await resolveEmailOrg({ orgId: row.org_id })
      html = brandedEmail(
        `<p style="margin:0 0 12px">${escapeHtmlMultiline(payload.body ?? payload.title ?? 'Your portal access changed.')}</p><p style="margin:0;color:#3E5670;font-size:12px">If you did not expect this, contact ${emailOfficeLabel(org)}.</p>`,
        {
          eyebrow: 'Security',
          action: { label: 'Review your account', url },
          ...(org.code ? { orgCode: org.code } : {}),
          ...(org.name ? { orgName: org.name } : {}),
        },
      )
    }

    const deferredKey = payload.template
      ? eventKeyForTemplate(payload.template)
      : 'system.generic'
    const deferredUnsubscribable = isUnsubscribable(resolveEventPolicy(deferredKey).email)
    const deferredUnsubscribe = deferredUnsubscribable
      ? unsubscribeUrlFor(row.user_id)
      : null

    await queueAndSendEmail({
      to: [{ email: to }],
      subject,
      text,
      html,
      template: payload.template ?? 'notification',
      // The digest row carries the org the original message belonged to.
      orgId: row.org_id,
      idempotencyKey: `digest-queue:${row.id}`,
      sendNow: true,
      unsubscribable: deferredUnsubscribable,
      ...(deferredUnsubscribe
        ? { unsubscribeUrls: { [to.trim().toLowerCase()]: deferredUnsubscribe } }
        : {}),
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
      admin
        .from('profiles')
        .select('email, full_name, display_name')
        .eq('id', userId)
        .maybeSingle(),
      userRows[0]?.org_id
        ? admin
            .from('org_units')
            .select('code, name')
            .eq('id', userRows[0].org_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    if (!profile?.email) continue

    const digest = buildDigestEmail({
      recipientName: profile.display_name?.trim() || profile.full_name,
      items,
      orgCode: org?.code ?? null,
      orgName: org?.name ?? null,
    })

    const digestUnsubscribe = unsubscribeUrlFor(userId)

    await queueAndSendEmail({
      to: [{ email: profile.email, name: profile.full_name }],
      subject: digest.subject,
      text: digest.text,
      html: digest.html,
      template: 'notification-digest',
      // A digest is one person's rows; the outbox row follows that org.
      orgId: userRows[0]?.org_id ?? null,
      idempotencyKey: `digest:${userId}:${userRows.map((row) => row.id).join(',')}`,
      sendNow: true,
      unsubscribable: true,
      ...(digestUnsubscribe
        ? {
            unsubscribeUrls: {
              [profile.email.trim().toLowerCase()]: digestUnsubscribe,
            },
          }
        : {}),
      applyPolicy: false,
    })
    messages += 1
  }

  return { messages, rows: claimed.length }
}

/**
 * Drains queued/retryable rows from `email_outbox` in batches.
 * Used by `/api/cron/dispatch`.
 *
 * Quiet hours and the daily cap are re-evaluated **here**, when the row becomes
 * due, not only when it was queued: a 40-message overnight backlog scheduled
 * for 08:00 must not be released as a burst ten times a scholar's cap.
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
  const now = new Date()
  const nowIso = now.toISOString()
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
    .select('id, to_email, subject, payload, attempts, template, org_id')
    .in('status', ['queued', 'failed'])
    .lt('attempts', 5)
    .lte('scheduled_for', nowIso)
    .order('scheduled_for', { ascending: true })
    .limit(limit)

  const batch = rows ?? []
  if (batch.length === 0) {
    return { processed: 0, sent: 0, failed: 0 }
  }

  const suppressed = await suppressedEmails(batch.map((row) => row.to_email))
  const provider = getEmailProvider()
  let sent = 0
  let failed = 0
  let processed = 0

  for (const row of batch) {
    processed += 1

    const payloadObj =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, Json | undefined>)
        : {}
    const payloadEventKey =
      typeof payloadObj.eventKey === 'string' ? payloadObj.eventKey : null
    const eventKey = payloadEventKey ?? eventKeyForTemplate(row.template)
    const policy = resolveEventPolicy(eventKey)
    const exempt = isExemptClass(policy.email)
    const template = row.template ?? 'notification'

    if (suppressed.has(row.to_email.trim().toLowerCase())) {
      await admin
        .from('email_outbox')
        .update({
          status: 'suppressed',
          last_error: 'address suppressed',
          claimed_at: null,
        })
        .eq('id', row.id)
      await recordEmailEvent({
        outboxId: row.id,
        orgId: row.org_id ?? null,
        toEmail: row.to_email,
        event: 'suppressed',
        template,
        detail: { reason: 'address suppressed' },
      })
      continue
    }

    const meta = await loadDeliveryMeta(
      [{ email: row.to_email }],
      policy.category,
      template,
      now,
    ).catch(() => null)

    if (!meta?.ok) {
      // Never send ungated after a failed read; try again on the next run.
      await admin
        .from('email_outbox')
        .update({
          status: 'queued',
          scheduled_for: nextDigestSlot(now).toISOString(),
          last_error: 'recipient metadata unavailable',
          claimed_at: null,
        })
        .eq('id', row.id)
      continue
    }

    const info = meta.meta.get(row.to_email.trim().toLowerCase())
    const plan = planDelivery(eventKey, {
      now,
      role: info?.role ?? 'other',
      preference: info?.preference ?? null,
      hasPreference: info?.hasPreference ?? false,
      emailsSentToday: info?.emailsSentToday ?? 0,
      external: !info?.userId,
    })

    if (!exempt && plan.email === 'skip') {
      await admin
        .from('email_outbox')
        .update({
          status: 'suppressed',
          last_error: 'policy: unsubscribed',
          claimed_at: null,
        })
        .eq('id', row.id)
      continue
    }

    if (!exempt && isQuietHours(now)) {
      await admin
        .from('email_outbox')
        .update({
          status: 'queued',
          scheduled_for: nextQuietHoursEnd(now).toISOString(),
          last_error: 'quiet hours at dispatch',
          claimed_at: null,
        })
        .eq('id', row.id)
      continue
    }

    // Count mail **actually sent** today, not rows created today: an overnight
    // backlog was created yesterday, so a created-at count would release it all
    // at 08:00 (audit 06 M3).
    const sentToday = await countEmailsSentToday([row.to_email], now)
    const alreadySent = sentToday.get(row.to_email.trim().toLowerCase()) ?? 0

    if (!exempt && info && alreadySent >= dailyEmailCap(info.role)) {
      if (info.preference.digest && info.userId) {
        await admin.from('notification_digest_queue').insert({
          user_id: info.userId,
          // The outbox row's org is the record's org; the recipient's own org is
          // only the fallback (0060 §1/§3).
          org_id: resolveRecordOrg(row.org_id, info.orgId),
          event_key: `${eventKey}:dispatch:${row.id}`,
          channel: 'digest',
          payload: {
            title: row.subject.slice(0, 160),
            body: null,
            deepLink: '/notifications',
            subject: row.subject,
            to: row.to_email,
            template,
          },
          scheduled_for: nextDigestSlot(now).toISOString(),
        })

        await admin
          .from('email_outbox')
          .update({
            status: 'suppressed',
            last_error: 'cap at dispatch; folded into digest',
            claimed_at: null,
          })
          .eq('id', row.id)
        await recordEmailEvent({
          outboxId: row.id,
          orgId: row.org_id ?? null,
          toEmail: row.to_email,
          event: 'deferred',
          template,
          detail: { reason: 'cap at dispatch; folded into digest' },
        })
      } else {
        await admin
          .from('email_outbox')
          .update({
            status: 'queued',
            scheduled_for: nextCapResetSlot(now).toISOString(),
            last_error: 'cap at dispatch',
            claimed_at: null,
          })
          .eq('id', row.id)
        await recordEmailEvent({
          outboxId: row.id,
          orgId: row.org_id ?? null,
          toEmail: row.to_email,
          event: 'deferred',
          template,
          detail: { reason: 'cap at dispatch' },
        })
      }
      continue
    }

    const nextAttempt = (row.attempts ?? 0) + 1
    const claimedAt = new Date().toISOString()

    // Claim atomically: only the worker whose update matches a still-claimable
    // row owns it. Two overlapping cron runs can no longer double-send.
    const { data: claimed } = await admin
      .from('email_outbox')
      .update({
        status: 'sending',
        attempts: nextAttempt,
        claimed_at: claimedAt,
        claimed_by: workerId,
      })
      .eq('id', row.id)
      .in('status', ['queued', 'failed'])
      .select('id')
      .maybeSingle()

    if (!claimed) continue

    const text = typeof payloadObj.text === 'string' ? payloadObj.text : ''
    const html = typeof payloadObj.html === 'string' ? payloadObj.html : `<p>${text}</p>`

    // A deferred row lost the CC it was composed with (the outbox stores the
    // body, not headers), so the accountable seat is resolved again here. This
    // is idempotent and only runs for events whose plan names a seat.
    const deferredCc = await resolveCcRecipients(
      eventKey,
      [{ email: row.to_email }],
      row.org_id ?? info?.orgId ?? null,
    ).catch(() => [])

    try {
      const result = await provider.send({
        to: [{ email: row.to_email }],
        ...(deferredCc.length > 0 ? { cc: deferredCc } : {}),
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

        await recordEmailEvent({
          outboxId: row.id,
          orgId: row.org_id ?? info?.orgId ?? null,
          toEmail: row.to_email,
          event: 'sent',
          template,
          providerId: result.providerId ?? null,
        })
      } else if (result.retryable === false) {
        failed += 1
        await admin
          .from('email_outbox')
          .update({
            status: 'suppressed',
            last_error: result.error ?? 'Provider rejected message',
            claimed_at: null,
            claimed_by: null,
          })
          .eq('id', row.id)

        await suppressBouncedRecipient({
          email: row.to_email,
          orgId: row.org_id ?? info?.orgId ?? null,
          outboxId: row.id,
          template,
          reason: result.error ?? 'Provider rejected message',
        })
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

        await recordEmailEvent({
          outboxId: row.id,
          orgId: row.org_id ?? info?.orgId ?? null,
          toEmail: row.to_email,
          event: 'failed',
          template,
          detail: { error: result.error ?? 'Provider rejected message' },
        })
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

  return { processed, sent, failed }
}
