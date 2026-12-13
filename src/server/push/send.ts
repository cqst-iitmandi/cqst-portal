import 'server-only'

import * as webpush from 'web-push'
import type { PushSubscription } from 'web-push'

import {
  planDelivery,
  resolveEventPolicy,
} from '@/lib/notification-policy'
import { loadDeliveryMeta } from '@/server/email/recipient-policy'
import { enforceRateLimit } from '@/server/security/rate-limit'

/**
 * Web push delivery.
 *
 * VAPID keys identify this application to the browser's push service. They are
 * generated once and stored in the environment — rotating them invalidates
 * every existing subscription, so treat a rotation like a session reset.
 *
 * A 404/410 from the push service means the browser has discarded the
 * subscription; those rows are deleted rather than retried forever.
 *
 * Push is not a parallel delivery bus: it runs through the same policy engine
 * as mail (`planDelivery`), so a category with push off, a routine event in
 * quiet hours, or a chat/ticket notice that the contract sends in-app only does
 * not vibrate the phone. Fan-out is capped per org per minute.
 */

export interface PushPayload {
  title: string
  body: string
  url?: string
  tag?: string
}

export interface PushSubscriptionRow {
  id: string
  endpoint: string
  p256dh: string
  auth: string
}

/** Events a URL-identified call site is really sending. */
const URL_EVENT_KEYS: readonly { prefix: string; eventKey: string }[] = [
  { prefix: '/leave', eventKey: 'leave.decision' },
  { prefix: '/claims', eventKey: 'claim.decision' },
  { prefix: '/approvals', eventKey: 'leave.approval' },
  { prefix: '/meetings', eventKey: 'meeting.invite' },
  { prefix: '/bookings', eventKey: 'booking.requested' },
  { prefix: '/tickets', eventKey: 'system.generic' },
  { prefix: '/chat', eventKey: 'system.generic' },
]

function eventKeyForPayload(payload: PushPayload): string {
  const url = payload.url ?? ''
  return (
    URL_EVENT_KEYS.find((entry) => url.startsWith(entry.prefix))?.eventKey ??
    'system.generic'
  )
}

/** Contracts §2: 60 pushes per org per minute, counted in the database. */
const PUSH_ORG_LIMIT = 60
const PUSH_WINDOW_SECONDS = 60

let configured = false

function configure(): boolean {
  if (configured) return true

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT ?? 'mailto:cqst.internal@gmail.com'

  if (!publicKey || !privateKey) return false

  webpush.setVapidDetails(subject, publicKey, privateKey)
  configured = true
  return true
}

export function isPushConfigured(): boolean {
  return configure()
}

export type PushResult = {
  sent: number
  gone: string[]
  failed: number
}

/** Sends to a set of subscriptions and reports which ones should be deleted. */
export async function sendPushToSubscriptions(
  subscriptions: readonly PushSubscriptionRow[],
  payload: PushPayload,
): Promise<PushResult> {
  if (!configure()) {
    return { sent: 0, gone: [], failed: subscriptions.length }
  }

  const body = JSON.stringify(payload)
  const gone: string[] = []
  let sent = 0
  let failed = 0

  await Promise.all(
    subscriptions.map(async (row) => {
      const subscription: PushSubscription = {
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
      }

      try {
        await webpush.sendNotification(subscription, body, { TTL: 3600 })
        sent += 1
      } catch (error) {
        const statusCode =
          typeof error === 'object' && error !== null && 'statusCode' in error
            ? Number((error as { statusCode?: number }).statusCode)
            : 0

        if (statusCode === 404 || statusCode === 410) {
          gone.push(row.id)
        } else {
          failed += 1
        }
      }
    }),
  )

  return { sent, gone, failed }
}

/** The public key the browser needs to subscribe. */
export function getPublicVapidKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null
}

/** True when the deployment can send push at all. */
export function pushReady(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY,
  )
}

/**
 * Looks up push subscriptions for `userIds`, sends the notification, and
 * removes expired (404/410) subscriptions. Safe to call fire-and-forget.
 *
 * `options.eventKey` identifies the event when the call site knows it. The
 * existing three call sites pass only a URL; `eventKeyForPayload` maps that to
 * the same policy entry so they cannot bypass the preference matrix.
 */
export async function notifyUsersPush(
  userIds: readonly string[],
  payload: PushPayload,
  options?: { eventKey?: string; orgId?: string | null },
): Promise<void> {
  if (!pushReady() || userIds.length === 0) return

  try {
    const { createAdminClient } = await import('@/lib/supabase/server')
    const admin = createAdminClient()
    const ids = [...new Set(userIds)].filter((id) => id.length > 0)
    if (ids.length === 0) return

    const eventKey =
      options?.eventKey ?? eventKeyForPayload(payload)
    const policy = resolveEventPolicy(eventKey)
    const now = new Date()

    const { data: profiles } = await admin
      .from('profiles')
      .select('id, email, org_id')
      .in('id', ids)
      .eq('status', 'active')

    if (!profiles || profiles.length === 0) return

    const emails = profiles.map((profile) => profile.email)
    const meta = await loadDeliveryMeta(
      emails.map((email) => ({ email })),
      policy.category,
      'push-notification',
      now,
    ).catch(() => null)

    const allowed = profiles.filter((profile) => {
      const info = meta?.meta.get(profile.email.trim().toLowerCase())
      const plan = planDelivery(eventKey, {
        now,
        role: info?.role ?? 'other',
        preference: info?.preference ?? null,
        hasPreference: info?.hasPreference ?? false,
        emailsSentToday: 0,
        external: false,
      })
      return plan.push
    })

    if (allowed.length === 0) return

    const orgId =
      options?.orgId ??
      allowed.find((profile) => profile.org_id)?.org_id ??
      null

    const withinBudget = await enforceRateLimit(
      'push.org',
      orgId ?? 'platform',
      PUSH_ORG_LIMIT,
      PUSH_WINDOW_SECONDS,
    )
    if (!withinBudget) {
      console.warn(`push fan-out capped for org ${orgId ?? 'platform'}`)
      return
    }

    const { data: subs } = await admin
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .in('user_id', allowed.map((profile) => profile.id))

    if (!subs || subs.length === 0) return
    const result = await sendPushToSubscriptions(subs, payload)
    if (result.gone.length > 0) {
      await admin.from('push_subscriptions').delete().in('id', result.gone)
    }
  } catch {
    // Push is best-effort; never fail the primary action.
  }
}

/**
 * Drops every endpoint this account registered. Called on sign-out: a shared
 * lab machine or a borrowed laptop must not keep receiving the previous
 * person's decisions and security alerts.
 */
export async function deletePushSubscriptionsForUser(
  userId: string,
): Promise<void> {
  try {
    const { createAdminClient } = await import('@/lib/supabase/server')
    const admin = createAdminClient()
    await admin.from('push_subscriptions').delete().eq('user_id', userId)
  } catch {
    // Sign-out must succeed even when push cleanup fails.
  }
}
