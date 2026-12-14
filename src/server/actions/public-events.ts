'use server'

import { revalidatePath } from 'next/cache'
import QRCode from 'qrcode'
import { z } from 'zod'

import { googleCalendarUrl } from '@/lib/calendar-links'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { queueAndSendEmail } from '@/server/email/queue'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'
import { withOrgId } from '@/server/services/org-scope'
import type { TablesInsert } from '@/types/database'

import { actionEmailOrg } from './email-org'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const publicOptInSchema = z.object({
  eventId: z.string().regex(UUID),
  guestName: z.string().trim().min(2, 'Enter your full name.').max(160),
  guestEmail: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email('Enter a valid email address.')),
})

const externalInviteSchema = z.object({
  eventId: z.string().regex(UUID),
  guestName: z.string().trim().min(2).max(160),
  guestEmail: z.string().trim().toLowerCase().pipe(z.email()),
  inviteRole: z.enum(['viewer', 'public', 'speaker', 'dc']).default('viewer'),
})

/** Escape LIKE metacharacters so an email cannot widen its own lookup. */
function likePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/** Only http(s) links are rendered as hrefs; anything else is dropped. */
function safeHttpUrl(value: string | null): string | null {
  return value && /^https?:\/\//i.test(value) ? value : null
}

/** A subject never carries a newline into the mail headers. */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

