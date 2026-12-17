/**
 * Notification and email policy.
 *
 * This module is **pure**: no database, no React, no environment, no clock. It
 * is the TypeScript mirror of `docs/NOTIFICATIONS_AND_SCALE.md` §2, §3 and §5,
 * and it is the only place that decides which channel an event may use. The
 * runtime (`src/server/email/notify.ts`, `queue.ts`) reads the decision from
 * here; a call site never chooses email on its own.
 *
 * The rules implemented:
 *
 *   in-app first  — every event writes a notification row.
 *   push          — immediate events only, and only when the person enabled it.
 *   email         — formal records, statutory/security mail and account
 *                   recovery; never chat, never a routine announcement.
 *   digest        — reminders and routine notices, or anything the per-role
 *                   daily cap or quiet hours would otherwise drop.
 *   caps           prof 10/day, chair 15/day, office 30/day, scholar 5/day.
 *   quiet hours   20:00–08:00 IST, non-exempt mail waits for the next 08:00.
 *   coalescing    the same event key inside 5 minutes is one message.
 *   dedupe        one message per (event, recipient, decision), even on retry.
 *   unsubscribe   non-statutory mail honours the preference; decision,
 *                 security and statutory mail cannot be unsubscribed.
 */

import type { RoleKey } from '@/lib/rbac'

// =============================================================================
//  TAXONOMY (docs/NOTIFICATIONS_AND_SCALE.md §5)
// =============================================================================

export const NOTIFICATION_CATEGORIES = [
  'approval',
  'decision',
  'booking',
  'meeting',
  'task',
  'announcement',
  'security',
  'system',
] as const

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]

export const NOTIFICATION_URGENCIES = ['immediate', 'daily', 'weekly'] as const
export type NotificationUrgency = (typeof NOTIFICATION_URGENCIES)[number]

export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'email', 'digest'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]

/**
 * How email treats an event. The class, not the call site, decides caps, quiet
 * hours and whether an opt-out applies.
 */
export type EmailPolicyClass =
  /** In-app only. Chat, routine status, compute progress. */
  | 'never'
  /** Digest only (daily/weekly batch). Reminders, routine notices. */
  | 'digest'
  /** Formal workflow mail: submission, approval waiting. Unsubscribable. */
  | 'workflow'
  /** Decision record. Cannot be unsubscribed, waits outside quiet hours. */
  | 'decision'
  /** Deadline/office notice. Bypasses quiet hours and the cap. */
  | 'statutory'
  /** Security alert. Bypasses quiet hours and the cap. */
  | 'security'
  /**
   * Account recovery / onboarding link. Bypasses every limit: it is the only
   * way into the account.
   */
  | 'transactional'

export interface EventPolicy {
  /** Human label used by the notification centre filters. */
  label: string
  category: NotificationCategory
  urgency: NotificationUrgency
  email: EmailPolicyClass
  /** Minutes inside which the same event folds into one message. */
  coalesceMinutes: number
  /** True for formal records that may be sent outside IST office hours. */
  timeSensitive?: boolean
  /**
   * Email requires an explicit digest opt-in. Platform changelogs are in-app
   * only for everyone else (the default digest flag is not consent).
   */
  emailOptInRequired?: boolean
}

// =============================================================================
//  EVENT REGISTRY
// =============================================================================

