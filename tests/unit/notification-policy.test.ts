import { describe, expect, it } from 'vitest'

import {
  BULK_BCC_THRESHOLD,
  buildChangelogNotificationRows,
  changelogEventKey,
  DEFAULT_PREFERENCE,
  decisionFingerprint,
  decisionRefFor,
  EMAIL_DAILY_CAPS,
  EVENT_POLICY,
  emailRoleFor,
  eventKeyForTemplate,
  isChangelogEventKey,
  isExemptClass,
  isNotificationEventKey,
  isQuietHours,
  isUnsubscribable,
  isWithinCoalesceWindow,
  nextCapResetSlot,
  nextDigestSlot,
  nextQuietHoursEnd,
  notificationDedupeKey,
  planDelivery,
  privacyForRecipientCount,
  recipientPlanFor,
  resolveEventPolicy,
  resolveSeatHolder,
  resolvableCcRoles,
  startOfIstDay,
  TEMPLATE_EVENT_KEYS,
  unreadBadgeText,
  unreadBellLabel,
  type DeliveryContext,
} from '@/lib/notification-policy'

/** 2026-12-13 10:00 IST (outside quiet hours). */
const DAYTIME = new Date('2026-12-13T04:30:00Z')
/** 2026-12-13 21:30 IST (inside quiet hours). */
const NIGHT = new Date('2026-12-13T16:00:00Z')
/** 2026-12-13 07:15 IST (inside quiet hours, before 08:00). */
const EARLY = new Date('2026-12-13T01:45:00Z')

function context(overrides: Partial<DeliveryContext> = {}): DeliveryContext {
  return {
    now: DAYTIME,
    role: 'scholar',
    preference: null,
    emailsSentToday: 0,
    ...overrides,
  }
}

