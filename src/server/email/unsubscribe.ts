import 'server-only'

import {
  eventKeyForTemplate,
  isUnsubscribable,
  NOTIFICATION_CATEGORIES,
  resolveEventPolicy,
  type NotificationCategory,
} from '@/lib/notification-policy'
import { env } from '@/lib/env'
import { createAdminClient } from '@/lib/supabase/server'

import { recordEmailEvent } from './events'
import {
  listUnsubscribeHeaders,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
  type UnsubscribeTokenVerification,
} from './unsubscribe-token'

/**
 * One-click unsubscribe (docs/NOTIFICATIONS_AND_SCALE.md §2.2, §4).
 *
 * A routine message carries `List-Unsubscribe` + `List-Unsubscribe-Post`, so a
 * mail client can switch the person's routine mail off without a portal
 * session. Decision, security and statutory classes are never unsubscribable;
 * they ignore the preference and keep sending (the policy engine enforces that
 * in `planDelivery`, not here).
 *
 * "Suppressed" means one thing only: the address hard-bounced. A routine
 * opt-out is a preference, not a suppression — the difference matters, because
 * an unsubscribe must not stop a leave decision.
 */

/** Categories a person may switch off. Decisions and security stay on. */
const UNSUBSCRIBABLE_CATEGORIES: readonly NotificationCategory[] =
  NOTIFICATION_CATEGORIES.filter(
    (category) => category !== 'decision' && category !== 'security',
  )

function signingSecrets(): string[] {
  return [env.signingSecret, env.signingSecretPrevious].filter(
    (secret): secret is string => Boolean(secret),
  )
}

/** Absolute URL a routine message carries, or `null` when no key is set. */
export function unsubscribeUrlFor(userId: string): string | null {
  const token = signUnsubscribeToken({ userId, secret: env.signingSecret })
  if (!token) return null
  const base = env.appUrl.replace(/\/+$/, '')
  return `${base}/api/unsubscribe?t=${encodeURIComponent(token)}`
}

/** RFC 2369/8058 headers for a routine message; `{}` when unavailable. */
export function unsubscribeHeadersFor(
  userId: string | null | undefined,
): Record<string, string> {
  if (!userId) return {}
  return listUnsubscribeHeaders(unsubscribeUrlFor(userId))
}

/** Verify a link without touching the database. */
export function verifyUnsubscribeLink(token: string): UnsubscribeTokenVerification {
  const secrets = signingSecrets()
  if (secrets.length === 0) return { ok: false, reason: 'bad_signature' }
  return verifyUnsubscribeToken(token, secrets)
}

export interface UnsubscribeResult {
  ok: boolean
  /** True when the person was already off. The endpoint stays idempotent. */
  alreadyOff: boolean
}

/**
 * Record a routine opt-out and stop mail that is already queued.
 *
 * The preference rows drive `planDelivery`; `email_unsubscribes` is the durable
 * record (it survives a preference reset and is readable by the office), and it
 * is read by `loadDeliveryMeta` as a hard "routine mail off" flag. Pending
 * outbox rows of an unsubscribable class are suppressed, and the pending digest
 * is dropped, so nothing already queued arrives after the click.
 */
export async function applyRoutineUnsubscribe(input: {
  userId: string
  source: 'one-click' | 'link' | 'manual'
}): Promise<UnsubscribeResult> {
  const admin = createAdminClient()

  const { data: profile } = await admin
    .from('profiles')
    .select('id, email, org_id')
    .eq('id', input.userId)
    .maybeSingle()

  if (!profile) return { ok: false, alreadyOff: false }

  const now = new Date().toISOString()
  const rows = UNSUBSCRIBABLE_CATEGORIES.map((category) => ({
    user_id: profile.id,
    org_id: profile.org_id,
    category,
    // In-app is the fallback channel and is never switched off by an email
    // unsubscribe. Push is a separate explicit opt-in.
    in_app: true,
    email: false,
    digest: false,
    updated_at: now,
  }))

  const { data: existing } = await admin
    .from('email_unsubscribes')
    .select('email')
    .eq('email', profile.email)
    .maybeSingle()

  const { error: preferenceError } = await admin
    .from('notification_preferences')
    .upsert(rows, { onConflict: 'user_id,category' })

  if (preferenceError) {
    console.error('unsubscribe preference write failed:', preferenceError.message)
    return { ok: false, alreadyOff: false }
  }

  const { error: recordError } = await admin.from('email_unsubscribes').upsert(
    {
      email: profile.email,
      user_id: profile.id,
      scope: 'routine',
      reason: 'recipient opted out of routine email',
      updated_at: now,
    },
    { onConflict: 'email' },
  )

  if (recordError) {
    // The preference rows already stop future mail; keep going so the pending
    // queue is still cleaned up, but surface the missing audit row.
    console.error('unsubscribe audit write failed:', recordError.message)
  }

  // Stop mail already queued from before the click. Only an unsubscribable
  // class is touched: a queued leave decision must still be delivered.
  const { data: pending } = await admin
    .from('email_outbox')
    .select('id, template')
    .eq('to_email', profile.email)
    .in('status', ['queued', 'failed'])
    .limit(500)

  const stoppable = (pending ?? []).filter((row) =>
    isUnsubscribable(resolveEventPolicy(eventKeyForTemplate(row.template)).email),
  )

  if (stoppable.length > 0) {
    const ids = stoppable.map((row) => row.id)
    await admin
      .from('email_outbox')
      .update({ status: 'suppressed', last_error: 'recipient unsubscribed' })
      .in('id', ids)

    await recordEmailEvent({
      orgId: profile.org_id,
      toEmail: profile.email,
      event: 'unsubscribed',
      detail: { source: input.source, stopped: ids.length },
    })
  } else {
    await recordEmailEvent({
      orgId: profile.org_id,
      toEmail: profile.email,
      event: 'unsubscribed',
      detail: { source: input.source, stopped: 0 },
    })
  }

  // A digest queued for tomorrow morning is mail the person just opted out of.
  await admin
    .from('notification_digest_queue')
    .delete()
    .eq('user_id', profile.id)
    .is('sent_at', null)

  return { ok: true, alreadyOff: Boolean(existing) }
}

/**
 * The settings page is the way back: an explicit re-enable of a routine
 * category clears the durable opt-out. Without this the unsubscribe row would
 * override the person's later choice for ever.
 */
export async function clearRoutineUnsubscribe(userId: string): Promise<boolean> {
  const admin = createAdminClient()
  const { error } = await admin.from('email_unsubscribes').delete().eq('user_id', userId)

  if (error) {
    console.error('unsubscribe clear failed:', error.message)
    return false
  }
  return true
}
