'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  DEFAULT_PREFERENCE,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_ON_CONFLICT,
  NOTIFICATION_URGENCIES,
  isChangelogEventKey,
  isNotificationEventKey,
  nextDigestSlot,
  type CategoryPreference,
  type NotificationCategory,
} from '@/lib/notification-policy'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { enqueueChangelogDigests } from '@/server/email/changelog'
import { clearRoutineUnsubscribe } from '@/server/email/unsubscribe'
import { requirePageAccess } from '@/server/auth/guard'
import { getSession } from '@/server/auth/session'
import type { Json } from '@/types/database'

/**
 * Notification centre reads and mutations.
 *
 * Reads and preference writes use the request-scoped client: RLS is the
 * authority and a person can only see or change their own rows. Fan-out uses
 * the service role because the actor is writing rows for other people, and the
 * action first proves the caller is office/chair/super-admin.
 */

export type NotificationActionResult =
  { ok: true; message?: string } | { ok: false; message: string }

export type NotificationFilter = 'all' | 'unread' | NotificationCategory

export interface NotificationListItem {
  id: string
  title: string
  body: string | null
  category: string
  urgency: string
  deep_link: string | null
  record_type: string | null
  record_id: string | null
  read_at: string | null
  created_at: string
  event_key: string | null
}

const DEFAULT_PAGE_SIZE = 40
const MAX_PAGE_SIZE = 100

/** Policy §5: one event never fans out to more than 500 recipients. */
const MAX_NOTIFICATION_RECIPIENTS = 500

/** PostgREST `in.(...)` chunks, so a 500-id list stays under the URL limit. */
const RECIPIENT_CHUNK = 100

const FILTER_VALUES = ['all', 'unread', ...NOTIFICATION_CATEGORIES] as const
const filterSchema = z.enum(FILTER_VALUES)

function toFilter(value: string | null | undefined): NotificationFilter {
  const parsed = filterSchema.safeParse(value)
  return parsed.success ? parsed.data : 'all'
}

/**
 * Keyset-paginated list, one query per page (policy §6). `before` is the
 * `created_at` of the last row already shown.
 */
export async function listNotifications(input?: {
  filter?: string | null
  before?: string | null
  limit?: number
}): Promise<NotificationListItem[]> {
  const session = await requirePageAccess('/notifications')
  const supabase = await createClient()
  const filter = toFilter(input?.filter)
  const limit = Math.min(Math.max(input?.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)

  let query = supabase
    .from('notifications')
    .select(
      'id, title, body, category, urgency, deep_link, record_type, record_id, read_at, created_at, event_key',
    )
    .eq('user_id', session.id)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (filter === 'unread') query = query.is('read_at', null)
  else if (filter !== 'all') query = query.eq('category', filter)

  if (input?.before && !Number.isNaN(Date.parse(input.before))) {
    query = query.lt('created_at', input.before)
  }

  const { data } = await query
  return (data ?? []) as NotificationListItem[]
}

/** Real bell count. `0` when there is no session or the read fails. */
export async function getUnreadNotificationCount(): Promise<number> {
  try {
    const session = await getSession()
    if (!session) return 0

    const supabase = await createClient()
    const { count } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', session.id)
      .is('read_at', null)

    return count ?? 0
  } catch {
    return 0
  }
}

// ── Delivery metrics ────────────────────────────────────────────────────────

/** Aggregate delivery state over the last seven days. No addresses, no bodies. */
export interface DeliveryMetrics {
  queued: number
  sent: number
  failed: number
  suppressed: number
  bounced: number
  since: string
}

const METRICS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** Office, chair or platform owner: the roles that may read the mail ledger. */
function canViewDeliveryMetrics(session: {
  isSuperAdmin: boolean
  isOrgOffice: boolean
  isOrgChair: boolean
  roles: readonly string[]
}): boolean {
  return (
    session.isSuperAdmin ||
    session.isOrgOffice ||
    session.isOrgChair ||
    session.roles.includes('office') ||
    session.roles.includes('chair')
  )
}

/**
 * Queue age and failure counts for the notification centre header.
 *
 * Only aggregates are returned: never an address, subject or body. The
 * outbox read goes through RLS (`email_outbox_select` is exactly these roles);
 * the bounce count comes from `email_events`, which has no client policy, so it
 * is read with the service role *after* the role check above. Each count is a
 * `head: true` aggregate over a seven-day window, not a row fetch.
 */
export async function getDeliveryMetrics(): Promise<DeliveryMetrics | null> {
  const session = await getSession()
  if (!session || !canViewDeliveryMetrics(session)) return null

  const sinceDate = new Date(Date.now() - METRICS_WINDOW_MS)
  const since = sinceDate.toISOString()
  const supabase = await createClient()

  const countOutbox = async (
    status: 'queued' | 'sent' | 'failed' | 'suppressed',
    column: 'created_at' | 'sent_at',
  ): Promise<number> => {
    const { count, error } = await supabase
      .from('email_outbox')
      .select('id', { count: 'exact', head: true })
      .eq('status', status)
      .gte(column, since)

    if (error) {
      console.error('delivery metrics read failed:', error.message)
      return 0
    }
    return count ?? 0
  }

  // The backlog is a live gauge, not a window: an old queued row is the point.
  const { count: queued, error: queuedError } = await supabase
    .from('email_outbox')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'queued')

  if (queuedError) {
    console.error('delivery metrics backlog read failed:', queuedError.message)
    return null
  }

  const [sent, failed, suppressed] = await Promise.all([
    countOutbox('sent', 'sent_at'),
    countOutbox('failed', 'created_at'),
    countOutbox('suppressed', 'created_at'),
  ])

  const admin = createAdminClient()
  const { count: bounced } = await admin
    .from('email_events')
    .select('id', { count: 'exact', head: true })
    .eq('event', 'bounced')
    .gte('created_at', since)

  return {
    queued: queued ?? 0,
    sent,
    failed,
    suppressed,
    bounced: bounced ?? 0,
    since,
  }
}

