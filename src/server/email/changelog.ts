import 'server-only'

import { changelogEventKey, nextDigestSlot } from '@/lib/notification-policy'
import { createAdminClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'

/**
 * Platform changelog digest fan-out (`announcements.kind = 'changelog'`,
 * audience = all).
 *
 * In-app rows are written by the publisher (`src/server/actions/platform.ts`)
 * so the console owns its own copy and link. This module owns the one piece the
 * publisher must not forget: email happens only when the person has an
 * **explicit** announcement-digest preference. The default `digest = true` is a
 * sensible default for routine notices, not consent for platform mail
 * (policy §2.1).
 *
 * Idempotent by `event_key = announcement.changelog:<announcement id>`: the
 * digest queue has its own per-(user, event, channel) uniqueness.
 */

const CHUNK = 100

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
      // A digest row is the *person's* row, so it belongs to their org. An org
      // changelog must not queue mail for a member of another org, and a
      // platform changelog (orgId null) must not force every recipient into the
      // publisher's org (0060 §3 makes the boundary restrictive).
      if (input.orgId && profile.org_id && profile.org_id !== input.orgId) continue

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
        org_id: profile.org_id ?? input.orgId ?? null,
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

/** The stable key for a published changelog, re-exported for callers. */
export { changelogEventKey }