describe('event policy matrix', () => {
  it('maps templates onto the event registry', () => {
    expect(eventKeyForTemplate('leave-decision')).toBe('leave.decision')
    expect(eventKeyForTemplate('announcement-published')).toBe('announcement.published')
    expect(eventKeyForTemplate('onboarding-otp')).toBe('account.otp')
    expect(eventKeyForTemplate('not-a-real-template')).toBe('system.generic')
  })

  it('maps every direct queue template so the queue gate can classify it', () => {
    // Direct `queueAndSendEmail` call sites: onboarding, committees, calendar,
    // bug reports, booking invitations, account mail.
    expect(eventKeyForTemplate('onboarding-decision')).toBe('onboarding.decision')
    expect(eventKeyForTemplate('onboarding-guide-invite')).toBe('onboarding.guide-invite')
    expect(eventKeyForTemplate('committee.invite')).toBe('meeting.committee')
    expect(eventKeyForTemplate('ta.guide.assign.guide')).toBe('task.ta-allocation')
    expect(eventKeyForTemplate('academic-calendar')).toBe('announcement.calendar')
    expect(eventKeyForTemplate('bug-report')).toBe('system.bug-report')
    expect(eventKeyForTemplate('booking-invite')).toBe('booking.invite')
    expect(eventKeyForTemplate('password-reset')).toBe('account.recovery')
  })

  it('maps every template onto a registry policy', () => {
    // An unmapped template silently becomes `system.generic`, which turns a
    // decision into a digest. This guards the table itself.
    for (const [template, key] of Object.entries(TEMPLATE_EVENT_KEYS)) {
      expect(EVENT_POLICY[key], `template ${template} -> ${key}`).toBeDefined()
      expect(eventKeyForTemplate(template)).toBe(key)
    }
  })

  it('classifies security-trigger mail as security, not routine', () => {
    // 0048 writes `template: 'security-alert'` into the digest queue. Without
    // the mapping it resolves to system.generic and eats the daily cap.
    expect(eventKeyForTemplate('security-alert')).toBe('security.alert')
    expect(resolveEventPolicy('security.alert').email).toBe('security')
    expect(planDelivery('security.alert', context({ emailsSentToday: 99 })).reason).toBe(
      'exempt',
    )
  })

  it('sends an external event invitation immediately', () => {
    expect(eventKeyForTemplate('event-invite')).toBe('booking.invite')
    expect(planDelivery('booking.invite', context({ external: true })).email).toBe('send')
  })

  it('keeps a booking invitation on email', () => {
    expect(planDelivery('booking.invite', context()).email).toBe('send')
  })

  it('never caps or quiet-hours an account code', () => {
    const plan = planDelivery(
      'account.otp',
      context({ now: NIGHT, emailsSentToday: 99, role: 'scholar' }),
    )
    expect(plan.email).toBe('send')
    expect(plan.reason).toBe('exempt')
  })

  it('emails formal decisions', () => {
    const plan = planDelivery('leave.decision', context())
    expect(plan.category).toBe('decision')
    expect(plan.email).toBe('send')
    expect(plan.channels).toContain('email')
    expect(plan.unsubscribable).toBe(false)
  })

  it('emails workflow requests (formal record, inbox evidence)', () => {
    expect(planDelivery('leave.submitted', context()).email).toBe('send')
    expect(planDelivery('claim.submitted', context()).email).toBe('send')
    expect(planDelivery('booking.requested', context()).email).toBe('send')
  })

  it('keeps routine notices in-app and digests announcements on opt-in', () => {
    const booking = planDelivery('booking.confirmed', context())
    expect(booking.email).toBe('skip')
    expect(booking.reason).toBe('in_app_only')
    expect(booking.channels).toEqual(['in_app'])

    const noOptIn = planDelivery('announcement.published', context())
    expect(noOptIn.email).toBe('skip')

    const announcement = planDelivery(
      'announcement.published',
      context({ hasPreference: true }),
    )
    expect(announcement.email).toBe('digest')
    expect(announcement.channels).toContain('digest')
    expect(announcement.unsubscribable).toBe(true)
  })

  it('never emails chat-like or routine status events', () => {
    expect(planDelivery('system.compute', context()).email).toBe('skip')
  })

  it('delivers the onboarding acknowledgement and the office review notice', () => {
    // Audit 06 M5: both call sites are exercised, so `never` turned them into
    // dead code. The acknowledgement is account-recovery-shaped (the applicant
    // may have no account yet) and the review notice is a formal queue item.
    const acknowledgement = planDelivery(
      'onboarding.received',
      context({ now: NIGHT, emailsSentToday: 99 }),
    )
    expect(acknowledgement.email).toBe('send')
    expect(acknowledgement.reason).toBe('exempt')
    expect(acknowledgement.emailClass).toBe('transactional')

    const officeReview = planDelivery('onboarding.office-review', context())
    expect(officeReview.email).toBe('send')
    expect(officeReview.emailClass).toBe('workflow')
  })

  it('treats security and statutory mail as exempt', () => {
    expect(planDelivery('security.alert', context({ now: NIGHT })).email).toBe('send')
    expect(planDelivery('freeze.warning', context({ now: NIGHT })).email).toBe('send')
    expect(planDelivery('account.recovery', context({ now: NIGHT })).email).toBe('send')
  })

  it('pushes only immediate events the person enabled', () => {
    const disabled = planDelivery('leave.submitted', context())
    expect(disabled.push).toBe(false)

    const enabled = planDelivery('leave.submitted', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, push: true },
    })
    expect(enabled.push).toBe(true)
    expect(enabled.channels).toContain('push')

    const weekly = planDelivery('reminder.deadline', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, push: true },
    })
    expect(weekly.push).toBe(false)
  })

  it('does not push routine mail during quiet hours', () => {
    const night = planDelivery('leave.submitted', {
      ...context({ now: NIGHT }),
      preference: { ...DEFAULT_PREFERENCE, push: true },
    })
    expect(night.push).toBe(false)

    // A security alert is time-sensitive and still pushes.
    const security = planDelivery('security.alert', {
      ...context({ now: NIGHT }),
      preference: { ...DEFAULT_PREFERENCE, push: true },
    })
    expect(security.push).toBe(true)
  })

  it('falls back to the routine policy for an unknown key', () => {
    expect(resolveEventPolicy('does.not.exist').email).toBe('digest')
  })
})

