import 'server-only'

import {
  DEFAULT_PREFERENCE,
  NOTIFICATION_ON_CONFLICT,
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
 * category preferences, today's email count and the coalescing timestamp. Every
 * `in.(...)` filter is chunked: 500 UUIDs is ~18 KB in the query string, past
 * Node's 16 KB header limit, so an unchunked fan-out failed as a whole and took
 * the in-app rows with it (audit 06 H2). The same loader serves
 * `sendPortalEmail()` (which plans per recipient) and `queueAndSendEmail()`
 * (which gates a direct call site that did not plan).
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

/**
 * The map plus whether every read succeeded. A failed read must not turn into
 * "no policy": the caller skips mail and still writes in-app rows instead of
 * sending ungated (audit 06 H2).
 */
export interface DeliveryMetaResult {
  meta: Map<string, RecipientMeta>
  ok: boolean
}

export interface RecipientIdentity {
  userId: string
  orgId: string | null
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

/** PostgREST `in.(...)` chunks: 100 keeps the query string well under 16 KB. */
export const QUERY_CHUNK = 100

function chunk<T>(items: readonly T[], size: number = QUERY_CHUNK): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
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

/**
 * Portal identities for a set of addresses, chunked. Used by the policy loader
 * and by the degraded path where mail is skipped but the bell still updates.
 */
export async function lookupRecipientIdentities(
  emails: readonly string[],
): Promise<Map<string, RecipientIdentity>> {
  const admin = createAdminClient()
  const result = new Map<string, RecipientIdentity>()
  const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))]
  if (unique.length === 0) return result

  for (const batch of chunk(unique)) {
    const { data } = await admin
      .from('profiles')
      .select('id, email, org_id')
      .in('email', batch)
      .eq('status', 'active')

    for (const row of data ?? []) {
      result.set(row.email.trim().toLowerCase(), {
        userId: row.id,
        orgId: row.org_id,
      })
    }
  }

  return result
}

