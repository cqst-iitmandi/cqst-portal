import 'server-only'

import { emailPalette } from '@/emails/theme'
import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import {
  DEFAULT_PREFERENCE,
  eventKeyForTemplate,
  isWithinCoalesceWindow,
  nextDigestSlot,
  notificationDedupeKey,
  planDelivery,
  resolveEventPolicy,
  resolveSeatHolder,
  UNSUBSCRIBE_PATH,
  type DeliveryPlan,
} from '@/lib/notification-policy'
import { getActiveOrg } from '@/lib/org'
import type { RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

import { brandedEmail } from './brand'
import { dedupeRecipients } from './broadcast'
import { queueAndSendEmail } from './queue'
import {
  emptyMeta,
  insertNotifications,
  loadDeliveryMeta,
  type NotificationInsert,
  type RecipientMeta,
} from './recipient-policy'
import type { EmailAddress } from './types'

/**
 * Best-effort workflow notifications.
 *
 * Every domain action that changes somebody's queue or answers a request sends
 * one of these. The call site supplies the words and the recipients; **the
 * policy engine decides the channel** (`src/lib/notification-policy.ts`):
 *
 *   - an in-app notification is written for every portal recipient;
 *   - email is queued only for the classes the policy allows, with the per-role
 *     daily cap, quiet hours, coalescing and dedupe applied per recipient;
 *   - capped or quiet-hour mail folds into `notification_digest_queue`, so it
 *     is delayed rather than dropped.
 *
 * The HTML is built by `brandedEmail` and every interpolated paragraph is
 * escaped, while the plain-text alternative carries the same words unescaped.
 * The body names the record's reference when it has one and always links to
 * the portal, so a message can be acted on without guessing which record it
 * is about.
 *
 * Recipients are active profiles only, deduplicated and capped at
 * `MAX_EMAIL_RECIPIENTS`. The service-role client is used for the lookups
 * because RLS hides other members' emails from the actor.
 */

export const MAX_EMAIL_RECIPIENTS = 500

/** Gmail's practical per-message recipient limit, with headroom. */
const BATCH_SIZE = 40

export interface PortalRecipient {
  id: string
  email: string
  name: string
}

export interface PortalEmailInput {
  to: readonly EmailAddress[]
  subject: string
  /** Body paragraphs, unescaped. The helper escapes them for HTML. */
  paragraphs: readonly string[]
  /** Short uppercase line above the body. */
  eyebrow?: string
  /** Record reference shown in the body and used by the subject tag. */
  reference?: string | null
  /** Call to action; `path` may be relative to the portal. */
  action?: { label: string; path: string } | null
  /** Active org code for the message letterhead; CQST when omitted. */
  orgCode?: string | null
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
  const paragraphs = input.paragraphs
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)

  const referenceLine = input.reference ? `Reference: ${input.reference}` : null
  const unsubscribeUrl = absoluteUrl(UNSUBSCRIBE_PATH)

  const text = [
    ...paragraphs,
    ...(referenceLine ? [referenceLine] : []),
    `Open the CQST Portal: ${url}`,
  ].join('\n\n')

  const bodyWithoutFooter = [
    ...paragraphs.map(
      (paragraph) =>
        `<p style="margin:0 0 12px">${escapeHtmlMultiline(paragraph)}</p>`,
    ),
    ...(referenceLine
      ? [
          `<p style="margin:0 0 12px;color:${emailPalette.inkMuted};font-size:12px">${escapeHtmlMultiline(referenceLine)}</p>`,
        ]
      : []),
    `<p style="margin:0;color:${emailPalette.inkMuted};font-size:12px">Open the portal: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
  ].join('')

  const footer = `<p style="margin:12px 0 0;color:${emailPalette.inkMuted};font-size:11px">You can change or switch off routine email in <a href="${escapeHtml(unsubscribeUrl)}">notification settings</a>. Formal decisions and security alerts always send.</p>`

  const htmlFor = (unsubscribable: boolean): string =>
    brandedEmail(unsubscribable ? `${bodyWithoutFooter}${footer}` : bodyWithoutFooter, {
      ...(input.eyebrow ? { eyebrow: input.eyebrow } : {}),
      ...(input.orgCode ? { orgCode: input.orgCode } : {}),
      ...(input.action
        ? { action: { label: input.action.label, url } }
        : { action: { label: 'Open the CQST Portal', url } }),
    })

  const subject = singleLine(input.subject)
  const recordRef = input.entityId ?? input.reference ?? null
  const notificationKey = recordRef ? `${eventKey}:${recordRef}` : eventKey
  const deepLink = input.action?.path ?? '/notifications'
  const recordId =
    input.entityId && /^[0-9a-f-]{36}$/i.test(input.entityId) ? input.entityId : null

  try {
    const meta = await loadDeliveryMeta(recipients, policy.category, template, now)
    const notifications: NotificationInsert[] = []
    const groups = new Map<string, EmailGroup>()
    const digests: Array<{ recipient: EmailAddress; meta: RecipientMeta }> = []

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

      if (
        plan.email !== 'send' &&
        plan.email !== 'deferred' &&
        plan.email !== 'digest'
      ) {
        continue
      }

      // Same event key to the same person inside five minutes is one message.
      if (isWithinCoalesceWindow(info?.lastEmailedAt, now, policy.coalesceMinutes)) {
        continue
      }

      // An external party has no digest to join, so a digest-class message is
      // simply sent.
      const decision: 'send' | 'deferred' =
        plan.email === 'deferred' ? 'deferred' : 'send'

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

    for (const group of groups.values()) {
      for (let index = 0; index < group.recipients.length; index += BATCH_SIZE) {
        await queueAndSendEmail({
          to: group.recipients.slice(index, index + BATCH_SIZE),
          subject,
          text,
          html: htmlFor(group.unsubscribable),
          template,
          ...(input.entityType ? { entityType: input.entityType } : {}),
          ...(input.entityId ? { entityId: input.entityId } : {}),
          eventKey,
          scheduledFor: group.scheduledFor ?? undefined,
          sendNow: group.decision === 'send',
          // The policy has already been applied per recipient above.
          applyPolicy: false,
          idempotencyKey: notificationDedupeKey(
            eventKey,
            'recipients',
            recordRef ?? subject,
          ),
        })
      }
    }

    if (digests.length > 0) {
      await enqueueDigestRows(digests, {
        eventKey,
        title: subject,
        body: paragraphs[0] ?? null,
        deepLink,
        orgId: input.orgId ?? null,
      })
    }
  } catch (error) {
    // Notifications are best-effort; the primary action already succeeded.
    console.error(
      'notification delivery failed:',
      error instanceof Error ? error.message : error,
    )
  }
}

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
    entityId: input.eventId ?? input.userId,
  })
}

// ── Recipients ──────────────────────────────────────────────────────────────

interface ProfilePick {
  id: string
  email: string
  full_name: string
  display_name: string | null
  org_id: string | null
}

function toRecipient(row: ProfilePick): PortalRecipient {
  return {
    id: row.id,
    email: row.email,
    name: row.display_name?.trim() || row.full_name,
  }
}

function byEmail(recipients: readonly PortalRecipient[]): PortalRecipient[] {
  const seen = new Set<string>()
  const result: PortalRecipient[] = []
  for (const recipient of recipients) {
    const key = recipient.email.trim().toLowerCase()
    if (!key.includes('@') || seen.has(key)) continue
    seen.add(key)
    result.push(recipient)
    if (result.length >= MAX_EMAIL_RECIPIENTS) break
  }
  return result
}

/** Active, sendable profiles for the given ids. */
export async function profileRecipients(
  userIds: readonly string[],
): Promise<PortalRecipient[]> {
  const ids = [...new Set(userIds.filter((id) => id.length > 0))]
  if (ids.length === 0) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name, org_id')
    .in('id', ids.slice(0, MAX_EMAIL_RECIPIENTS))
    .eq('status', 'active')

  return byEmail((data ?? []).map(toRecipient))
}

export async function profileRecipient(
  userId: string | null | undefined,
): Promise<PortalRecipient | null> {
  if (!userId) return null
  const [recipient] = await profileRecipients([userId])
  return recipient ?? null
}

/** Active holders of any of `roles`, with expired grants ignored. */
export async function roleRecipients(
  roles: readonly RoleKey[],
): Promise<PortalRecipient[]> {
  if (roles.length === 0) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .in('role_key', [...roles])
    .limit(MAX_EMAIL_RECIPIENTS * 5)

  const now = Date.now()
  const userIds = (data ?? [])
    .filter((row) => row.expires_at === null || Date.parse(row.expires_at) > now)
    .map((row) => row.user_id)

  return profileRecipients([...new Set(userIds)])
}

/**
 * The org whose office/chair seat applies. An explicit id wins; otherwise the
 * request's active org, then the seeded CQST org (the only org today).
 */
async function resolveOrgId(explicit?: string | null): Promise<string | null> {
  if (explicit) return explicit

  try {
    const active = await getActiveOrg()
    if (active) return active.id
  } catch {
    // Outside a request scope (a cron worker) there are no cookies to read.
  }

  const admin = createAdminClient()
  const { data } = await admin
    .from('org_units')
    .select('id')
    .eq('code', 'CQST')
    .maybeSingle()

  return data?.id ?? null
}

/**
 * Seat-aware office/chair resolution.
 *
 * The live `org_role_seats` holder is the stable address and wins. The legacy
 * global role is consulted **only when no live seat row exists at all** — the
 * same transitional bridge as `app.is_org_office()` in 0045 — so a seat
 * transfer really moves authority without editing `user_roles`.
 */
async function seatRecipients(
  role: 'office' | 'chair',
  legacyRoles: readonly RoleKey[],
  orgId?: string | null,
): Promise<PortalRecipient[]> {
  const org = await resolveOrgId(orgId)

  if (org) {
    const admin = createAdminClient()
    const today = new Date().toISOString().slice(0, 10)

    const { data } = await admin
      .from('org_role_seats')
      .select('holder_id, starts_on, ends_on')
      .eq('org_id', org)
      .eq('role_key', role)

    const live = (data ?? []).filter(
      (row) =>
        row.starts_on <= today && (row.ends_on === null || row.ends_on > today),
    )

    if (live.length > 0) {
      const holders = resolveSeatHolder(
        live.map((row) => ({ holderId: row.holder_id })),
        [],
      )
      return profileRecipients(holders)
    }
  }

  return roleRecipients([...legacyRoles, 'super_admin'])
}

export function officeRecipients(orgId?: string | null): Promise<PortalRecipient[]> {
  return seatRecipients('office', ['office'], orgId)
}

export function chairRecipients(orgId?: string | null): Promise<PortalRecipient[]> {
  return seatRecipients('chair', ['chair'], orgId)
}

/** Every active member, used by a centre-wide publication. */
export async function allActiveRecipients(): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name, org_id')
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail((data ?? []).map(toRecipient))
}

/**
 * The applicant's live advisors. Primaries win when a scholar has several, so
 * the first-stage approver is the person actually responsible. A guide/PI is a
 * person: their own address is used, never a seat (§3).
 */
export async function advisorRecipients(
  studentId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const { data } = await admin
    .from('advisor_assignments')
    .select('advisor_id, is_primary, effective_to')
    .eq('student_id', studentId)
    .eq('status', 'accepted')
    .lte('effective_from', today)

  const live = (data ?? []).filter(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  const primaries = live.filter((row) => row.is_primary)
  const chosen = primaries.length > 0 ? primaries : live

  return profileRecipients([...new Set(chosen.map((row) => row.advisor_id))])
}

/** A professor's advisees, for an `advisees` announcement audience. */
export async function adviseeRecipients(
  advisorId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id, effective_to')
    .eq('advisor_id', advisorId)
    .eq('status', 'accepted')
    .lte('effective_from', today)

  const live = (data ?? []).filter(
    (row) => row.effective_to === null || row.effective_to >= today,
  )

  return profileRecipients([...new Set(live.map((row) => row.student_id))])
}

export function resourceManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

export function computeManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

export async function groupMemberRecipients(
  groupId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name, org_id')
    .eq('group_id', groupId)
    .eq('status', 'active')
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail((data ?? []).map(toRecipient))
}

export async function projectMemberRecipients(
  projectId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('project_members')
    .select('user_id')
    .eq('project_id', projectId)
    .eq('status', 'active')
    .limit(MAX_EMAIL_RECIPIENTS * 2)

  return profileRecipients([...new Set((data ?? []).map((row) => row.user_id))])
}

/**
 * Who a leave request waits on: the advisor (or the office when the applicant
 * is faculty) at stage 1, the chair at stage 2.
 */
export async function leaveStageRecipients(
  stage: number,
  applicantId: string,
): Promise<PortalRecipient[]> {
  if (stage >= 2) return chairRecipients()

  const advisors = await advisorRecipients(applicantId)
  if (advisors.length > 0) return advisors

  // No advisor: the office decides a faculty member's stage-1 request.
  return officeRecipients()
}

/**
 * Who a claim waits on, mirroring `claims/routing.ts`: the office, the guide,
 * or the chair at the second stage of a guide → chair route.
 */
export async function claimStageRecipients(
  route: 'office' | 'guide' | 'guide_chair',
  stage: number,
  claimantId: string,
): Promise<PortalRecipient[]> {
  if (route === 'guide_chair' && stage >= 2) return chairRecipients()
  if (route === 'office') return officeRecipients()

  const guides = await advisorRecipients(claimantId)
  return guides.length > 0 ? guides : officeRecipients()
}

/** The office and the requester's guide may both decide a hall booking. */
export async function bookingApproverRecipients(
  requesterId: string,
): Promise<PortalRecipient[]> {
  const [office, guides] = await Promise.all([
    officeRecipients(),
    advisorRecipients(requesterId),
  ])
  return byEmail([...office, ...guides])
}