describe('per-role daily caps', () => {
  it('matches the documented ceilings', () => {
    expect(EMAIL_DAILY_CAPS.prof).toBe(10)
    expect(EMAIL_DAILY_CAPS.chair).toBe(15)
    expect(EMAIL_DAILY_CAPS.office).toBe(30)
    expect(EMAIL_DAILY_CAPS.scholar).toBe(5)
  })

  it('routes a scholar over the cap into the digest, never a silent drop', () => {
    const plan = planDelivery('leave.decision', context({ emailsSentToday: 5 }))
    expect(plan.email).toBe('digest')
    expect(plan.reason).toBe('cap_reached')
    expect(plan.channels).toContain('digest')
  })

  it('still delivers a capped message after the allowance resets when digest is off', () => {
    const plan = planDelivery('leave.decision', {
      ...context({ emailsSentToday: 5 }),
      preference: { ...DEFAULT_PREFERENCE, digest: false },
    })
    expect(plan.email).toBe('deferred')
    expect(plan.reason).toBe('cap_reached')
    expect(plan.scheduledFor?.toISOString()).toBe('2026-12-14T02:30:00.000Z')
  })

  it('lets the office send more than a scholar before capping', () => {
    expect(
      planDelivery('claim.decision', context({ role: 'office', emailsSentToday: 5 }))
        .email,
    ).toBe('send')
    expect(
      planDelivery('claim.decision', context({ role: 'office', emailsSentToday: 30 }))
        .email,
    ).toBe('digest')
  })

  it('does not cap exempt security mail', () => {
    const plan = planDelivery(
      'security.alert',
      context({ role: 'scholar', emailsSentToday: 99 }),
    )
    expect(plan.email).toBe('send')
    expect(plan.reason).toBe('exempt')
  })

  it('classifies exempt mail so it does not eat the routine allowance', () => {
    expect(isExemptClass('security')).toBe(true)
    expect(isExemptClass('statutory')).toBe(true)
    expect(isExemptClass('transactional')).toBe(true)
    expect(isExemptClass('workflow')).toBe(false)
    expect(isExemptClass('decision')).toBe(false)
    expect(isExemptClass('digest')).toBe(false)
  })
})

describe('quiet hours (20:00–08:00 IST)', () => {
  it('recognises the window', () => {
    expect(isQuietHours(NIGHT)).toBe(true)
    expect(isQuietHours(EARLY)).toBe(true)
    expect(isQuietHours(DAYTIME)).toBe(false)
  })

  it('defers a decision to the next 08:00 IST', () => {
    const plan = planDelivery('leave.decision', context({ now: NIGHT }))
    expect(plan.email).toBe('deferred')
    expect(plan.reason).toBe('quiet_hours')
    expect(plan.scheduledFor?.toISOString()).toBe('2026-12-14T02:30:00.000Z')
  })

  it('queues a 07:15 message for 08:00 the same morning', () => {
    const plan = planDelivery('claim.decision', context({ now: EARLY }))
    expect(plan.email).toBe('deferred')
    expect(plan.scheduledFor?.toISOString()).toBe('2026-12-13T02:30:00.000Z')
  })

  it('computes the quiet-hours end for both halves of the night', () => {
    expect(nextQuietHoursEnd(NIGHT).toISOString()).toBe('2026-12-14T02:30:00.000Z')
    expect(nextQuietHoursEnd(EARLY).toISOString()).toBe('2026-12-13T02:30:00.000Z')
  })

  it('sends a 10:00 message immediately', () => {
    expect(planDelivery('leave.decision', context({ now: DAYTIME })).email).toBe('send')
  })

  it('schedules the next digest slot fifteen minutes out, or 08:00 in quiet hours', () => {
    expect(nextDigestSlot(DAYTIME).toISOString()).toBe('2026-12-13T04:45:00.000Z')
    expect(nextDigestSlot(NIGHT).toISOString()).toBe('2026-12-14T02:30:00.000Z')
  })

  it('never returns a slot inside quiet hours', () => {
    // 19:55 IST: the current hour is awake, but 20:10 is not.
    const evening = new Date('2026-12-13T14:25:00Z')
    expect(isQuietHours(evening)).toBe(false)
    expect(nextDigestSlot(evening).toISOString()).toBe('2026-12-14T02:30:00.000Z')
    expect(isQuietHours(nextDigestSlot(evening))).toBe(false)
  })

  it('moves a capped message to the next IST morning', () => {
    expect(nextCapResetSlot(DAYTIME).toISOString()).toBe('2026-12-14T02:30:00.000Z')
    expect(nextCapResetSlot(NIGHT).toISOString()).toBe('2026-12-14T02:30:00.000Z')
  })

  it('anchors the IST day correctly', () => {
    // 2026-12-13 00:30 IST is 2026-12-12T19:00Z.
    expect(startOfIstDay(new Date('2026-12-12T19:00:00Z')).toISOString()).toBe(
      '2026-12-12T18:30:00.000Z',
    )
  })
})

