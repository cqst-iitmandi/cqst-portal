import 'server-only'

import {
  DEFAULT_PREFERENCE,
  emailRoleFor,
  eventKeyForTemplate,
  isExemptClass,
  resolveEventPolicy,
  startOfIstDay,
  type CategoryPreference,
  type EmailRole,
} from '@/lib/notification-policy'
import { createAdminClient } from '@/lib/supabase/server'

import type { EmailAddress } from './types'

/**
 * Recipient metadata for the policy engine.
 *
 * One read per dimension for the whole recipient set - profiles, live roles,
 * category preferences, today's email count and the coalescing timestamp. The
 * same loader serves `sendPortalEmail()` (which plans per recipient) and
 * `queueAndSendEmail()` (which gates a direct call site that did not plan).
 */

export interface RecipientMeta {
  userId: string | null
  orgId: string | null
  role: EmailRole
  preference: CategoryPreference
  /** True when a `notification_preferences` row exists for this category. */
  hasPreference: boolean
  emailsSentToday: number
  lastEmailedAt: Date | null
}

interface ProfilePick {
  id: string
  email: string
  full_name: string
  display_name: string | null
  org_id: string | null
}

interface PreferencePick {
  user_id: string
  in_app: boolean
  push: boolean
  email: boolean
  digest: boolean
}

interface RolePick {
  user_id: string
  role_key: string
  expires_at: string | null
}

export function emptyMeta(): RecipientMeta {
  return {
    userId: null,
    orgId: null,
    role: 'other',
    preference: DEFAULT_PREFERENCE,
    hasPreference: false,
    emailsSentToday: 0,
    lastEmailedAt: null,
  }
}

export async function loadDeliveryMeta(
  recipients: readonly EmailAddress[],
  category: string,
  template: string,
  now: Date,
): Promise<Map<string, RecipientMeta>> {
  const admin = createAdminClient()
  const emails = [...new Set(recipients.map((r) => r.email.trim().toLowerCase()))]
  const result = new Map<string, RecipientMeta>()

  if (emails.length === 0) return result

  const dayStart = startOfIstDay(now).toISOString()
  const coalesceStart = new Date(now.getTime() - 5 * 60_000).toISOString()

  const [{ data: profiles }, { data: todayRows }, { data: recentRows }] =
    await Promise.all([
      admin
        .from('profiles')
        .select('id, email, full_name, display_name, org_id')
        .in('email', emails)
        .eq('status', 'active'),
      admin
        .from('email_outbox')
        .select('to_email, template')
        .in('to_email', emails)
        .gte('created_at', dayStart),
      admin
        .from('email_outbox')
        .select('to_email, created_at')
        .in('to_email', emails)
        .eq('template', template)
        .gte('created_at', coalesceStart),
    ])

  const byEmail = new Map<string, ProfilePick>()
  for (const profile of (profiles ?? []) as ProfilePick[]) {
    byEmail.set(profile.email.trim().toLowerCase(), profile)
  }

  const sentToday = new Map<string, number>()
  for (const row of todayRows ?? []) {
    // Statutory, security and recovery mail is exempt from the cap (§2.2); it
    // must not eat the person's routine allowance.
    const rowClass = resolveEventPolicy(eventKeyForTemplate(row.template)).email
    if (isExemptClass(rowClass)) continue

    const key = row.to_email.trim().toLowerCase()
    sentToday.set(key, (sentToday.get(key) ?? 0) + 1)
  }

  const lastEmail = new Map<string, Date>()
  for (const row of recentRows ?? []) {
    const key = row.to_email.trim().toLowerCase()
    const at = new Date(row.created_at)
    const current = lastEmail.get(key)
    if (!current || at > current) lastEmail.set(key, at)
  }

  const ids = [...byEmail.values()].map((profile) => profile.id)
  let roleRows: RolePick[] = []
  let preferenceRows: PreferencePick[] = []

  if (ids.length > 0) {
    const [{ data: roles }, { data: preferences }] = await Promise.all([
      admin.from('user_roles').select('user_id, role_key, expires_at').in('user_id', ids),
      admin
        .from('notification_preferences')
        .select('user_id, in_app, push, email, digest')
        .in('user_id', ids)
        .eq('category', category),
    ])
    roleRows = (roles ?? []) as RolePick[]
    preferenceRows = (preferences ?? []) as PreferencePick[]
  }

  const rolesByUser = new Map<string, string[]>()
  const nowMs = now.getTime()
  for (const row of roleRows) {
    if (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs) continue
    const current = rolesByUser.get(row.user_id) ?? []
    current.push(row.role_key)
    rolesByUser.set(row.user_id, current)
  }

  const preferenceByUser = new Map<string, CategoryPreference>()
  for (const row of preferenceRows) {
    preferenceByUser.set(row.user_id, {
      in_app: row.in_app,
      push: row.push,
      email: row.email,
      digest: row.digest,
    })
  }

  for (const email of emails) {
    const profile = byEmail.get(email)
    result.set(email, {
      userId: profile?.id ?? null,
      orgId: profile?.org_id ?? null,
      role: emailRoleFor(profile ? (rolesByUser.get(profile.id) ?? []) : []),
      preference: profile
        ? (preferenceByUser.get(profile.id) ?? DEFAULT_PREFERENCE)
        : DEFAULT_PREFERENCE,
      hasPreference: Boolean(profile && preferenceByUser.has(profile.id)),
      emailsSentToday: sentToday.get(email) ?? 0,
      lastEmailedAt: lastEmail.get(email) ?? null,
    })
  }

  return result
}

// ── In-app rows ─────────────────────────────────────────────────────────────

export interface NotificationInsert {
  user_id: string
  org_id: string | null
  event_key: string
  category: string
  urgency: string
  title: string
  body: string | null
  deep_link: string
  record_type: string | null
  record_id: string | null
}

const NOTIFICATION_CHUNK = 500

export async function insertNotifications(
  rows: readonly NotificationInsert[],
): Promise<void> {
  if (rows.length === 0) return
  const admin = createAdminClient()

  for (let index = 0; index < rows.length; index += NOTIFICATION_CHUNK) {
    const chunk = rows.slice(index, index + NOTIFICATION_CHUNK)
    // The (user_id, event_key) unique constraint is the idempotency guarantee;
    // a retried action updates nothing instead of duplicating the bell.
    const { error } = await admin
      .from('notifications')
      .upsert(chunk, { onConflict: 'user_id,event_key', ignoreDuplicates: true })

    if (error) {
      // A notification must never roll back the action that already committed.
      console.error('notification insert failed:', error.message)
      return
    }
  }
}