const idSchema = z.object({ id: z.string().uuid() })

export async function markNotificationRead(
  input: unknown,
): Promise<NotificationActionResult> {
  const session = await requirePageAccess('/notifications')
  const parsed = idSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'That notification does not exist.' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', parsed.data.id)
    .eq('user_id', session.id)
    .is('read_at', null)

  if (error) return { ok: false, message: error.message }

  revalidatePath('/notifications')
  return { ok: true }
}

export async function markAllNotificationsRead(): Promise<NotificationActionResult> {
  const session = await requirePageAccess('/notifications')
  const supabase = await createClient()

  const { error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', session.id)
    .is('read_at', null)

  if (error) return { ok: false, message: error.message }

  revalidatePath('/notifications')
  return { ok: true, message: 'All notifications marked as read.' }
}

// ── Preferences ─────────────────────────────────────────────────────────────

export type NotificationPreferences = Record<NotificationCategory, CategoryPreference>

function defaultPreferences(): NotificationPreferences {
  return NOTIFICATION_CATEGORIES.reduce((accumulator, category) => {
    accumulator[category] = { ...DEFAULT_PREFERENCE }
    return accumulator
  }, {} as NotificationPreferences)
}

/** The person's own preference matrix, with defaults for missing rows. */
export async function readNotificationPreferences(): Promise<NotificationPreferences> {
  const session = await requirePageAccess('/settings')
  const supabase = await createClient()
  const result = defaultPreferences()

  const { data } = await supabase
    .from('notification_preferences')
    .select('category, in_app, push, email, digest')
    .eq('user_id', session.id)

  for (const row of data ?? []) {
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(row.category)) {
      continue
    }
    result[row.category as NotificationCategory] = {
      in_app: row.in_app,
      push: row.push,
      email: row.email,
      digest: row.digest,
    }
  }

  return result
}

const preferenceSchema = z.object({
  preferences: z
    .array(
      z.object({
        category: z.enum(NOTIFICATION_CATEGORIES),
        in_app: z.boolean(),
        push: z.boolean(),
        email: z.boolean(),
        digest: z.boolean(),
      }),
    )
    .min(1)
    .max(NOTIFICATION_CATEGORIES.length),
})