describe('dedupe and coalescing', () => {
  it('builds a stable per-event, per-recipient, per-decision key', () => {
    const key = notificationDedupeKey('leave.decision', 'user-1', 'leave-42')
    expect(key).toBe('leave.decision:leave-42:user-1')
    expect(notificationDedupeKey('leave.decision', 'user-1', 'leave-42')).toBe(key)
    expect(notificationDedupeKey('leave.decision', 'user-2', 'leave-42')).not.toBe(key)
  })

  it('treats an empty decision ref as the event scope', () => {
    expect(notificationDedupeKey('claim.decision', 'user-1', null)).toBe(
      'claim.decision:event:user-1',
    )
  })

  it('keys one record transition, not the record for ever', () => {
    // Returned -> resubmitted -> approved are three different messages about
    // the same record (audit 06 C1).
    const returned = decisionRefFor('leave-42', 'Leave request returned', 'Add a reason')
    const approved = decisionRefFor('leave-42', 'Leave request approved', 'Approved')
    expect(returned).not.toBe(approved)
    expect(decisionRefFor('leave-42', 'Leave request approved', 'Approved')).toBe(
      approved,
    )

    const retry = notificationDedupeKey('leave.decision', 'recipients', approved)
    expect(notificationDedupeKey('leave.decision', 'recipients', approved)).toBe(retry)
    expect(notificationDedupeKey('leave.decision', 'recipients', returned)).not.toBe(
      retry,
    )
  })

  it('separates two attempts at the same record', () => {
    const first = decisionRefFor('claim-9', 'Claim approved', 'Approved', '1')
    const second = decisionRefFor('claim-9', 'Claim approved', 'Approved', '2')
    expect(first).not.toBe(second)
    expect(decisionRefFor('claim-9', 'Claim approved', 'Approved', '1')).toBe(first)
  })

  it('fingerprints the same words identically and different words apart', () => {
    expect(decisionFingerprint('Leave approved', 'note')).toBe(
      decisionFingerprint('Leave approved', 'note'),
    )
    expect(decisionFingerprint('Leave approved', 'note')).not.toBe(
      decisionFingerprint('Leave returned', 'note'),
    )
  })

  it('accepts only server-owned event keys for a fan-out', () => {
    expect(isNotificationEventKey('leave.decision')).toBe(true)
    expect(
      isNotificationEventKey('platform.changelog.11111111-1111-1111-1111-111111111111'),
    ).toBe(true)
    expect(isNotificationEventKey('not-a-real-event')).toBe(false)
  })

  it('collapses the same event inside five minutes', () => {
    expect(isWithinCoalesceWindow(new Date('2026-12-13T04:27:00Z'), DAYTIME)).toBe(true)
    expect(isWithinCoalesceWindow(new Date('2026-12-13T04:20:00Z'), DAYTIME)).toBe(false)
    expect(isWithinCoalesceWindow(null, DAYTIME)).toBe(false)
  })
})

