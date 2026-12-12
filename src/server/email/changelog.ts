import 'server-only'

import {
  buildChangelogNotificationRows,
  changelogEventKey,
  nextDigestSlot,
} from '@/lib/notification-policy'
import { createAdminClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

import { insertNotifications } from './recipient-policy'

/**
 * Platform changelog fan-out (`announcements.kind = 'changelog'`,
 * audience = all).
 *
 * In-app only, for every active account, one row per person per changelog.
 * Email happens only when the person has an **explicit** announcement-digest
 * preference: the default `digest = true` is a sensible default for routine
 * notices, not consent for platform mail (policy §2.1).
 *
 * Idempotent by `event_key = announcement.changelog:<announcement id>`: the
 * `(user_id, event_key)` unique constraint makes a retry a no-op, and the
 * digest queue has its own per-(user, event, channel) uniqueness.
 */

export const CHANGELOG_KIND = 'changelog'

const PAGE = 1000
const CHUNK = 500

export interface ChangelogNotificationInput {
  announcementId: string
  title: string
  body?: string | null
  orgId?: string | null
  /** Optional in-app path; defaults to the announcement page. */
  deepLink?: string
}

export async function notifyChangelogPublished(
  input: ChangelogNotificationInput,
): Promise<{ notified: number; digested: number }> {
  const admin = createAdminClient()

  // Every active account, paged: a platform changelog is not capped at 500.
  const userIds: string[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from('profiles')
      .select('id')
      .eq('status', 'active')
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1)

    if (error || !data || data.length === 0) break
    userIds.push(...data.map((row) => row.id))
    if (data.length < PAGE) break
  }

  if (userIds.length === 0) return { notified: 0, digested: 0 }

  const rows = buildChangelogNotificationRows({
    announcementId: input.announcementId,
    orgId: input.orgId ?? null,
    title: input.title,
    body: input.body ?? null,
    ...(input.deepLink ? { deepLink: input.deepLink } : {}),
    userIds,
  })

  await insertNotifications(rows)

  const digested = await enqueueChangelogDigests({
    eventKey: changelogEventKey(input.announcementId),
    userIds,
    title: input.title,
    body: input.body ?? null,
    deepLink: input.deepLink ?? `/announcements/${input.announcementId}`,
    orgId: input.orgId ?? null,
  })

  return { notified: rows.length, digested }
}

/**
 * Queue the next digest for the people who explicitly opted into announcement
 * mail. The default `digest = true` is not consent: only a stored preference
 * row with `digest = true` counts.
 */
export async function enqueueChangelogDigests(input: {
  eventKey: string
  userIds: readonly string[]
  title: string
  body?: string | null
  deepLink: string
  orgId?: string | null
}): Promise<number> {
  const admin = createAdminClient()
  const userIds = [...new Set(input.userIds)].slice(0, 20_000)
  if (userIds.length === 0) return 0

  const optedIn: string[] = []
  for (let index = 0; index < userIds.length; index += CHUNK) {
    const batch = userIds.slice(index, index + CHUNK)
    const { data } = await admin
      .from('notification_preferences')
      .select('user_id, digest')
      .eq('category', 'announcement')
      .eq('digest', true)
      .in('user_id', batch)

    for (const row of data ?? []) optedIn.push(row.user_id)
  }

  if (optedIn.length === 0) return 0

  const scheduledFor = nextDigestSlot(new Date()).toISOString()
  let digested = 0

  for (let index = 0; index < optedIn.length; index += CHUNK) {
    const batch = optedIn.slice(index, index + CHUNK)
    const { data: profiles } = await admin
      .from('profiles')
      .select('id, email, org_id')
      .in('id', batch)
      .eq('status', 'active')

    for (const profile of profiles ?? []) {
      const payload: Json = {
        title: input.title.slice(0, 160),
        body: input.body?.slice(0, 500) ?? null,
        deepLink: input.deepLink,
        subject: input.title.slice(0, 160),
        to: profile.email,
        template: 'announcement-changelog',
      }

      const { error } = await admin.from('notification_digest_queue').insert({
        user_id: profile.id,
        org_id: input.orgId ?? profile.org_id,
        event_key: input.eventKey,
        channel: 'digest',
        payload,
        scheduled_for: scheduledFor,
      })

      if (!error) digested += 1
    }
  }

  return digested
}