export async function updateNotificationPreferences(
  input: unknown,
): Promise<NotificationActionResult> {
  const session = await requirePageAccess('/settings')

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change its preferences.' }
  }

  const parsed = preferenceSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
    }
  }

  const supabase = await createClient()
  const rows = parsed.data.preferences.map((preference) => {
    // Decisions and security alerts are never optional; the check exists here
    // and in `planDelivery`, because a client can post any JSON it likes.
    const locked =
      preference.category === 'decision' || preference.category === 'security'
    return {
      user_id: session.id,
      category: preference.category,
      in_app: locked ? true : preference.in_app,
      push: preference.push,
      email: locked ? true : preference.email,
      digest: preference.digest,
      updated_at: new Date().toISOString(),
    }
  })

  // A row means an **explicit** choice. Saving the form unchanged must not turn
  // the documented default (notably `digest = true`) into consent for platform
  // changelog mail, so a category left at every default is deleted instead of
  // upserted. `hasPreference` in the policy engine then stays meaningful.
  const explicit = rows.filter(
    (row) =>
      row.in_app !== DEFAULT_PREFERENCE.in_app ||
      row.push !== DEFAULT_PREFERENCE.push ||
      row.email !== DEFAULT_PREFERENCE.email ||
      row.digest !== DEFAULT_PREFERENCE.digest,
  )
  const defaulted = rows
    .filter((row) => !explicit.includes(row))
    .map((row) => row.category)

  if (defaulted.length > 0) {
    const { error } = await supabase
      .from('notification_preferences')
      .delete()
      .eq('user_id', session.id)
      .in('category', defaulted)

    if (error) return { ok: false, message: error.message }
  }

  if (explicit.length > 0) {
    const { error } = await supabase
      .from('notification_preferences')
      .upsert(explicit, { onConflict: 'user_id,category' })

    if (error) return { ok: false, message: error.message }
  }

  // Saving the matrix is also the documented way back from a one-click
  // unsubscribe. An explicit re-enable of *routine* mail clears the durable
  // opt-out; saving the form unchanged does not, because no routine row above
  // differs from the defaults.
  const reenabled = explicit.some(
    (row) =>
      row.category !== 'decision' &&
      row.category !== 'security' &&
      (row.email || row.digest),
  )

  if (reenabled) {
    const cleared = await clearRoutineUnsubscribe(session.id)
    if (!cleared) {
      return {
        ok: false,
        message:
          'Preferences saved, but the previous unsubscribe could not be cleared. Try saving again.',
      }
    }
  }

  revalidatePath('/settings')
  revalidatePath('/notifications')
  return { ok: true, message: 'Notification preferences saved.' }
}

// ── Digest ──────────────────────────────────────────────────────────────────

const digestSchema = z.object({
  eventKey: z.string().trim().min(3).max(120),
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().max(500).optional().nullable(),
  deepLink: z.string().trim().max(500).optional().nullable(),
})

/**
 * Queue one item for the caller's next digest. Used by modules that produce a
 * routine notice without an email of its own (policy §2.2: reminders are
 * batched, never per-item).
 */
export async function enqueueDigestItem(
  input: unknown,
): Promise<NotificationActionResult> {
  const session = await requirePageAccess('/notifications')
  const parsed = digestSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Check the digest item.' }

  const admin = createAdminClient()
  const payload: Json = {
    title: parsed.data.title,
    body: parsed.data.body ?? null,
    deepLink: parsed.data.deepLink ?? '/notifications',
    subject: parsed.data.title,
    to: session.email,
  }

  const { error } = await admin.from('notification_digest_queue').insert({
    user_id: session.id,
    org_id: session.orgId,
    event_key: parsed.data.eventKey,
    channel: 'digest',
    payload,
    scheduled_for: nextDigestSlot(new Date()).toISOString(),
  })

  if (error) return { ok: false, message: error.message }
  return { ok: true, message: 'Added to your digest.' }
}

// ── Fan-out (office / chair / super-admin) ──────────────────────────────────

const fanOutSchema = z.object({
  recipients: z
    .array(z.string().uuid())
    .min(1, 'Choose at least one recipient.')
    .max(
      MAX_NOTIFICATION_RECIPIENTS,
      `One event fan-out is limited to ${MAX_NOTIFICATION_RECIPIENTS} recipients. Use a broadcast/digest job for a larger group.`,
    ),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().max(500).optional().nullable(),
  category: z.enum(NOTIFICATION_CATEGORIES),
  urgency: z.enum(NOTIFICATION_URGENCIES),
  eventKey: z.string().trim().min(3).max(160),
  deepLink: z.string().trim().max(500).optional().nullable(),
  recordType: z.string().trim().max(80).optional().nullable(),
  recordId: z.string().uuid().optional().nullable(),
})

/**
 * Insert one notification per recipient in batched statements (500 per chunk).
 * The unique `(org_id, user_id, event_key)` constraint (0072) makes a retried
 * call a no-op inside the recipient's org only.
 */