describe('unsubscribe rules', () => {
  it('only offers one-click unsubscribe for routine mail', () => {
    expect(isUnsubscribable('workflow')).toBe(true)
    expect(isUnsubscribable('digest')).toBe(true)
    expect(isUnsubscribable('decision')).toBe(false)
    expect(isUnsubscribable('security')).toBe(false)
    expect(isUnsubscribable('statutory')).toBe(false)
    expect(isUnsubscribable('transactional')).toBe(false)
  })

  it('keeps an external address that unsubscribed off routine mail', () => {
    const unsubscribed = {
      ...context({ external: true }),
      hasPreference: true,
      preference: { ...DEFAULT_PREFERENCE, email: false },
    }

    expect(planDelivery('booking.invite', unsubscribed).email).toBe('skip')
    expect(planDelivery('booking.invite', unsubscribed).reason).toBe('unsubscribed')

    // A formal decision still reaches the address: the opt-out is routine only.
    expect(planDelivery('leave.decision', unsubscribed).email).toBe('send')
  })

  it('honours an opt-out for a formal workflow email', () => {
    const plan = planDelivery('leave.submitted', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, email: false },
    })
    expect(plan.email).toBe('skip')
    expect(plan.reason).toBe('unsubscribed')
  })

  it('still delivers a decision when routine email is off', () => {
    const plan = planDelivery('leave.decision', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, email: false },
    })
    expect(plan.email).toBe('send')
  })

  it('still delivers security mail when routine email is off', () => {
    const plan = planDelivery('security.seat-change', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, email: false },
    })
    expect(plan.email).toBe('send')
  })

  it('drops a digest when the person switched the digest off', () => {
    const plan = planDelivery('announcement.published', {
      ...context({ hasPreference: true }),
      preference: { ...DEFAULT_PREFERENCE, digest: false },
    })
    expect(plan.email).toBe('skip')
  })

  it('never turns the in-app row off for a decision', () => {
    const plan = planDelivery('leave.decision', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, in_app: false },
    })
    expect(plan.inApp).toBe(true)
    expect(plan.channels).toContain('in_app')
  })

  it('lets a routine category switch its in-app row off', () => {
    const plan = planDelivery('announcement.published', {
      ...context(),
      preference: { ...DEFAULT_PREFERENCE, in_app: false },
    })
    expect(plan.inApp).toBe(false)
    expect(plan.channels).not.toContain('in_app')
  })
})

describe('recipient plan (To / CC / BCC)', () => {
  it('sends a scholar decision to the applicant, CC guide and office', () => {
    expect(recipientPlanFor('leave.decision')).toEqual({
      to: ['applicant'],
      cc: ['guide', 'office_seat'],
      bcc: [],
    })
  })

  it('routes the guide recommendation to the office, CC chair', () => {
    expect(recipientPlanFor('leave.approval')).toEqual({
      to: ['office_seat'],
      cc: ['chair_seat'],
      bcc: [],
    })
  })

  it('sends a booking request to the office seat, CC the guide', () => {
    expect(recipientPlanFor('booking.requested')).toEqual({
      to: ['office_seat'],
      cc: ['guide'],
      bcc: [],
    })
  })

  it('BCCs an announcement group', () => {
    expect(recipientPlanFor('announcement.published').bcc).toEqual(['group'])
  })

  it('BCCs external DC members only', () => {
    expect(recipientPlanFor('minutes.decision').bcc).toEqual(['external'])
  })

  it('has no plan for an unwired event', () => {
    expect(recipientPlanFor('system.generic')).toEqual({ to: [], cc: [], bcc: [] })
  })

  it('BCCs bulk mail over five recipients', () => {
    expect(privacyForRecipientCount(0)).toBe('to')
    expect(privacyForRecipientCount(BULK_BCC_THRESHOLD)).toBe('to')
    expect(privacyForRecipientCount(BULK_BCC_THRESHOLD + 1)).toBe('bcc')
  })

  it('resolves only the CC slots the runtime can derive without record context', () => {
    // The office/chair seats are stable authorities; a guide, applicant or
    // invitee is known only to the call site and is never guessed (audit 06 G4).
    expect(resolvableCcRoles('leave.submitted')).toEqual(['office_seat'])
    expect(resolvableCcRoles('leave.approval')).toEqual(['chair_seat'])
    expect(resolvableCcRoles('leave.decision')).toEqual(['office_seat'])
    expect(resolvableCcRoles('claim.decision')).toEqual(['chair_seat'])
    expect(resolvableCcRoles('announcement.published')).toEqual([])
    expect(resolvableCcRoles('system.generic')).toEqual([])
    // Conditional on record context the runtime cannot see: never guessed.
    expect(resolvableCcRoles('meeting.invite')).toEqual([])
    expect(resolvableCcRoles('system.bug-report')).toEqual([])
  })
})

describe('seat-aware role resolution', () => {
  it('uses the live seat holder and ignores the legacy role', () => {
    expect(
      resolveSeatHolder([{ holderId: 'seat-holder' }], ['legacy-office', 'legacy-chair']),
    ).toEqual(['seat-holder'])
  })

  it('falls back to the legacy role only when no live seat exists', () => {
    expect(resolveSeatHolder([], ['legacy-office'])).toEqual(['legacy-office'])
  })

  it('does not fall back when a live seat row exists with no holder', () => {
    expect(resolveSeatHolder([{ holderId: null }], ['legacy-office'])).toEqual([])
  })

  it('deduplicates holders', () => {
    expect(resolveSeatHolder([{ holderId: 'a' }, { holderId: 'a' }], [])).toEqual(['a'])
  })
})