export async function loadDeliveryMeta(
  recipients: readonly EmailAddress[],
  category: string,
  template: string,
  now: Date,
): Promise<DeliveryMetaResult> {
  const admin = createAdminClient()
  const emails = [...new Set(recipients.map((r) => r.email.trim().toLowerCase()))]
  const result = new Map<string, RecipientMeta>()

  if (emails.length === 0) return { meta: result, ok: true }

  const dayStart = startOfIstDay(now).toISOString()
  const coalesceStart = new Date(now.getTime() - 5 * 60_000).toISOString()

  let ok = true
  const byEmail = new Map<string, ProfilePick>()
  const todayCount = new Map<string, number>()
  const lastEmail = new Map<string, Date>()
  const unsubscribed = new Set<string>()

  for (const batch of chunk(emails)) {
    const [
      { data: profiles, error: profileError },
      { data: todayRows, error: todayError },
      { data: recentRows, error: recentError },
      { data: optOuts, error: optOutError },
    ] = await Promise.all([
      admin
        .from('profiles')
        .select('id, email, full_name, display_name, org_id')
        .in('email', batch)
        .eq('status', 'active'),
      admin
        .from('email_outbox')
        .select('to_email, template')
        .in('to_email', batch)
        .neq('status', 'suppressed')
        .gte('created_at', dayStart),
      admin
        .from('email_outbox')
        .select('to_email, created_at')
        .in('to_email', batch)
        .eq('template', template)
        .gte('created_at', coalesceStart),
      admin.from('email_unsubscribes').select('email').in('email', batch),
    ])

    if (profileError || todayError || recentError || optOutError) ok = false

    for (const row of optOuts ?? []) {
      unsubscribed.add(row.email.trim().toLowerCase())
    }

    for (const profile of (profiles ?? []) as ProfilePick[]) {
      byEmail.set(profile.email.trim().toLowerCase(), profile)
    }

    for (const row of todayRows ?? []) {
      // Statutory, security and recovery mail is exempt from the cap (§2.2); it
      // must not eat the person's routine allowance.
      const rowClass = resolveEventPolicy(eventKeyForTemplate(row.template)).email
      if (isExemptClass(rowClass)) continue

      const key = row.to_email.trim().toLowerCase()
      todayCount.set(key, (todayCount.get(key) ?? 0) + 1)
    }

    for (const row of recentRows ?? []) {
      const key = row.to_email.trim().toLowerCase()
      const at = new Date(row.created_at)
      const current = lastEmail.get(key)
      if (!current || at > current) lastEmail.set(key, at)
    }
  }

  const ids = [...byEmail.values()].map((profile) => profile.id)
  const rolesByUser = new Map<string, string[]>()
  const preferenceByUser = new Map<string, CategoryPreference>()

  for (const batch of chunk(ids)) {
    const [
      { data: roles, error: roleError },
      { data: preferences, error: preferenceError },
    ] = await Promise.all([
      admin
        .from('user_roles')
        .select('user_id, role_key, expires_at')
        .in('user_id', batch),
      admin
        .from('notification_preferences')
        .select('user_id, in_app, push, email, digest')
        .in('user_id', batch)
        .eq('category', category),
    ])

    if (roleError || preferenceError) ok = false

    const nowMs = now.getTime()
    for (const row of (roles ?? []) as RolePick[]) {
      if (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs) continue
      const current = rolesByUser.get(row.user_id) ?? []
      current.push(row.role_key)
      rolesByUser.set(row.user_id, current)
    }

    for (const row of (preferences ?? []) as PreferencePick[]) {
      preferenceByUser.set(row.user_id, {
        in_app: row.in_app,
        push: row.push,
        email: row.email,
        digest: row.digest,
      })
    }
  }

  for (const email of emails) {
    const profile = byEmail.get(email)
    const optedOut = unsubscribed.has(email)
    result.set(email, {
      userId: profile?.id ?? null,
      orgId: profile?.org_id ?? null,
      role: emailRoleFor(profile ? (rolesByUser.get(profile.id) ?? []) : []),
      preference: optedOut
        ? { ...DEFAULT_PREFERENCE, email: false, digest: false }
        : profile
          ? (preferenceByUser.get(profile.id) ?? DEFAULT_PREFERENCE)
          : DEFAULT_PREFERENCE,
      // A durable opt-out counts as an explicit choice even when the person has
      // no preference row (a preference reset must not re-subscribe them).
      hasPreference: Boolean((profile && preferenceByUser.has(profile.id)) || optedOut),
      emailsSentToday: todayCount.get(email) ?? 0,
      lastEmailedAt: lastEmail.get(email) ?? null,
    })
  }

  return { meta: result, ok }
}

/**
 * Non-exempt mail actually **sent** today (IST). The dispatcher must count this
 * at send time: a 40-message overnight backlog was created yesterday, so a
 * created-at count would release it all at 08:00, ten times a scholar's cap.
 */
export async function countEmailsSentToday(
  emails: readonly string[],
  now: Date,
): Promise<Map<string, number>> {
  const admin = createAdminClient()
  const dayStart = startOfIstDay(now).toISOString()
  const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))]
  const result = new Map<string, number>()
  if (unique.length === 0) return result

  for (const batch of chunk(unique)) {
    const { data, error } = await admin
      .from('email_outbox')
      .select('to_email, template')
      .in('to_email', batch)
      .gte('sent_at', dayStart)

    if (error) {
      console.error('sent-today count failed:', error.message)
      continue
    }

    for (const row of data ?? []) {
      const rowClass = resolveEventPolicy(eventKeyForTemplate(row.template)).email
      if (isExemptClass(rowClass)) continue
      const key = row.to_email.trim().toLowerCase()
      result.set(key, (result.get(key) ?? 0) + 1)
    }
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
    const chunkRows = rows.slice(index, index + NOTIFICATION_CHUNK)
    // The (org_id, user_id, event_key) unique constraint is the idempotency
    // guarantee (0072); a retried action updates nothing instead of
    // duplicating the bell, and the same event in a second org is a new row.
    const { error } = await admin.from('notifications').upsert(chunkRows, {
      onConflict: NOTIFICATION_ON_CONFLICT,
      ignoreDuplicates: true,
    })

    if (error) {
      // A notification must never roll back the action that already committed.
      console.error('notification insert failed:', error.message)
      return
    }
  }
}