export async function createNotificationsForRecipients(
  input: unknown,
): Promise<NotificationActionResult & { inserted?: number }> {
  const session = await requirePageAccess('/notifications')

  const allowed =
    session.isSuperAdmin ||
    session.isOrgOffice ||
    session.isOrgChair ||
    session.roles.includes('office') ||
    session.roles.includes('chair')

  if (!allowed) {
    return {
      ok: false,
      message: 'Only the office, chair or platform admin can fan out notifications.',
    }
  }

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can send notifications.' }
  }

  const parsed = fanOutSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the notification.',
    }
  }

  if (!isNotificationEventKey(parsed.data.eventKey)) {
    return {
      ok: false,
      message: 'That notification event is not one the portal recognises.',
    }
  }

  const recipients = [...new Set(parsed.data.recipients)]
  if (recipients.length > MAX_NOTIFICATION_RECIPIENTS) {
    return {
      ok: false,
      message: `One event fan-out is limited to ${MAX_NOTIFICATION_RECIPIENTS} recipients.`,
    }
  }

  // Validate the caller-supplied list against real, active accounts before
  // writing rows. A forged UUID, a cross-org id or a suspended account is
  // rejected rather than silently stamped with the actor's org (audit 06 M12).
  const admin = createAdminClient()
  const orgByRecipient = new Map<string, string | null>()
  const inactive = new Set<string>()

  for (let index = 0; index < recipients.length; index += RECIPIENT_CHUNK) {
    const batch = recipients.slice(index, index + RECIPIENT_CHUNK)
    const { data, error } = await admin
      .from('profiles')
      .select('id, org_id, status')
      .in('id', batch)

    if (error) return { ok: false, message: error.message }

    for (const profile of data ?? []) {
      orgByRecipient.set(profile.id, profile.org_id)
      if (profile.status !== 'active') inactive.add(profile.id)
    }
  }

  const unknown = recipients.filter((id) => !orgByRecipient.has(id))
  if (unknown.length > 0) {
    return { ok: false, message: 'Some recipients are not portal accounts.' }
  }

  if (inactive.size > 0) {
    return { ok: false, message: 'Only active accounts can receive a notification.' }
  }

  if (!session.isSuperAdmin) {
    const foreign = recipients.filter((id) => orgByRecipient.get(id) !== session.orgId)
    if (foreign.length > 0) {
      return {
        ok: false,
        message: 'A notification cannot be sent to a member of another centre.',
      }
    }
  }

  const rows = recipients.map((userId) => ({
    user_id: userId,
    org_id: orgByRecipient.get(userId) ?? session.orgId,
    event_key: parsed.data.eventKey,
    category: parsed.data.category,
    urgency: parsed.data.urgency,
    title: parsed.data.title,
    body: parsed.data.body ?? null,
    deep_link: parsed.data.deepLink ?? '/notifications',
    record_type: parsed.data.recordType ?? null,
    record_id: parsed.data.recordId ?? null,
  }))

  let inserted = 0
  for (let index = 0; index < rows.length; index += MAX_NOTIFICATION_RECIPIENTS) {
    const chunk = rows.slice(index, index + MAX_NOTIFICATION_RECIPIENTS)
    const { data, error } = await admin
      .from('notifications')
      .upsert(chunk, {
        onConflict: NOTIFICATION_ON_CONFLICT,
        ignoreDuplicates: true,
      })
      .select('id')

    if (error) return { ok: false, message: error.message }
    inserted += data?.length ?? 0
  }

  // A changelog is in-app for everyone and email only for an explicit digest
  // opt-in (policy §2.1). The platform console uses this action with a
  // `platform.changelog.<id>` key; the digest step runs here so neither caller
  // has to remember it.
  if (isChangelogEventKey(parsed.data.eventKey)) {
    await enqueueChangelogDigests({
      eventKey: parsed.data.eventKey,
      userIds: recipients,
      title: parsed.data.title,
      body: parsed.data.body ?? null,
      deepLink: parsed.data.deepLink ?? '/notifications',
      orgId: session.orgId,
    }).catch(() => 0)
  }

  revalidatePath('/notifications')
  return {
    ok: true,
    inserted,
    message:
      inserted === rows.length
        ? 'Notification sent.'
        : 'Notification sent to new recipients only.',
  }
}