describe('role caps', () => {
  it('picks the narrowest cap when several roles apply', () => {
    expect(emailRoleFor(['chair', 'office'])).toBe('chair')
    expect(emailRoleFor(['office', 'prof'])).toBe('office')
    expect(emailRoleFor(['prof', 'phd'])).toBe('prof')
    expect(emailRoleFor(['phd'])).toBe('scholar')
    expect(emailRoleFor(['btech'])).toBe('scholar')
    expect(emailRoleFor([])).toBe('other')
  })
})

describe('unread count badge', () => {
  it('prints nothing at zero', () => {
    expect(unreadBadgeText(0)).toBe('')
    expect(unreadBadgeText(-3)).toBe('')
    expect(unreadBadgeText(Number.NaN)).toBe('')
  })

  it('prints the real count and caps the label at 99+', () => {
    expect(unreadBadgeText(1)).toBe('1')
    expect(unreadBadgeText(7)).toBe('7')
    expect(unreadBadgeText(99)).toBe('99')
    expect(unreadBadgeText(100)).toBe('99+')
  })

  it('labels the bell from the same count', () => {
    expect(unreadBellLabel(0)).toBe('Notifications')
    expect(unreadBellLabel(3)).toBe('Notifications, 3 unread')
  })
})

describe('changelog fan-out', () => {
  const base = {
    announcementId: '11111111-1111-1111-1111-111111111111',
    orgId: '22222222-2222-2222-2222-222222222222',
    title: 'Platform update',
    body: 'New notification centre.',
  }

  it('keys every recipient idempotently', () => {
    const key = changelogEventKey(base.announcementId)
    expect(key).toBe(`announcement.changelog:${base.announcementId}`)
    expect(changelogEventKey(base.announcementId)).toBe(key)
  })

  it('builds one in-app row per active user, deduplicated', () => {
    const rows = buildChangelogNotificationRows({
      ...base,
      userIds: ['user-a', 'user-b', 'user-a'],
    })

    expect(rows).toHaveLength(2)
    expect(
      rows.every((row) => row.event_key === changelogEventKey(base.announcementId)),
    ).toBe(true)
    expect(rows[0]).toMatchObject({
      category: 'announcement',
      urgency: 'daily',
      title: 'Platform update',
      body: 'New notification centre.',
      deep_link: `/announcements/${base.announcementId}`,
      record_type: 'announcements',
      record_id: base.announcementId,
    })
  })

  it('is in-app only without an explicit digest opt-in', () => {
    expect(planDelivery('announcement.changelog', context()).email).toBe('skip')
    expect(
      planDelivery('announcement.changelog', context({ hasPreference: true })).email,
    ).toBe('digest')
  })

  it('still honours a person who explicitly turned the digest off', () => {
    const plan = planDelivery(
      'announcement.changelog',
      context({
        hasPreference: true,
        preference: { ...DEFAULT_PREFERENCE, digest: false },
      }),
    )
    expect(plan.email).toBe('skip')
  })

  it('never emails a changelog to an external party', () => {
    const plan = planDelivery('announcement.changelog', context({ external: true }))
    expect(plan.email).toBe('skip')
  })

  it('maps the changelog template and kind', () => {
    expect(eventKeyForTemplate('announcement-changelog')).toBe('announcement.changelog')
    expect(eventKeyForTemplate('changelog')).toBe('announcement.changelog')
    expect(resolveEventPolicy('announcement.changelog').emailOptInRequired).toBe(true)
  })

  it('treats the platform console key as the same event', () => {
    expect(resolveEventPolicy('platform.changelog.abc').emailOptInRequired).toBe(true)
    expect(
      planDelivery('platform.changelog.abc', context({ hasPreference: true })).email,
    ).toBe('digest')
    expect(isChangelogEventKey('platform.changelog.abc')).toBe(true)
    expect(isChangelogEventKey('announcement.changelog:abc')).toBe(true)
    expect(isChangelogEventKey('announcement.published')).toBe(false)
  })
})
