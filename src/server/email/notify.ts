import 'server-only'

import { randomUUID } from 'node:crypto'

import { emailPalette } from '@/emails/theme'
import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import {
  DEFAULT_PREFERENCE,
  decisionRefFor,
  eventKeyForTemplate,
  isExemptClass,
  isUnsubscribable,
  isWithinCoalesceWindow,
  nextDigestSlot,
  notificationDedupeKey,
  planDelivery,
  resolveEventPolicy,
  UNSUBSCRIBE_PATH,
  type DeliveryPlan,
} from '@/lib/notification-policy'
import { createAdminClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

import { brandedEmail } from './brand'
import { dedupeRecipients } from './broadcast'
import { resolveCcRecipients } from './cc'
import { resolveEmailOrg, emailPortalLabel } from './org-brand'
import { queueAndSendEmail } from './queue'
import { unsubscribeUrlFor } from './unsubscribe'
import {
  lookupRecipientIdentities,
  emptyMeta,
  insertNotifications,
  loadDeliveryMeta,
  type NotificationInsert,
  type RecipientMeta,
} from './recipient-policy'
import {
  MAX_EMAIL_RECIPIENTS,
  officeRecipients,
  chairRecipients,
  profileRecipient,
  profileRecipients,
  roleRecipients,
  allActiveRecipients,
  adviseeRecipients,
  guideRecipients,
  committeeRecipients,
  resourceManagerRecipients,
  computeManagerRecipients,
  groupMemberRecipients,
  projectMemberRecipients,
  leaveStageRecipients,
  claimStageRecipients,
  bookingApproverRecipients,
} from './recipients'
import type { EmailAddress, PortalRecipient } from './types'

/**
 * Best-effort workflow notifications.
 *
 * Every domain action that changes somebody's queue or answers a request sends
 * one of these. The call site supplies the words and the recipients; **the
 * policy engine decides the channel** (`src/lib/notification-policy.ts`):
 *
 *   - an in-app notification is written for every portal recipient, before any
 *     email is queued, so a failed mail read cannot erase the in-app trace;
 *   - email is queued only for the classes the policy allows, with the per-role
 *     daily cap, quiet hours, coalescing and dedupe applied per recipient;
 *   - capped or quiet-hour mail is delayed, never dropped.
 *
 * Dedupe is per **record transition**, not per record: `decisionRefFor()` puts
 * the message's own words into the key, so returned -> resubmitted -> approved
 * all send once each while a retried action stays a no-op (audit 06 C1).
 *
 * The HTML is built by `brandedEmail` and every interpolated paragraph is
 * escaped, while the plain-text alternative carries the same words unescaped.
 *
 * Recipients are active profiles only, deduplicated and capped at
 * `MAX_EMAIL_RECIPIENTS`. The service-role client is used for the lookups
 * because RLS hides other members' emails from the actor.
 */

export { MAX_EMAIL_RECIPIENTS }
export {
  officeRecipients,
  chairRecipients,
  profileRecipient,
  profileRecipients,
  roleRecipients,
  allActiveRecipients,
  adviseeRecipients,
  guideRecipients,
  guideRecipients as advisorRecipients,
  committeeRecipients,
  resourceManagerRecipients,
  computeManagerRecipients,
  groupMemberRecipients,
  projectMemberRecipients,
  leaveStageRecipients,
  claimStageRecipients,
  bookingApproverRecipients,
}
export type { PortalRecipient }

export interface PortalEmailInput {
  to: readonly EmailAddress[]
  subject: string
  /** Body paragraphs, unescaped. The helper escapes them for HTML. */
  paragraphs: readonly string[]
  /** Trusted, pre-escaped HTML appended to the body (e.g. an attendance QR). */
  extraHtml?: string
  /** Short uppercase line above the body. */
  eyebrow?: string
  /** Record reference shown in the body and used by the subject tag. */
  reference?: string | null
  /** Call to action; `path` may be relative to the portal. */
  action?: { label: string; path: string } | null
  /** Active org code for the message letterhead; neutral "Portal" when omitted. */
  orgCode?: string | null
  /** Org name from the session, when the caller has it. */
  orgName?: string | null
  /** Active org id, used to scope the in-app notification and the seats. */
  orgId?: string | null
  template?: string
  entityType?: string
  entityId?: string
  /**
   * Explicit event key from the envelope. When omitted, the template name is
   * mapped through `eventKeyForTemplate`.
   */
  eventKey?: string
  /**
   * The decision/attempt this message records, when the call site has one
   * (a leave resubmission counter, an approval id). It is part of the dedupe
   * identity, so a later decision about the same record still sends.
   */
  eventInstance?: string
}

function absoluteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const base = env.appUrl.replace(/\/+$/, '')
  return `${base}/${path.replace(/^\/+/, '')}`
}

