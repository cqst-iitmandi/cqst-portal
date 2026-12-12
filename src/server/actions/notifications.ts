'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  DEFAULT_PREFERENCE,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_URGENCIES,
  isChangelogEventKey,
  nextDigestSlot,
  type CategoryPreference,
  type NotificationCategory,
} from '@/lib/notification-policy'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { enqueueChangelogDigests } from '@/server/email/changelog'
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
  | { ok: true; message?: string }
  | { ok: false; message: string }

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

const idSchema = z.object({ id: z.string().uuid() })

export async function markNotificationRead(input: unknown): Promise<NotificationActionResult> {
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
    const locked = preference.category === 'decision' || preference.category === 'security'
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

  const { error } = await supabase
    .from('notification_preferences')
    .upsert(rows, { onConflict: 'user_id,category' })

  if (error) return { ok: false, message: error.message }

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
export async function enqueueDigestItem(input: unknown): Promise<NotificationActionResult> {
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
 * The unique `(user_id, event_key)` constraint makes a retried call a no-op.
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
    return { ok: false, message: 'Only the office, chair or platform admin can fan out notifications.' }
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

  const recipients = [...new Set(parsed.data.recipients)]
  if (recipients.length > MAX_NOTIFICATION_RECIPIENTS) {
    return {
      ok: false,
      message: `One event fan-out is limited to ${MAX_NOTIFICATION_RECIPIENTS} recipients.`,
    }
  }

  const rows = recipients.map((userId) => ({
    user_id: userId,
    org_id: session.orgId,
    event_key: parsed.data.eventKey,
    category: parsed.data.category,
    urgency: parsed.data.urgency,
    title: parsed.data.title,
    body: parsed.data.body ?? null,
    deep_link: parsed.data.deepLink ?? '/notifications',
    record_type: parsed.data.recordType ?? null,
    record_id: parsed.data.recordId ?? null,
  }))

  const admin = createAdminClient()
  for (let index = 0; index < rows.length; index += MAX_NOTIFICATION_RECIPIENTS) {
    const chunk = rows.slice(index, index + MAX_NOTIFICATION_RECIPIENTS)
    const { error } = await admin
      .from('notifications')
      .upsert(chunk, { onConflict: 'user_id,event_key', ignoreDuplicates: true })

    if (error) return { ok: false, message: error.message }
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
  return { ok: true, inserted: rows.length, message: 'Notification sent.' }
}