async function sendEventInviteEmail(args: {
  event: {
    id: string
    slug: string
    title: string
    summary: string | null
    starts_at: string
    ends_at: string | null
    location: string | null
    join_url: string | null
    /** The event's org: the outbox row follows the record (0060 §1). */
    org_id: string | null
  }
  guestName: string
  guestEmail: string
  inviteRole: 'viewer' | 'public' | 'speaker' | 'dc'
  qrToken: string | null
}) {
  const mail = await actionEmailOrg({ orgId: args.event.org_id })
  const gcal = googleCalendarUrl({
    title: args.event.title,
    startsAt: args.event.starts_at,
    endsAt: args.event.ends_at,
    location: args.event.location ?? args.event.join_url,
    details:
      args.event.summary ??
      `${mail.signOff} Event: ${env.appUrl}/events/${args.event.slug}`,
  })

  // QR is only for viewers or public attendees (not speakers or DC members).
  const qrToken =
    args.inviteRole === 'viewer' || args.inviteRole === 'public' ? args.qrToken : null
  const checkinUrl = qrToken
    ? `${env.appUrl}/api/checkin?type=event&token=${encodeURIComponent(qrToken)}`
    : null
  const qrDataUrl = checkinUrl
    ? await QRCode.toDataURL(checkinUrl, { width: 220, margin: 1 })
    : null

  const publicUrl = `${env.appUrl}/events/${args.event.slug}`
  const when = new Date(args.event.starts_at).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const joinUrl = safeHttpUrl(args.event.join_url)

  const text = [
    `Hello ${args.guestName},`,
    '',
    `You are registered/invited (${args.inviteRole.toUpperCase()}) for: ${args.event.title}`,
    `When: ${when} IST`,
    args.event.location ? `Location: ${args.event.location}` : null,
    joinUrl ? `Join link: ${joinUrl}` : null,
    '',
    `Add to Google Calendar: ${gcal}`,
    `Event details: ${publicUrl}`,
    checkinUrl ? `Your attendance QR check-in link: ${checkinUrl}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  const guestName = escapeHtml(args.guestName)
  const title = escapeHtml(args.event.title)
  const location = args.event.location ? escapeHtml(args.event.location) : null
  const whenText = escapeHtml(when)
  const gcalHref = escapeHtml(gcal)
  const publicHref = escapeHtml(publicUrl)
  const joinHref = joinUrl ? escapeHtml(joinUrl) : null
  const checkinHref = checkinUrl ? escapeHtml(checkinUrl) : null

  const html = `
    <p>Hello ${guestName},</p>
    <p>You are invited / registered (<strong>${escapeHtml(args.inviteRole.toUpperCase())}</strong>) for <strong>${title}</strong>.</p>
    <p><strong>When:</strong> ${whenText} IST<br/>
    ${location ? `<strong>Location:</strong> ${location}<br/>` : ''}
    ${joinHref ? `<strong>Join URL:</strong> <a href="${joinHref}">${joinHref}</a><br/>` : ''}</p>
    <p><a href="${gcalHref}">Block on Google Calendar</a> · <a href="${publicHref}">View Public Event Page</a></p>
    ${checkinHref ? `<p><a href="${checkinHref}">Open your attendance QR ticket</a></p>` : ''}
    ${qrDataUrl ? `<p><strong>Attendance QR Ticket:</strong><br/><img src="${qrDataUrl}" alt="Event QR Ticket" width="180" height="180" /></p>` : ''}
  `

  await queueAndSendEmail({
    to: [{ email: args.guestEmail, name: args.guestName }],
    subject: `[${mail.org.shortName}/${args.event.slug}] Event invitation: ${singleLine(args.event.title)}`,
    template: 'event-invite',
    entityType: 'event',
    entityId: args.event.id,
    // The ticket belongs to the event's org, not to the default org the
    // service role would otherwise stamp.
    orgId: args.event.org_id,
    text,
    html,
  })
}

/**
 * Public opt-in without login — accepts any email address.
 *
 * The response is deliberately identical for a new and an existing
 * registration: returning the QR token here would let anyone who guesses an
 * attendee's email collect their check-in token. The ticket is only ever sent
 * to the address that was registered.
 */
export async function publicEventOptInAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const parsed = publicOptInSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check your details.',
    }
  }

  const admin = createAdminClient()
  const { data: event } = await admin
    .from('events')
    .select(
      'id, slug, title, summary, starts_at, ends_at, location, join_url, status, audience, org_id',
    )
    .eq('id', parsed.data.eventId)
    .eq('status', 'published')
    .eq('audience', 'public')
    .maybeSingle()

  if (!event) {
    return { ok: false, message: 'This public event is not open for registration.' }
  }

  const address = await clientAddress()
  const [ipAllowed, emailAllowed] = await Promise.all([
    enforceRateLimit('public.event.optin.ip', address, 5, 3600),
    enforceRateLimit(
      'public.event.optin.email',
      parsed.data.guestEmail.toLowerCase(),
      3,
      86_400,
    ),
  ])
  if (!ipAllowed || !emailAllowed) {
    return { ok: false, message: 'Too many registrations from here. Try again later.' }
  }

  const { data: existing } = await admin
    .from('event_registrations')
    .select('id')
    .eq('event_id', event.id)
    .ilike('guest_email', likePattern(parsed.data.guestEmail))
    .maybeSingle()

  if (existing) {
    // Idempotent: no second row, no second mail (which would let an attacker
    // use this form to mail-bomb a stranger), and no clue that the email was
    // already known.
    return { ok: true }
  }

  const { data: created, error } = await admin
    .from('event_registrations')
    .insert(
      // A public registration belongs to the event's org. The service role has
      // no JWT, so the column default would otherwise resolve to CQST.
      withOrgId(
        {
          event_id: event.id,
          user_id: null,
          guest_name: parsed.data.guestName,
          guest_email: parsed.data.guestEmail,
          invite_role: 'public',
          status: 'registered',
        },
        event.org_id,
      ) as TablesInsert<'event_registrations'>,
    )
    .select('id, qr_token')
    .single()

  if (error || !created) {
    // A concurrent submission can win the unique (event_id, lower(guest_email))
    // index; that is the same idempotent outcome as the lookup above.
    if (error?.code === '23505') {
      return { ok: true }
    }
    console.error('publicEventOptInAction failed', error?.message)
    return { ok: false, message: 'Could not complete registration. Try again.' }
  }

  await sendEventInviteEmail({
    event,
    guestName: parsed.data.guestName,
    guestEmail: parsed.data.guestEmail,
    inviteRole: 'public',
    qrToken: created.qr_token,
  }).catch(() => {})

  revalidatePath(`/events/${event.slug}`)
  return { ok: true }
}

/**
 * Organizer / staff invites an external person (viewer, speaker, or DC).
 */
export async function inviteExternalToEventAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!hasAnyRole(session.roles, ['prof', 'office', 'chair', 'super_admin'])) {
    return {
      ok: false,
      message: 'Only faculty and staff can send external event invites.',
    }
  }

  const parsed = externalInviteSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid invite.' }
  }

  const admin = createAdminClient()
  const { data: event } = await admin
    .from('events')
    .select(
      'id, slug, title, summary, starts_at, ends_at, location, join_url, status, org_id',
    )
    .eq('id', parsed.data.eventId)
    .maybeSingle()

  if (!event) {
    return { ok: false, message: 'Event not found.' }
  }
  if (event.status === 'cancelled') {
    return { ok: false, message: 'A cancelled event cannot take new invites.' }
  }

  // An invite is written into the event's org, so only a member of that org may
  // add one. A platform super_admin stays outside the org plane; a row with no
  // org is a pre-0060 event.
  const memberOfEventOrg =
    session.roles.includes('super_admin') ||
    event.org_id === null ||
    session.orgs.some((org) => org.id === event.org_id)

  if (!memberOfEventOrg) {
    return { ok: false, message: 'That event belongs to another organisation.' }
  }

  const { data: reg, error } = await admin
    .from('event_registrations')
    .insert(
      // The invite is written into the event's org, never the inviter's default.
      withOrgId(
        {
          event_id: event.id,
          user_id: null,
          guest_name: parsed.data.guestName,
          guest_email: parsed.data.guestEmail,
          invite_role: parsed.data.inviteRole,
          status: 'registered',
        },
        event.org_id,
      ) as TablesInsert<'event_registrations'>,
    )
    .select('id, qr_token')
    .single()

  let registration = reg
  if ((error || !reg) && error?.code === '23505') {
    // Already invited: reuse the existing ticket and resend it rather than
    // failing with a raw constraint message.
    const { data: existing } = await admin
      .from('event_registrations')
      .select('id, qr_token')
      .eq('event_id', event.id)
      .ilike('guest_email', likePattern(parsed.data.guestEmail))
      .maybeSingle()
    registration = existing
  }

  if (!registration) {
    console.error('inviteExternalToEventAction failed', error?.message)
    return { ok: false, message: 'Could not invite guest. Try again.' }
  }

  await sendEventInviteEmail({
    event,
    guestName: parsed.data.guestName,
    guestEmail: parsed.data.guestEmail,
    inviteRole: parsed.data.inviteRole,
    qrToken: registration.qr_token,
  }).catch(() => {})

  revalidatePath(`/calendar/${event.slug}`)
  revalidatePath(`/events/${event.slug}`)
  return { ok: true }
}