/** A subject never carries a newline into the mail headers. */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

// ── Email delivery ──────────────────────────────────────────────────────────

interface EmailGroup {
  decision: 'send' | 'deferred'
  scheduledFor: Date | null
  unsubscribable: boolean
  recipients: EmailAddress[]
}

/**
 * Queue and attempt one workflow email. Never throws: a notification must not
 * roll back the decision that already committed.
 */
export async function sendPortalEmail(input: PortalEmailInput): Promise<void> {
  const recipients = dedupeRecipients(input.to).slice(0, MAX_EMAIL_RECIPIENTS)
  if (recipients.length === 0) return

  const template = input.template ?? 'notification'
  const eventKey = input.eventKey ?? eventKeyForTemplate(template)
  const policy = resolveEventPolicy(eventKey)
  const now = new Date()

  const url = absoluteUrl(input.action?.path ?? '/')
  // The letterhead and the CTA name the org this event belongs to. A caller
  // that knows only the org id resolves the row; one that knows nothing gets the
  // neutral "Portal", never another tenant.
  const org = await resolveEmailOrg({
    orgCode: input.orgCode,
    orgName: input.orgName,
    orgId: input.orgId,
  })
  const portalLabel = emailPortalLabel(org)
  const paragraphs = input.paragraphs
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)

  const referenceLine = input.reference ? `Reference: ${input.reference}` : null
  const unsubscribeUrl = absoluteUrl(UNSUBSCRIBE_PATH)

  const text = [
    ...paragraphs,
    ...(referenceLine ? [referenceLine] : []),
    `Open the ${portalLabel}: ${url}`,
  ].join('\n\n')

  const bodyWithoutFooter = [
    ...paragraphs.map(
      (paragraph) => `<p style="margin:0 0 12px">${escapeHtmlMultiline(paragraph)}</p>`,
    ),
    ...(referenceLine
      ? [
          `<p style="margin:0 0 12px;color:${emailPalette.inkMuted};font-size:12px">${escapeHtmlMultiline(referenceLine)}</p>`,
        ]
      : []),
    ...(input.extraHtml ? [input.extraHtml] : []),
    `<p style="margin:0;color:${emailPalette.inkMuted};font-size:12px">Open the portal: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
  ].join('')

  const footer = `<p style="margin:12px 0 0;color:${emailPalette.inkMuted};font-size:11px">You can change or switch off routine email in <a href="${escapeHtml(unsubscribeUrl)}">notification settings</a>. Formal decisions and security alerts always send.</p>`

  const htmlFor = (unsubscribable: boolean): string =>
    brandedEmail(unsubscribable ? `${bodyWithoutFooter}${footer}` : bodyWithoutFooter, {
      ...(input.eyebrow ? { eyebrow: input.eyebrow } : {}),
      ...(org.code ? { orgCode: org.code } : {}),
      ...(org.name ? { orgName: org.name } : {}),
      ...(input.action
        ? { action: { label: input.action.label, url } }
        : { action: { label: `Open the ${portalLabel}`, url } }),
    })

  const subject = singleLine(input.subject)
  const recordRef = input.entityId ?? input.reference ?? null
  // One identity per record *transition*: same record + different words (a
  // return, then an approval) are two messages, not one.
  const decisionRef = decisionRefFor(
    recordRef,
    subject,
    paragraphs.join('\n'),
    input.eventInstance,
  )
  const notificationKey = `${eventKey}:${decisionRef}`
  const dedupePrefix = notificationDedupeKey(eventKey, 'recipients', decisionRef)
  const deepLink = input.action?.path ?? '/notifications'
  const recordId =
    input.entityType && input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId)
      ? input.entityId
      : null

  let meta = new Map<string, RecipientMeta>()
  let degraded = false

  try {
    const loaded = await loadDeliveryMeta(recipients, policy.category, template, now)
    meta = loaded.meta
    degraded = !loaded.ok
  } catch (error) {
    degraded = true
    console.error(
      'notification metadata read failed:',
      error instanceof Error ? error.message : error,
    )
  }

  // The in-app row belongs to the event, not the email channel: it is written
  // before (and independently of) any mail decision.
  const notifications: NotificationInsert[] = []

  if (degraded) {
    // Never send ungated after a failed read. Keep the bell working by looking
    // up identities directly; mail is skipped and surfaced in the log.
    const identities = await lookupRecipientIdentities(
      recipients.map((recipient) => recipient.email),
    ).catch(() => new Map())

    for (const recipient of recipients) {
      const identity = identities.get(recipient.email.trim().toLowerCase())
      if (!identity) continue
      const inApp =
        policy.category === 'decision' ||
        policy.category === 'security' ||
        DEFAULT_PREFERENCE.in_app

      if (!inApp) continue

      notifications.push({
        user_id: identity.userId,
        org_id: input.orgId ?? identity.orgId ?? null,
        event_key: notificationKey,
        category: policy.category,
        urgency: policy.urgency,
        title: subject.slice(0, 160),
        body: paragraphs[0]?.slice(0, 500) ?? null,
        deep_link: deepLink,
        record_type: input.entityType ?? null,
        record_id: recordId,
      })
    }

    await insertNotifications(notifications)
    console.error(
      `notification delivery skipped mail for ${eventKey}: recipient metadata unavailable`,
    )
    return
  }

  const groups = new Map<string, EmailGroup>()
  const digests: Array<{ recipient: EmailAddress; meta: RecipientMeta }> = []
  const exempt = isExemptClass(policy.email)

  // The accountable-role copy. Resolved once per event (a seat transfer changes
  // both the To and the CC line). `never` events send no mail at all, so they
  // must not trigger a seat lookup or a vacancy notice.
  const cc =
    policy.email === 'never'
      ? []
      : await resolveCcRecipients(eventKey, recipients, input.orgId).catch(() => [])

  // One-click links are per person; the queue attaches each header to its own
  // single-addressee message.
  const unsubscribeUrls: Record<string, string> = {}
  if (isUnsubscribable(policy.email)) {
    for (const recipient of recipients) {
      const key = recipient.email.trim().toLowerCase()
      const userId = meta.get(key)?.userId
      if (!userId) continue
      const unsubscribeUrl = unsubscribeUrlFor(userId)
      if (unsubscribeUrl) unsubscribeUrls[key] = unsubscribeUrl
    }
  }

  for (const recipient of recipients) {
    const key = recipient.email.trim().toLowerCase()
    const info = meta.get(key)
    const external = !info?.userId

    const plan: DeliveryPlan = planDelivery(eventKey, {
      now,
      role: info?.role ?? 'other',
      preference: info?.preference ?? DEFAULT_PREFERENCE,
      hasPreference: info?.hasPreference ?? false,
      emailsSentToday: info?.emailsSentToday ?? 0,
      external,
    })

    if (!external && info?.userId && plan.inApp) {
      notifications.push({
        user_id: info.userId,
        org_id: input.orgId ?? info.orgId ?? null,
        event_key: notificationKey,
        category: plan.category,
        urgency: plan.urgency,
        title: subject.slice(0, 160),
        body: paragraphs[0]?.slice(0, 500) ?? null,
        deep_link: deepLink,
        record_type: input.entityType ?? null,
        record_id: recordId,
      })
    }

    if (plan.email === 'digest' && !external) {
      digests.push({ recipient, meta: info ?? emptyMeta() })
      continue
    }

    if (plan.email === 'skip') continue

    // Same event to the same person inside the coalescing window is folded,
    // not discarded (§2.2). Exact duplicates of one transition are already
    // suppressed by the idempotency key, so a distinct record becomes a single
    // digest item instead of vanishing. Formal decisions and security alerts
    // are never coalesced.
    if (
      policy.email !== 'decision' &&
      !exempt &&
      isWithinCoalesceWindow(info?.lastEmailedAt, now, policy.coalesceMinutes)
    ) {
      if (!external) {
        digests.push({ recipient, meta: info ?? emptyMeta() })
      }
      continue
    }

    const decision: 'send' | 'deferred' = plan.email === 'deferred' ? 'deferred' : 'send'

    const groupKey = `${decision}|${plan.scheduledFor?.toISOString() ?? ''}|${plan.unsubscribable}`
    const group = groups.get(groupKey) ?? {
      decision,
      scheduledFor: plan.scheduledFor,
      unsubscribable: plan.unsubscribable,
      recipients: [],
    }
    group.recipients.push(recipient)
    groups.set(groupKey, group)
  }

  await insertNotifications(notifications)

  try {
    for (const group of groups.values()) {
      for (let index = 0; index < group.recipients.length; index += BATCH_SIZE) {
        await queueAndSendEmail({
          to: group.recipients.slice(index, index + BATCH_SIZE),
          ...(cc.length > 0 ? { cc } : {}),
          subject,
          text,
          html: htmlFor(group.unsubscribable),
          template,
          ...(input.entityType ? { entityType: input.entityType } : {}),
          ...(input.entityId ? { entityId: input.entityId } : {}),
          // The outbox row carries the record's org; the queue only falls back
          // to the recipient's own org when the caller has none (`0060` §1).
          orgId: input.orgId ?? null,
          eventKey,
          scheduledFor: group.scheduledFor ?? undefined,
          sendNow: group.decision === 'send',
          unsubscribable: group.unsubscribable,
          ...(group.unsubscribable ? { unsubscribeUrls } : {}),
          // The policy has already been applied per recipient above.
          applyPolicy: false,
          idempotencyKey: dedupePrefix,
        })
      }
    }

    if (digests.length > 0) {
      await enqueueDigestRows(digests, {
        eventKey: notificationKey,
        title: subject,
        body: paragraphs[0] ?? null,
        deepLink,
        orgId: input.orgId ?? null,
      })
    }
  } catch (error) {
    // The in-app rows are already written; mail is best-effort.
    console.error(
      'notification mail failed:',
      error instanceof Error ? error.message : error,
    )
  }
}

/** Gmail's practical per-message recipient limit, with headroom. */
const BATCH_SIZE = 40

async function enqueueDigestRows(
  items: readonly { recipient: EmailAddress; meta: RecipientMeta }[],
  content: {
    eventKey: string
    title: string
    body: string | null
    deepLink: string
    orgId: string | null
  },
): Promise<void> {
  const admin = createAdminClient()
  const scheduledFor = nextDigestSlot(new Date()).toISOString()

  for (const item of items) {
    if (!item.meta.userId) continue

    const { data: existing } = await admin
      .from('notification_digest_queue')
      .select('id')
      .eq('user_id', item.meta.userId)
      .eq('event_key', content.eventKey)
      .eq('channel', 'digest')
      .is('sent_at', null)
      .maybeSingle()

    if (existing) continue

    const payload: Json = {
      title: content.title,
      body: content.body,
      deepLink: content.deepLink,
      subject: content.title,
      to: item.recipient.email,
    }

    await admin.from('notification_digest_queue').insert({
      user_id: item.meta.userId,
      org_id: content.orgId ?? item.meta.orgId ?? null,
      event_key: content.eventKey,
      channel: 'digest',
      payload,
      scheduled_for: scheduledFor,
    })
  }
}

// ── Security alerts ─────────────────────────────────────────────────────────

/**
 * One security alert to one person (new device, seat/role change, break-glass).
 * Security mail bypasses quiet hours and the daily cap, and cannot be
 * unsubscribed (policy §2.2).
 *
 * The dedupe identity is the **event**, never the person: two alerts about the
 * same user are two alerts. A caller that omits `eventId` gets a fresh one, so
 * a later alert can never be suppressed by the first (audit 06 H3).
 */
export async function sendSecurityAlert(input: {
  userId: string
  orgId?: string | null
  title: string
  body: string
  deepLink?: string
  eventKey?: string
  eventId?: string
}): Promise<void> {
  const recipient = await profileRecipient(input.userId)
  if (!recipient) return

  await sendPortalEmail({
    to: [recipient],
    subject: input.title,
    paragraphs: [input.body],
    eyebrow: 'Security',
    action: {
      label: 'Review your account',
      path: input.deepLink ?? '/settings',
    },
    eventKey: input.eventKey ?? 'security.alert',
    entityType: 'profiles',
    entityId: input.userId,
    // A seat/role alert belongs to the org whose seat changed; the recipient's
    // own org is the fallback when the caller did not know it.
    orgId: input.orgId ?? null,
    // The alert identity is the event, not the person: the user id stays the
    // record pointer, while the instance keeps a later alert distinct.
    eventInstance: input.eventId ?? randomUUID(),
  })
}
