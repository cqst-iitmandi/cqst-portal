import 'server-only'

import * as webpush from 'web-push'
import type { PushSubscription } from 'web-push'

/**
 * Web push delivery.
 *
 * VAPID keys identify this application to the browser's push service. They are
 * generated once and stored in the environment — rotating them invalidates
 * every existing subscription, so treat a rotation like a session reset.
 *
 * A 404/410 from the push service means the browser has discarded the
 * subscription; those rows are deleted rather than retried forever.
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
 */
export async function notifyUsersPush(
  userIds: readonly string[],
  payload: PushPayload,
): Promise<void> {
  if (!pushReady() || userIds.length === 0) return

  try {
    const { createAdminClient } = await import('@/lib/supabase/server')
    const admin = createAdminClient()
    const { data: subs } = await admin
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .in('user_id', [...new Set(userIds)])

    if (!subs || subs.length === 0) return
    const result = await sendPushToSubscriptions(subs, payload)
    if (result.gone.length > 0) {
      await admin.from('push_subscriptions').delete().in('id', result.gone)
    }
  } catch {
    // Push is best-effort; never fail the primary action.
  }
}