/** The stable event keys. Templates map onto these in `TEMPLATE_EVENT_KEYS`. */
export const EVENT_POLICY = {
  // ── Leave ────────────────────────────────────────────────────────────────
  'leave.submitted': {
    label: 'Leave request submitted',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'leave.approval': {
    label: 'Leave moved to the next approver',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'leave.withdrawn': {
    label: 'Leave withdrawn',
    category: 'approval',
    urgency: 'daily',
    email: 'never',
    coalesceMinutes: 5,
  },
  'leave.decision': {
    label: 'Leave decision',
    category: 'decision',
    urgency: 'immediate',
    email: 'decision',
    coalesceMinutes: 5,
  },
  'leave.exemption': {
    label: 'Leave exemption record',
    category: 'decision',
    urgency: 'daily',
    email: 'decision',
    coalesceMinutes: 5,
  },

  // ── Claims ───────────────────────────────────────────────────────────────
  'claim.submitted': {
    label: 'Claim submitted',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'claim.approval': {
    label: 'Claim moved to the next approver',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'claim.decision': {
    label: 'Claim decision',
    category: 'decision',
    urgency: 'immediate',
    email: 'decision',
    coalesceMinutes: 5,
  },

  // ── Bookings ─────────────────────────────────────────────────────────────
  'booking.requested': {
    label: 'Booking request',
    category: 'booking',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'booking.decision': {
    label: 'Booking decision',
    category: 'decision',
    urgency: 'immediate',
    email: 'decision',
    coalesceMinutes: 5,
  },
  'booking.confirmed': {
    label: 'Booking confirmed',
    category: 'booking',
    urgency: 'daily',
    email: 'never',
    coalesceMinutes: 5,
  },
  'booking.withdrawn': {
    label: 'Booking withdrawn',
    category: 'booking',
    urgency: 'daily',
    email: 'never',
    coalesceMinutes: 5,
  },
  'booking.cancelled': {
    label: 'Booking cancelled',
    category: 'booking',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'booking.adjacent': {
    label: 'Adjacent slot released',
    category: 'booking',
    urgency: 'daily',
    email: 'never',
    coalesceMinutes: 5,
  },
  'booking.invite': {
    label: 'Booking invitation',
    category: 'booking',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },

  // ── Meetings ─────────────────────────────────────────────────────────────
  'meeting.invite': {
    label: 'Meeting invitation',
    category: 'meeting',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'meeting.cancelled': {
    label: 'Meeting cancelled',
    category: 'meeting',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'meeting.committee': {
    label: 'Committee invitation',
    category: 'meeting',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },

  // ── Announcements and events ─────────────────────────────────────────────
  'announcement.published': {
    label: 'Announcement published',
    category: 'announcement',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 5,
    emailOptInRequired: true,
  },
  'announcement.event': {
    label: 'Calendar event published',
    category: 'announcement',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 5,
    emailOptInRequired: true,
  },
  'announcement.event-cancelled': {
    label: 'Calendar event cancelled',
    category: 'announcement',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 5,
    emailOptInRequired: true,
  },
  'announcement.calendar': {
    label: 'Academic calendar notice',
    category: 'announcement',
    urgency: 'daily',
    email: 'statutory',
    coalesceMinutes: 5,
    timeSensitive: true,
  },
  'announcement.changelog': {
    label: 'Platform changelog',
    category: 'announcement',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 0,
    // A changelog is never mail-shaped: in-app for everyone, digest only for a
    // person who explicitly opted in.
    emailOptInRequired: true,
  },

  // ── Tasks and minutes ────────────────────────────────────────────────────
  'task.assigned': {
    label: 'Task assigned',
    category: 'task',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 5,
    emailOptInRequired: true,
  },
  'task.ta-allocation': {
    label: 'TA duty allocation',
    category: 'task',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'reminder.deadline': {
    label: 'Deadline reminder',
    category: 'task',
    urgency: 'weekly',
    email: 'digest',
    coalesceMinutes: 5,
    emailOptInRequired: true,
  },
  'minutes.submitted': {
    label: 'Minutes submitted',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'minutes.decision': {
    label: 'Minutes decision',
    category: 'decision',
    urgency: 'immediate',
    email: 'decision',
    coalesceMinutes: 5,
  },

  // ── Onboarding and account ───────────────────────────────────────────────
  'onboarding.received': {
    label: 'Onboarding form received',
    category: 'approval',
    urgency: 'immediate',
    // The acknowledgement goes to the applicant's personal address and may be
    // their only proof that the form arrived; it is account-recovery-shaped,
    // not a routine notice, so it is never dropped and never capped
    // (audit 06 M5).
    email: 'transactional',
    coalesceMinutes: 5,
  },
  'onboarding.guide-invite': {
    label: 'Guide invitation',
    category: 'approval',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'onboarding.office-review': {
    label: 'Onboarding awaiting office review',
    category: 'approval',
    urgency: 'immediate',
    // A formal queue item for the office seat: workflow mail, not in-app only.
    // Without this the office never learns an application is ready (audit 06
    // M5).
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'onboarding.decision': {
    label: 'Onboarding decision',
    category: 'decision',
    urgency: 'immediate',
    email: 'decision',
    coalesceMinutes: 5,
  },
  'account.otp': {
    label: 'One-time code',
    category: 'security',
    urgency: 'immediate',
    email: 'transactional',
    coalesceMinutes: 0,
    timeSensitive: true,
  },
  'account.recovery': {
    label: 'Password reset',
    category: 'security',
    urgency: 'immediate',
    email: 'transactional',
    coalesceMinutes: 0,
    timeSensitive: true,
  },

  // ── Security, freeze and platform ────────────────────────────────────────
  'security.alert': {
    label: 'Security alert',
    category: 'security',
    urgency: 'immediate',
    email: 'security',
    coalesceMinutes: 0,
    timeSensitive: true,
  },
  'security.seat-change': {
    label: 'Seat change',
    category: 'security',
    urgency: 'immediate',
    email: 'security',
    coalesceMinutes: 0,
    timeSensitive: true,
  },
  'security.role-change': {
    label: 'Role change',
    category: 'security',
    urgency: 'immediate',
    email: 'security',
    coalesceMinutes: 0,
    timeSensitive: true,
  },
  'freeze.warning': {
    label: 'Freeze / grace warning',
    category: 'system',
    urgency: 'immediate',
    email: 'statutory',
    coalesceMinutes: 5,
    timeSensitive: true,
  },
  'system.bug-report': {
    label: 'Platform incident',
    category: 'system',
    urgency: 'immediate',
    email: 'workflow',
    coalesceMinutes: 5,
  },
  'system.compute': {
    label: 'Compute job status',
    category: 'system',
    urgency: 'daily',
    email: 'never',
    coalesceMinutes: 5,
  },
  'system.generic': {
    label: 'Portal update',
    category: 'system',
    urgency: 'daily',
    email: 'digest',
    coalesceMinutes: 5,
  },

  // ── Chat ──────────────────────────────────────────────────────────────────
  // A mention, a DM and a reply to your post are the only chat events that
  // notify. The class is `never` for email on purpose: chat is in-app plus a
  // best-effort push, and no message body or file name may be mailed.
  'chat.activity': {
    label: 'Chat activity',
    category: 'system',
    urgency: 'immediate',
    email: 'never',
    coalesceMinutes: 5,
  },
} as const satisfies Record<string, EventPolicy>

export type NotificationEventKey = keyof typeof EVENT_POLICY

const FALLBACK_POLICY: EventPolicy = EVENT_POLICY['system.generic']

/** Policy for a key, falling back to the routine `system.generic` entry. */
export function resolveEventPolicy(eventKey: string): EventPolicy {
  // A changelog key carries the announcement id: `announcement.changelog:<id>`
  // (this module) or `platform.changelog.<id>` (platform console). Both are the
  // same event, so one policy entry covers them.
  if (
    eventKey.startsWith('announcement.changelog') ||
    eventKey.startsWith('platform.changelog')
  ) {
    return EVENT_POLICY['announcement.changelog']
  }

  return (EVENT_POLICY as Record<string, EventPolicy>)[eventKey] ?? FALLBACK_POLICY
}

/**
 * Existing `email_outbox.template` / call-site template names mapped onto the
 * event registry. This is what lets `sendPortalEmail` enforce the policy
 * without every domain action having to pass a new argument.
 */
export const TEMPLATE_EVENT_KEYS: Readonly<Record<string, NotificationEventKey>> = {
  'leave-submitted': 'leave.submitted',
  'leave-approval': 'leave.approval',
  'leave-resubmitted': 'leave.submitted',
  'leave-decision': 'leave.decision',
  'leave-withdrawn': 'leave.withdrawn',
  'leave-exemption': 'leave.exemption',
  'claim-submitted': 'claim.submitted',
  'claim-approval': 'claim.approval',
  'claim-decision': 'claim.decision',
  'booking-requested': 'booking.requested',
  'booking-decision': 'booking.decision',
  'booking-confirmed': 'booking.confirmed',
  'booking-withdrawn': 'booking.withdrawn',
  'booking-cancelled': 'booking.cancelled',
  'booking-adjacent-released': 'booking.adjacent',
  'booking-invite': 'booking.invite',
  'meeting-invitation': 'meeting.invite',
  'meeting-cancelled': 'meeting.cancelled',
  'committee.invite': 'meeting.committee',
  'announcement-published': 'announcement.published',
  'event-published': 'announcement.event',
  'event-cancelled': 'announcement.event-cancelled',
  'academic-calendar': 'announcement.calendar',
  'announcement-changelog': 'announcement.changelog',
  changelog: 'announcement.changelog',
  'minutes-submitted': 'minutes.submitted',
  'minutes-decision': 'minutes.decision',
  'onboarding-received': 'onboarding.received',
  'onboarding-guide-invite': 'onboarding.guide-invite',
  'onboarding-office-review': 'onboarding.office-review',
  'onboarding-decision': 'onboarding.decision',
  'onboarding-otp': 'account.otp',
  'password-reset': 'account.recovery',
  // Security mail written by the 0048 seat/role triggers and by
  // `sendSecurityAlert`. Without this entry the template falls through to the
  // routine `system.generic` class and the alert eats the daily cap.
  'security-alert': 'security.alert',
  // External guest tickets: a workflow message, not a next-morning digest.
  'event-invite': 'booking.invite',
  'bug-report': 'system.bug-report',
  'compute-submitted': 'system.compute',
  'compute-status': 'system.compute',
  'ta.guide.assign.scholar': 'task.ta-allocation',
  'ta.guide.assign.guide': 'task.ta-allocation',
}

/** Event key for a template name. An unknown template is routine, not email. */
export function eventKeyForTemplate(template: string): NotificationEventKey {
  return TEMPLATE_EVENT_KEYS[template.trim()] ?? 'system.generic'
}

// =============================================================================
//  LIMITS (docs/NOTIFICATIONS_AND_SCALE.md §2.2)
// =============================================================================

export type EmailRole = 'chair' | 'office' | 'prof' | 'super_admin' | 'scholar' | 'other'

/** Daily non-statutory email ceiling per role. */
export const EMAIL_DAILY_CAPS: Readonly<Record<EmailRole, number>> = {
  chair: 15,
  office: 30,
  prof: 10,
  super_admin: 10,
  scholar: 5,
  other: 5,
}

const SCHOLAR_ROLES: readonly string[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'btech',
  'msc',
  'postdoc',
  'project_staff',
  'intern',
]

/**
 * Which cap applies to a person who may hold several roles. Ranked so a person
 * is never counted twice: chair first (the narrowest), then office, then prof.
 */
export function emailRoleFor(roles: readonly string[]): EmailRole {
  if (roles.includes('chair')) return 'chair'
  if (roles.includes('office')) return 'office'
  if (roles.includes('prof')) return 'prof'
  if (roles.includes('super_admin')) return 'super_admin'
  if (roles.some((role) => SCHOLAR_ROLES.includes(role))) return 'scholar'
  return 'other'
}

/** The role keys a person holds before expiry; the caller strips expired ones. */
export function emailRoleForRoleKeys(roles: readonly RoleKey[]): EmailRole {
  return emailRoleFor(roles)
}

export function dailyEmailCap(role: EmailRole): number {
  return EMAIL_DAILY_CAPS[role] ?? EMAIL_DAILY_CAPS.other
}

/** Quiet hours: 20:00–08:00 IST. India has no daylight saving, so +05:30. */
export const IST_OFFSET_MINUTES = 330
export const QUIET_HOURS_START = 20
export const QUIET_HOURS_END = 8

/** Coalescing window for one event key. */
export const COALESCE_MINUTES = 5

function istShift(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MINUTES * 60_000)
}

/** Hour of day in IST, 0–23. */
export function istHour(date: Date): number {
  return istShift(date).getUTCHours()
}

/** True inside the 20:00–08:00 IST window. */
export function isQuietHours(date: Date): boolean {
  const hour = istHour(date)
  return hour >= QUIET_HOURS_START || hour < QUIET_HOURS_END
}

/**
 * The next 08:00 IST. Inside quiet hours this is the morning the mail may go;
 * outside them it is simply the next one (callers only use it when quiet).
 */
export function nextQuietHoursEnd(date: Date): Date {
  const shifted = istShift(date)
  const hour = shifted.getUTCHours()

  const target = new Date(shifted)
  // 20:00–23:59 waits for tomorrow; 00:00–07:59 waits for today 08:00.
  if (hour >= QUIET_HOURS_START) {
    target.setUTCDate(target.getUTCDate() + 1)
  }
  target.setUTCHours(QUIET_HOURS_END, 0, 0, 0)

  return new Date(target.getTime() - IST_OFFSET_MINUTES * 60_000)
}

/** Midnight IST of the day `date` falls in, as an absolute instant. */
export function startOfIstDay(date: Date): Date {
  const shifted = istShift(date)
  shifted.setUTCHours(0, 0, 0, 0)
  return new Date(shifted.getTime() - IST_OFFSET_MINUTES * 60_000)
}

/** The digest job runs every 15 minutes (policy §6). */
export const DIGEST_INTERVAL_MINUTES = 15

/**
 * When a row that folded into the digest may be sent: the next 15-minute slot,
 * or 08:00 IST when that slot is inside quiet hours.
 */
export function nextDigestSlot(date: Date): Date {
  // Compute the slot first, then respect quiet hours: at 19:55 the *current*
  // hour is awake but the 20:10 slot is not, and a digest must never fire
  // inside the window (docs/NOTIFICATIONS_AND_SCALE.md §2.2).
  const candidate = new Date(date.getTime() + DIGEST_INTERVAL_MINUTES * 60_000)
  if (isQuietHours(candidate)) return nextQuietHoursEnd(candidate)
  return candidate
}

/**
 * When a capped message may try again: 08:00 IST on the next IST day, i.e.
 * after the daily allowance has reset. A capped message is delayed, never
 * dropped (§2.2), and never released as a morning burst that breaches the cap
 * it was deferred for.
 */
export function nextCapResetSlot(date: Date): Date {
  const dayStart = startOfIstDay(date)
  return new Date(dayStart.getTime() + 24 * 60 * 60_000 + QUIET_HOURS_END * 60 * 60_000)
}

// =============================================================================
//  DELIVERY PLANNING
// =============================================================================

export interface CategoryPreference {
  in_app: boolean
  push: boolean
  email: boolean
  digest: boolean
}

/**
 * Defaults when a person has no preference row: in-app on, push off (the
 * browser permission is separate and opt-in), email on for the classes that
 * may email, digest on.
 */
export const DEFAULT_PREFERENCE: CategoryPreference = {
  in_app: true,
  push: false,
  email: true,
  digest: true,
}

export interface DeliveryContext {
  now: Date
  role: EmailRole
  preference?: CategoryPreference | null
  /** True when the person has an explicit preference row for this category. */
  hasPreference?: boolean
  /** Non-digest emails already queued/sent to this person today (IST). */
  emailsSentToday: number
  /** Set when this recipient has no portal account (external party). */
  external?: boolean
}

export type EmailDecision = 'send' | 'deferred' | 'digest' | 'skip'

export type DeliveryReason =
  | 'in_app_only'
  | 'digest_only'
  | 'allowed'
  | 'exempt'
  | 'quiet_hours'
  | 'cap_reached'
  | 'unsubscribed'
  | 'external'

export interface DeliveryPlan {
  eventKey: string
  label: string
  category: NotificationCategory
  urgency: NotificationUrgency
  emailClass: EmailPolicyClass
  channels: NotificationChannel[]
  inApp: boolean
  push: boolean
  email: EmailDecision
  /** When email is `deferred`, the instant it may go. */
  scheduledFor: Date | null
  reason: DeliveryReason
  /** True when this event may carry an unsubscribe/preference link. */
  unsubscribable: boolean
}

/** Classes that ignore the email preference, quiet hours and the daily cap. */
const EXEMPT_CLASSES: readonly EmailPolicyClass[] = [
  'statutory',
  'security',
  'transactional',
]

/** Classes whose email may be switched off by the person. */
const UNSUBSCRIBABLE_CLASSES: readonly EmailPolicyClass[] = ['workflow', 'digest']

export function isExemptClass(emailClass: EmailPolicyClass): boolean {
  return EXEMPT_CLASSES.includes(emailClass)
}

export function isUnsubscribable(emailClass: EmailPolicyClass): boolean {
  return UNSUBSCRIBABLE_CLASSES.includes(emailClass)
}

/**
 * The single decision point. Everything the runtime needs to do for one
 * recipient is in the result: whether to write an in-app row, whether to push,
 * and whether the mail goes now, waits for 08:00, folds into a digest or is
 * skipped.
 */
export function planDelivery(eventKey: string, context: DeliveryContext): DeliveryPlan {
  const policy = resolveEventPolicy(eventKey)
  const pref = context.preference ?? DEFAULT_PREFERENCE
  const exempt = isExemptClass(policy.email)
  const unsubscribable = isUnsubscribable(policy.email)
  const quiet = isQuietHours(context.now)

  // In-app is the default for every event; a person can turn it off for
  // routine categories, never for decisions or security.
  const inApp =
    policy.category === 'decision' || policy.category === 'security' ? true : pref.in_app

  // Push is for time-sensitive action only (§2). A routine immediate event
  // waits for the morning rather than vibrating at 23:40; a security/freeze
  // notice still goes through.
  const push =
    policy.urgency === 'immediate' &&
    pref.push &&
    (!quiet || policy.timeSensitive === true)

  const channels: NotificationChannel[] = []
  if (inApp) channels.push('in_app')
  if (push) channels.push('push')

  if (policy.email === 'never') {
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'skip',
      scheduledFor: null,
      reason: 'in_app_only',
      unsubscribable: false,
    }
  }

  if (context.external) {
    // An external party has no notification centre; email is the only channel.
    // A digest-only, opt-in event has no way to opt in externally, so it is
    // skipped rather than sent. An address that explicitly unsubscribed from
    // routine mail stays off even if it no longer maps to a profile.
    channels.push('email')
    if (policy.email === 'digest') channels.push('digest')

    if (
      isUnsubscribable(policy.email) &&
      context.hasPreference === true &&
      pref.email === false
    ) {
      return {
        eventKey,
        label: policy.label,
        category: policy.category,
        urgency: policy.urgency,
        emailClass: policy.email,
        channels: [],
        inApp: false,
        push: false,
        email: 'skip',
        scheduledFor: null,
        reason: 'unsubscribed',
        unsubscribable,
      }
    }

    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp: false,
      push: false,
      email:
        policy.email === 'digest'
          ? policy.emailOptInRequired
            ? 'skip'
            : 'digest'
          : 'send',
      scheduledFor: null,
      reason: policy.emailOptInRequired ? 'unsubscribed' : 'external',
      unsubscribable,
    }
  }

  if (policy.email === 'digest') {
    if (!pref.digest || (policy.emailOptInRequired && !context.hasPreference)) {
      return {
        eventKey,
        label: policy.label,
        category: policy.category,
        urgency: policy.urgency,
        emailClass: policy.email,
        channels,
        inApp,
        push,
        email: 'skip',
        scheduledFor: null,
        reason: 'unsubscribed',
        unsubscribable,
      }
    }
    channels.push('digest')
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'digest',
      scheduledFor: null,
      reason: 'digest_only',
      unsubscribable,
    }
  }

  // Unsubscribable email (formal workflow) honours the opt-out; decision,
  // security and statutory classes do not.
  if (unsubscribable && !pref.email) {
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'skip',
      scheduledFor: null,
      reason: 'unsubscribed',
      unsubscribable,
    }
  }

  // Exempt classes bypass the cap and quiet hours.
  if (exempt) {
    channels.push('email')
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'send',
      scheduledFor: null,
      reason: 'exempt',
      unsubscribable: false,
    }
  }

  const cap = dailyEmailCap(context.role)
  if (context.emailsSentToday >= cap) {
    // A cap breach is delayed, never dropped (§2.2). A person who opted out of
    // the digest still gets the record, but as a single deferred message after
    // the allowance resets; nobody is mailed a morning burst that breaches the
    // cap it was deferred for.
    if (pref.digest) {
      channels.push('digest')
      return {
        eventKey,
        label: policy.label,
        category: policy.category,
        urgency: policy.urgency,
        emailClass: policy.email,
        channels,
        inApp,
        push,
        email: 'digest',
        scheduledFor: null,
        reason: 'cap_reached',
        unsubscribable,
      }
    }

    channels.push('email')
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'deferred',
      scheduledFor: nextCapResetSlot(context.now),
      reason: 'cap_reached',
      unsubscribable,
    }
  }

  if (quiet) {
    const at = nextQuietHoursEnd(context.now)
    channels.push('email')
    return {
      eventKey,
      label: policy.label,
      category: policy.category,
      urgency: policy.urgency,
      emailClass: policy.email,
      channels,
      inApp,
      push,
      email: 'deferred',
      scheduledFor: at,
      reason: 'quiet_hours',
      unsubscribable,
    }
  }

  channels.push('email')
  return {
    eventKey,
    label: policy.label,
    category: policy.category,
    urgency: policy.urgency,
    emailClass: policy.email,
    channels,
    inApp,
    push,
    email: 'send',
    scheduledFor: null,
    reason: 'allowed',
    unsubscribable,
  }
}

// =============================================================================
//  DEDUPE AND COALESCING
// =============================================================================

/**
 * The in-app ledger's unique key (0072).
 *
 * `notifications` is keyed `(org_id, user_id, event_key)`: a dual-org member
 * gets one dedupe namespace per org, so the same event in two orgs is two rows
 * while a retried action stays a no-op inside one org. Both writers
 * (`actions/notifications.ts`, `email/recipient-policy.ts`) name this exact
 * target — a mismatch is a runtime error, not a silent miss — so the string
 * lives here once and the unit test pins it to the migration's constraint.
 *
 * A platform row with a NULL `org_id` is not deduped: PostgreSQL treats NULLs
 * as distinct, which is the intended org-less namespace (0060 §3).
 */
export const NOTIFICATION_ON_CONFLICT = 'org_id,user_id,event_key' as const

/**
 * One message per (event, recipient, decision). It is stored as the outbox
 * `idempotency_key`, so a retried server action cannot send twice.
 */
export function notificationDedupeKey(
  eventKey: string,
  userId: string,
  decisionRef?: string | null,
): string {
  return [eventKey, decisionRef?.trim() || 'event', userId].join(':')
}

/**
 * Stable short fingerprint of the words that identify one transition.
 *
 * A record id alone is not a decision: a leave request can be returned,
 * resubmitted and approved, and each of those sends different mail about the
 * *same* record. The outbox idempotency key and the in-app `event_key` must
 * therefore carry the transition, not just the record, or the first message
 * suppresses every later one (audit 06 C1). A genuine retry re-sends identical
 * words, so the fingerprint is stable and the unique key still makes it a
 * no-op.
 */
export function decisionFingerprint(subject: string, body?: string | null): string {
  const input = `${subject.trim()}\u0000${(body ?? '').trim()}`
  let hash = 0x811c9dc5

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }

  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** One record transition: `<record or 'event'>:<fingerprint>`. */
export function decisionRefFor(
  recordRef: string | null | undefined,
  subject: string,
  body?: string | null,
  instance?: string | null,
): string {
  const base = `${recordRef?.trim() || 'event'}:${decisionFingerprint(subject, body)}`
  const attempt = instance?.trim()
  return attempt ? `${base}:${attempt}` : base
}

/** True when the same event was already messaged inside the 5-minute window. */
export function isWithinCoalesceWindow(
  lastSentAt: Date | string | null | undefined,
  now: Date,
  minutes: number = COALESCE_MINUTES,
): boolean {
  if (!lastSentAt) return false
  const last = typeof lastSentAt === 'string' ? new Date(lastSentAt) : lastSentAt
  if (Number.isNaN(last.getTime())) return false
  const windowMs = Math.max(minutes, 0) * 60_000
  return now.getTime() - last.getTime() < windowMs
}

// =============================================================================
//  SEAT-AWARE RECIPIENTS
// =============================================================================

export interface SeatHolder {
  holderId: string | null
}

/**
 * The live seat holder wins; the legacy global role is consulted only when no
 * live seat exists at all (the transitional bridge in 0045). This is the one
 * rule the resolver and its tests share, so "a transfer really moves authority"
 * cannot drift between SQL and TypeScript.
 */
export function resolveSeatHolder(
  liveSeats: readonly SeatHolder[],
  legacyHolders: readonly string[],
): string[] {
  // A live seat row exists even when its holder is NULL (the appointee was
  // deleted). That still means "the seat is authoritative", so the legacy role
  // must not silently take over.
  if (liveSeats.length > 0) {
    const seatHolders = liveSeats
      .map((seat) => seat.holderId)
      .filter((id): id is string => Boolean(id))
    return [...new Set(seatHolders)]
  }

  return [...new Set(legacyHolders.filter((id) => id.length > 0))]
}

// =============================================================================
//  CC / BCC PLAN (docs/NOTIFICATIONS_AND_SCALE.md §3)
// =============================================================================

export type RecipientRoleKey =
  | 'applicant'
  | 'requester'
  | 'affected'
  | 'guide'
  | 'office_seat'
  | 'chair_seat'
  | 'invitees'
  | 'group'
  | 'committee'
  | 'incharge'
  | 'super_admin'
  | 'external'

export interface RecipientPlan {
  to: RecipientRoleKey[]
  cc: RecipientRoleKey[]
  bcc: RecipientRoleKey[]
}

const RECIPIENT_PLANS: Readonly<Record<string, RecipientPlan>> = {
  // The office is not copied on the scholar's initial submission: it is told
  // only after the guide approves and the request advances to the chair/office
  // stage (leave.approval). Faculty stage-1 requests still reach the office
  // because the explicit recipient list addresses the office seat directly.
  'leave.submitted': { to: ['guide'], cc: [], bcc: [] },
  'leave.approval': { to: ['office_seat'], cc: ['chair_seat'], bcc: [] },
  'leave.decision': { to: ['applicant'], cc: ['guide', 'office_seat'], bcc: [] },
  'claim.submitted': { to: ['guide'], cc: ['office_seat'], bcc: [] },
  'claim.approval': { to: ['chair_seat'], cc: ['office_seat'], bcc: [] },
  'claim.decision': { to: ['applicant'], cc: ['guide', 'chair_seat'], bcc: [] },
  'booking.requested': { to: ['office_seat'], cc: ['guide'], bcc: [] },
  'booking.decision': { to: ['requester'], cc: ['office_seat'], bcc: [] },
  'meeting.invite': { to: ['invitees'], cc: ['chair_seat'], bcc: [] },
  'meeting.committee': { to: ['committee'], cc: ['office_seat'], bcc: [] },
  'announcement.published': { to: ['group'], cc: [], bcc: ['group'] },
  'onboarding.decision': { to: ['applicant'], cc: ['office_seat'], bcc: [] },
  'security.seat-change': {
    to: ['affected'],
    cc: ['chair_seat', 'office_seat'],
    bcc: [],
  },
  'security.role-change': {
    to: ['affected'],
    cc: ['chair_seat', 'office_seat'],
    bcc: [],
  },
  'security.alert': {
    to: ['affected'],
    cc: ['chair_seat', 'office_seat'],
    bcc: [],
  },
  'freeze.warning': { to: ['affected'], cc: ['chair_seat'], bcc: [] },
  'minutes.decision': {
    to: ['applicant', 'guide', 'committee'],
    cc: ['office_seat'],
    bcc: ['external'],
  },
  'task.ta-allocation': {
    to: ['applicant', 'guide', 'incharge'],
    cc: ['office_seat'],
    bcc: [],
  },
  'system.bug-report': { to: ['super_admin'], cc: ['office_seat'], bcc: [] },
}

const EMPTY_PLAN: RecipientPlan = { to: [], cc: [], bcc: [] }

/** The To/CC/BCC plan for an event, as role slots rather than addresses. */
export function recipientPlanFor(eventKey: string): RecipientPlan {
  return RECIPIENT_PLANS[eventKey] ?? EMPTY_PLAN
}

/**
 * The CC slots the runtime can resolve without the record context: the office
 * and chair seats. A guide, an applicant, an invitee or an audience is only
 * known to the call site, so those slots stay in the plan and are left to the
 * caller rather than guessed here (audit 06 H1/G4).
 */
const RESOLVABLE_CC_ROLES: ReadonlySet<RecipientRoleKey> = new Set([
  'office_seat',
  'chair_seat',
])

/**
 * Events whose CC is conditional on record context the runtime does not have:
 * the chair is copied to an *org* meeting only, and the office to a
 * *school-impacting* incident only. Guessing would copy the chair into every
 * student meeting and the office into every bug report, so the call site keeps
 * those decisions.
 */
const CONTEXT_ONLY_CC: ReadonlySet<string> = new Set([
  'meeting.invite',
  'system.bug-report',
])

export function resolvableCcRoles(eventKey: string): RecipientRoleKey[] {
  if (CONTEXT_ONLY_CC.has(eventKey)) return []
  return recipientPlanFor(eventKey).cc.filter((role) => RESOLVABLE_CC_ROLES.has(role))
}

/**
 * Bulk mail (>5 recipients) must hide the audience. This decides the header a
 * composer uses: `bcc` above the limit, `to` at or below it.
 */
export const BULK_BCC_THRESHOLD = 5

export function privacyForRecipientCount(count: number): 'to' | 'bcc' {
  return count > BULK_BCC_THRESHOLD ? 'bcc' : 'to'
}

// =============================================================================
//  HELPERS
// =============================================================================

/** Link a non-statutory message carries (policy §2.2). */
export const UNSUBSCRIBE_PATH = '/settings#notifications'

// =============================================================================
//  CHANGELOG FAN-OUT (platform console)
// =============================================================================

/** One notification row for one recipient of a changelog. */
export interface ChangelogNotificationRow {
  user_id: string
  org_id: string | null
  event_key: string
  category: NotificationCategory
  urgency: NotificationUrgency
  title: string
  body: string | null
  deep_link: string
  record_type: string
  record_id: string
}

/** Stable key: one row per person per changelog, so a retry is a no-op. */
export function changelogEventKey(announcementId: string): string {
  return `announcement.changelog:${announcementId}`
}

/** True for either key shape the two publish paths use. */
export function isChangelogEventKey(eventKey: string): boolean {
  return (
    eventKey.startsWith('announcement.changelog') ||
    eventKey.startsWith('platform.changelog')
  )
}

/**
 * True when a caller-supplied key is one the policy owns. A fan-out action
 * must not accept an arbitrary string: an unknown key silently becomes the
 * routine class and can masquerade as a changelog.
 */
export function isNotificationEventKey(eventKey: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(EVENT_POLICY, eventKey) ||
    isChangelogEventKey(eventKey)
  )
}

/**
 * The in-app rows for a published changelog. It is deliberately in-app only:
 * the policy class is `digest` with `emailOptInRequired`, so mail happens only
 * for a person who explicitly asked for the announcement digest.
 */
export function buildChangelogNotificationRows(input: {
  announcementId: string
  orgId: string | null
  title: string
  body?: string | null
  deepLink?: string
  userIds: readonly string[]
}): ChangelogNotificationRow[] {
  const eventKey = changelogEventKey(input.announcementId)
  const deepLink = input.deepLink ?? `/announcements/${input.announcementId}`
  const title = input.title.trim().slice(0, 160)
  const body = input.body?.trim().slice(0, 500) || null

  return [...new Set(input.userIds.filter((id) => id.length > 0))].map((userId) => ({
    user_id: userId,
    org_id: input.orgId,
    event_key: eventKey,
    category: 'announcement',
    urgency: 'daily',
    title,
    body,
    deep_link: deepLink,
    record_type: 'announcements',
    record_id: input.announcementId,
  }))
}

// =============================================================================
//  UNREAD BADGE
// =============================================================================

/** Badge text for a real unread count: empty at zero, `99+` above 99. */
export function unreadBadgeText(count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  if (safe <= 0) return ''
  return safe > 99 ? '99+' : String(safe)
}

/** Accessible label for the bell, driven by the same real count. */
export function unreadBellLabel(count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  return safe > 0 ? `Notifications, ${safe} unread` : 'Notifications'
}

/** Categories the preferences screen shows, with the copy it needs. */
export const PREFERENCE_CATEGORY_COPY: readonly {
  key: NotificationCategory
  label: string
  hint: string
}[] = [
  {
    key: 'approval',
    label: 'Approvals waiting',
    hint: 'Leave, claims and bookings that need your decision.',
  },
  {
    key: 'decision',
    label: 'Decisions',
    hint: 'Formal records: approved, rejected or returned. These always email.',
  },
  {
    key: 'booking',
    label: 'Bookings',
    hint: 'Hall and room requests, confirmations and releases.',
  },
  {
    key: 'meeting',
    label: 'Meetings',
    hint: 'Invitations, agenda changes and cancellations.',
  },
  {
    key: 'task',
    label: 'Tasks and reminders',
    hint: 'Assignments, TA duties and deadline reminders.',
  },
  {
    key: 'announcement',
    label: 'Announcements',
    hint: 'Notices and events published by the office.',
  },
  {
    key: 'security',
    label: 'Security',
    hint: 'Seat and role changes, sign-in alerts. Always delivered.',
  },
  {
    key: 'system',
    label: 'System',
    hint: 'Compute jobs, freeze notices and platform messages.',
  },
]
