'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import type { RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import {
  AUDIENCE_VALUES,
  EVENT_KIND_VALUES,
  audienceColumn,
  audienceRoleFor,
  isWideAudience,
  type AudiencePreset,
} from '@/components/events/copy'
import { whenLabel } from '@/components/events/format'
import { getSession } from '@/server/auth/session'
import {
  allActiveRecipients,
  profileRecipients,
  roleRecipients,
  sendPortalEmail,
  type PortalRecipient,
} from '@/server/email/notify'

import { actionEmailOrg } from './email-org'

/**
 * Calendar mutations.
 *
 * Every action re-checks the session and the role here, then lets RLS be the
 * final word (`events_insert` / `events_update` in 0002_rls.sql). Slugs carry a
 * random suffix so a retried submission or a common title never collides: the
 * insert is attempted, and a unique violation is retried with a fresh suffix
 * rather than guessed at. Since 0069 a slug is unique **per org**
 * (`(org_id, slug)`), so another org may use the same address; `org_id` itself
 * is stamped by the 0060 column default, which is the caller's active org.
 */

/** Who may create an event. Mirrors `events_insert`. */
const CREATORS: readonly RoleKey[] = ['prof', 'chair', 'office', 'super_admin']

/** Who may manage someone else's event. Mirrors `events_update`. */
const OVERSEERS: readonly RoleKey[] = ['chair', 'office', 'super_admin']

/**
 * The centre runs on IST, which has no daylight saving. A fixed offset makes
 * wall-clock input exact without depending on the server's time zone.
 */
const IST_OFFSET = '+05:30'

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type EventActionResult =
  | { ok: true; slug: string }
  | { ok: false; message: string; fields?: Record<string, string> }

const eventSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the event a title of at least three characters.')
    .max(160, 'Titles stop at 160 characters.'),
  summary: z.string().trim().max(300, 'The summary stops at 300 characters.'),
  description: z.string().trim().max(20_000, 'The description is too long.'),
  kind: z.enum(EVENT_KIND_VALUES),
  audience: z.enum(AUDIENCE_VALUES),
  location: z.string().trim().max(200, 'Keep the location under 200 characters.'),
  joinUrl: z
    .union([z.literal(''), z.url('Enter a full URL, starting with https://').max(2000)])
    .refine((value) => value === '' || /^https?:\/\//i.test(value), {
      message: 'Only http and https links are accepted.',
    }),
  starts: z.string().trim().min(1, 'Choose a start date and time.'),
  ends: z.string().trim(),
  allDay: z.boolean(),
  state: z.enum(['draft', 'published']),
})

type EventInput = z.infer<typeof eventSchema>

interface EventRecord {
  title: string
  summary: string | null
  description_md: string | null
  kind: string
  audience: string
  /** Form preset, kept so a publish can be mailed to the right audience. */
  audiencePreset: AudiencePreset
  /** Exact role for a `role` audience, stored in `events.audience_role`. */
  audienceRole: RoleKey | null
  location: string | null
  join_url: string | null
  starts_at: string
  ends_at: string | null
  all_day: boolean
  timezone: string
  state: EventInput['state']
}

function text(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

function fieldIssues(error: z.ZodError): Record<string, string> {
  const issues: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path[0]
    if (typeof key === 'string' && issues[key] === undefined) {
      issues[key] = issue.message
    }
  }
  return issues
}

/** `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` in IST to a UTC instant. */
function toInstant(raw: string, edge: 'start' | 'end'): string | null {
  let candidate: Date | null = null

  if (LOCAL_DATE.test(raw)) {
    const time = edge === 'start' ? '00:00' : '23:59'
    candidate = new Date(`${raw}T${time}:00${IST_OFFSET}`)
  } else if (LOCAL_DATE_TIME.test(raw)) {
    candidate = new Date(`${raw}:00${IST_OFFSET}`)
  } else {
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) candidate = new Date(parsed)
  }

  return candidate && !Number.isNaN(candidate.getTime()) ? candidate.toISOString() : null
}

const IST_CALENDAR_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * An all-day event without an explicit end lasts until 23:59 IST on its day,
 * so it stays in "upcoming" for the whole day instead of dropping out at
 * midnight when its start instant passes.
 */
function endOfIstDay(instant: string): string | null {
  const parts: Record<string, string> = {}
  for (const part of IST_CALENDAR_DATE.formatToParts(new Date(instant))) {
    parts[part.type] = part.value
  }

  const date = `${parts['year'] ?? ''}-${parts['month'] ?? ''}-${parts['day'] ?? ''}`
  return toInstant(date, 'end')
}

function slugBase(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')

  return base.length > 0 ? base : 'event'
}

function parseEvent(
  formData: FormData,
):
  | { ok: true; value: EventRecord }
  | { ok: false; message: string; fields?: Record<string, string> } {
  const parsed = eventSchema.safeParse({
    title: text(formData, 'title'),
    summary: text(formData, 'summary'),
    description: text(formData, 'description'),
    kind: text(formData, 'kind'),
    audience: text(formData, 'audience'),
    location: text(formData, 'location'),
    joinUrl: text(formData, 'joinUrl'),
    starts: text(formData, 'starts'),
    ends: text(formData, 'ends'),
    allDay: ['on', 'true'].includes(text(formData, 'allDay')),
    state: text(formData, 'state'),
  })

  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form and try again.',
      fields: fieldIssues(parsed.error),
    }
  }

  const data = parsed.data

  const startsAt = toInstant(data.starts, 'start')
  if (!startsAt) {
    return {
      ok: false,
      message: 'That start date could not be read.',
      fields: { starts: 'Choose a valid start date.' },
    }
  }

  const hasEnd = data.ends.length > 0
  const endsAt = hasEnd ? toInstant(data.ends, 'end') : null

  if (hasEnd && !endsAt) {
    return {
      ok: false,
      message: 'That end date could not be read.',
      fields: { ends: 'Choose a valid end date, or clear it.' },
    }
  }

  if (endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
    return {
      ok: false,
      message: 'The event cannot end before it starts.',
      fields: { ends: 'Choose an end after the start.' },
    }
  }

  const resolvedEnd = data.allDay && endsAt === null ? endOfIstDay(startsAt) : endsAt

  const audience = audienceColumn(data.audience)

  return {
    ok: true,
    value: {
      title: data.title,
      summary: data.summary.length > 0 ? data.summary : null,
      description_md: data.description.length > 0 ? data.description : null,
      kind: data.kind,
      audience,
      audiencePreset: data.audience,
      audienceRole: audience === 'role' ? audienceRoleFor(data.audience) : null,
      location: data.location.length > 0 ? data.location : null,
      join_url: data.joinUrl.length > 0 ? data.joinUrl : null,
      starts_at: startsAt,
      ends_at: resolvedEnd,
      all_day: data.allDay,
      timezone: 'Asia/Kolkata',
      state: data.state,
    },
  }
}

function canCreate(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => CREATORS.includes(role))
}

function canOversee(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => OVERSEERS.includes(role))
}

interface PublishedEvent {
  id: string
  slug: string
  title: string
  summary: string | null
  starts_at: string
  ends_at: string | null
  location: string | null
  audience: string
  /** Exact stored role for a `role` audience (0059). */
  audienceRole: string | null
  /** Form preset when known; `null` once only the coarse column survives. */
  preset: AudiencePreset | null
  actorId: string
  /** The event's org; the letterhead, tag and outbox row follow it. */
  orgId: string | null
}

/**
 * Published an internal event to its audience. A public event is deliberately
 * not mailed: it is discovered on `/events` and reaches people through the
 * opt-in and invite flows.
 *
 * The audience is resolved from `events.audience` and the exact
 * `events.audience_role` written on create/update (0059), so a role-targeted
 * draft published from the detail page reaches the role it names. The form
 * preset is a fallback for rows created before the column existed.
 */
async function notifyEventPublished(event: PublishedEvent): Promise<void> {
  try {
    let recipients: PortalRecipient[] = []

    if (event.audience === 'public') {
      recipients = []
    } else if (event.audience === 'all') {
      recipients = await allActiveRecipients()
    } else if (event.audience === 'project') {
      recipients = await roleRecipients(['project_staff'])
    } else if (event.audience === 'role') {
      const role =
        (event.audienceRole as RoleKey | null) ??
        (event.preset ? audienceRoleFor(event.preset) : null)
      if (role) recipients = await roleRecipients([role])
    } else if (event.preset === 'all') {
      recipients = await allActiveRecipients()
    } else if (event.preset && audienceRoleFor(event.preset)) {
      const role = audienceRoleFor(event.preset)
      if (role) recipients = await roleRecipients([role])
    }

    recipients = recipients.filter((recipient) => recipient.id !== event.actorId)

    const when = new Date(event.starts_at).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    const mail = await actionEmailOrg({ orgId: event.orgId })

    await sendPortalEmail({
      to: recipients.map((recipient) => ({
        email: recipient.email,
        name: recipient.name,
      })),
      subject: `[${mail.org.shortName}/${event.slug}] Event: ${event.title}`,
      eyebrow: 'Event published',
      reference: event.slug,
      paragraphs: [
        `"${event.title}" is scheduled for ${when} IST.`,
        ...(event.location ? [`Location: ${event.location}`] : []),
        ...(event.summary ? [event.summary] : []),
      ],
      action: { label: 'View event', path: `/calendar/${event.slug}` },
      orgId: mail.orgId,
      template: 'event-published',
      entityType: 'event',
      entityId: event.id,
    })
  } catch {
    // Notifications are best-effort.
  }
}

/**
 * Internal registrants plus external guests, paged so a large audience is not
 * silently cut off. Shared by the cancellation and the reschedule mail.
 */
async function eventRegistrationRecipients(
  eventId: string,
): Promise<{ email: string; name?: string }[]> {
  const admin = createAdminClient()
  const rows: { user_id: string | null; guest_email: string | null; guest_name: string | null }[] = []

  for (let from = 0; from < 10_000; from += 500) {
    const { data } = await admin
      .from('event_registrations')
      .select('user_id, guest_email, guest_name')
      .eq('event_id', eventId)
      .order('id', { ascending: true })
      .range(from, from + 499)
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < 500) break
  }

  const users = await profileRecipients([
    ...new Set(
      rows
        .map((row) => row.user_id)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ])

  const guests = rows
    .filter((row) => typeof row.guest_email === 'string' && row.guest_email.length > 0)
    .map((row) => ({
      email: row.guest_email as string,
      ...(row.guest_name ? { name: row.guest_name } : {}),
    }))

  return [
    ...users.map((recipient) => ({ email: recipient.email, name: recipient.name })),
    ...guests,
  ]
}

/** A cancelled event must reach the people who registered for it. */
async function notifyEventCancelled(event: {
  id: string
  slug: string
  title: string
  starts_at: string
  orgId: string | null
}): Promise<void> {
  try {
    const recipients = await eventRegistrationRecipients(event.id)

    const when = new Date(event.starts_at).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    const mail = await actionEmailOrg({ orgId: event.orgId })

    await sendPortalEmail({
      to: recipients,
      subject: `[${mail.org.shortName}/${event.slug}] Event cancelled: ${event.title}`,
      eyebrow: 'Event cancelled',
      reference: event.slug,
      paragraphs: [`"${event.title}" scheduled for ${when} IST has been cancelled.`],
      action: { label: 'Open calendar', path: '/calendar' },
      orgId: mail.orgId,
      template: 'event-cancelled',
      entityType: 'event',
      entityId: event.id,
    })
  } catch {
    // Notifications are best-effort.
  }
}

/**
 * A published event that moved or changed venue must reach its registrants:
 * cancelling already mailed them, but a quietly moved event left people at the
 * old room.
 */
async function notifyEventUpdated(event: {
  id: string
  slug: string
  title: string
  starts_at: string
  changes: readonly string[]
  orgId: string | null
}): Promise<void> {
  try {
    const recipients = await eventRegistrationRecipients(event.id)
    if (recipients.length === 0) return

    const when = new Date(event.starts_at).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    const mail = await actionEmailOrg({ orgId: event.orgId })

    await sendPortalEmail({
      to: recipients,
      subject: `[${mail.org.shortName}/${event.slug}] Event updated: ${event.title}`,
      eyebrow: 'Event updated',
      reference: event.slug,
      paragraphs: [
        `"${event.title}" has been updated.`,
        ...event.changes,
        `It is now scheduled for ${when} IST.`,
        'Open the event page for the current details.',
      ],
      action: { label: 'View event', path: `/calendar/${event.slug}` },
      orgId: mail.orgId,
      eventKey: 'announcement.event',
      template: 'event-updated',
      entityType: 'event',
      entityId: event.id,
    })
  } catch {
    // Notifications are best-effort.
  }
}

export async function createEvent(formData: FormData): Promise<EventActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can create events.' }
  }
  if (!canCreate(session.roles)) {
    return { ok: false, message: 'Only faculty and the office can create events.' }
  }

  const parsed = parseEvent(formData)
  if (!parsed.ok) return parsed

  const { state, audiencePreset, audienceRole, ...fields } = parsed.value
  const published = state === 'published'
  if (published && isWideAudience(fields.audience) && !canOversee(session.roles)) {
    return {
      ok: false,
      message:
        'Only the chair, office or an administrator may publish a centre-wide or public event. Save it as a draft or target a group.',
    }
  }
  const base = slugBase(fields.title)
  const supabase = await createClient()

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = `${base}-${randomUUID().slice(0, 6)}`

    const { data: created, error } = await supabase
      .from('events')
      .insert({
        ...fields,
        audience_role: audienceRole,
        slug,
        status: published ? 'published' : 'draft',
        published_at: published ? new Date().toISOString() : null,
        created_by: session.id,
      })
      .select('id, org_id')
      .single()

    if (!error && created) {
      if (published) {
        await notifyEventPublished({
          id: created.id,
          slug,
          title: fields.title,
          summary: fields.summary,
          starts_at: fields.starts_at,
          ends_at: fields.ends_at,
          location: fields.location,
          audience: fields.audience,
          audienceRole,
          preset: audiencePreset,
          actorId: session.id,
          orgId: created.org_id ?? session.orgId,
        })
      }

      revalidatePath('/calendar')
      return { ok: true, slug }
    }

    // 23505 is a unique violation: only the slug can collide on this row.
    if (error.code !== '23505') {
      if (error.code === '23514') {
        return {
          ok: false,
          message:
            'That audience is not enabled in this deployment yet. Choose another audience or ask the office to apply the latest migration.',
        }
      }
      return { ok: false, message: error.message }
    }
  }

  return {
    ok: false,
    message: 'Could not reserve a unique address for this event. Try another title.',
  }
}

export async function updateEvent(
  id: string,
  formData: FormData,
): Promise<EventActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (!UUID.test(id)) {
    return { ok: false, message: 'That event could not be found.' }
  }

  const parsed = parseEvent(formData)
  if (!parsed.ok) return parsed

  const supabase = await createClient()
  const { data: existing } = await supabase
    .from('events')
    .select('id, slug, status, created_by, starts_at, ends_at, location, join_url, org_id')
    .eq('id', id)
    .maybeSingle()

  if (!existing) {
    return { ok: false, message: 'That event could not be found.' }
  }

  if (existing.created_by !== session.id && !canOversee(session.roles)) {
    return { ok: false, message: 'You cannot edit this event.' }
  }

  const { state, audiencePreset, audienceRole, ...fields } = parsed.value
  const publishNow = existing.status === 'draft' && state === 'published'
  if (
    (publishNow || existing.status === 'published') &&
    isWideAudience(fields.audience) &&
    !canOversee(session.roles)
  ) {
    return {
      ok: false,
      message:
        'Only the chair, office or an administrator may publish a centre-wide or public event.',
    }
  }

  const { error } = await supabase
    .from('events')
    .update({
      ...fields,
      audience_role: audienceRole,
      ...(publishNow
        ? { status: 'published', published_at: new Date().toISOString() }
        : {}),
    })
    .eq('id', existing.id)

  if (error) {
    if (error.code === '23514') {
      return {
        ok: false,
        message:
          'That audience is not enabled in this deployment yet. Choose another audience or ask the office to apply the latest migration.',
      }
    }
    console.error('updateEvent failed', error.message)
    return { ok: false, message: 'That change could not be saved. Try again.' }
  }

  revalidatePath('/calendar')
  revalidatePath(`/calendar/${existing.slug}`)

  if (publishNow) {
    await notifyEventPublished({
      id: existing.id,
      slug: existing.slug,
      title: fields.title,
      summary: fields.summary,
      starts_at: fields.starts_at,
      ends_at: fields.ends_at,
      location: fields.location,
      audience: fields.audience,
      audienceRole,
      preset: audiencePreset,
      actorId: session.id,
      orgId: existing.org_id ?? session.orgId,
    })
  } else if (existing.status === 'published') {
    // A published event that moved or changed venue must reach the people who
    // registered; otherwise they turn up at the old room. Instants and text are
    // compared by value, not by the exact ISO spelling Postgres returns.
    const changes: string[] = []
    const startChanged =
      Date.parse(existing.starts_at) !== Date.parse(fields.starts_at)
    const endChanged =
      (existing.ends_at ? Date.parse(existing.ends_at) : null) !==
      (fields.ends_at ? Date.parse(fields.ends_at) : null)

    if (startChanged) {
      changes.push(
        `The date or time changed (was ${whenLabel(existing.starts_at, existing.ends_at, fields.all_day)}).`,
      )
    } else if (endChanged) {
      changes.push('The end time changed.')
    }
    if ((existing.location ?? null) !== (fields.location ?? null)) {
      changes.push(
        fields.location
          ? `The venue is now ${fields.location}.`
          : 'The venue has been removed from the listing.',
      )
    }
    if ((existing.join_url ?? null) !== (fields.join_url ?? null)) {
      changes.push(
        fields.join_url
          ? 'The join link has changed; use the one on the event page.'
          : 'The join link has been removed.',
      )
    }

    if (changes.length > 0) {
      await notifyEventUpdated({
        id: existing.id,
        slug: existing.slug,
        title: fields.title,
        starts_at: fields.starts_at,
        changes,
        orgId: existing.org_id ?? session.orgId,
      })
    }
  }

  return { ok: true, slug: existing.slug }
}

/**
 * Publish a draft. Bound to a `<form action>` on the detail page, so the id
 * arrives in the body and the outcome is a redirect — no client JavaScript.
 */
export async function publishEvent(formData: FormData): Promise<void> {
  const session = await getSession()
  if (!session) redirect('/login')

  const id = text(formData, 'id')
  if (!UUID.test(id)) redirect('/calendar?error=not-found')
  if (session.status !== 'active') redirect('/calendar?error=not-allowed')

  const supabase = await createClient()
  const { data: event } = await supabase
    .from('events')
    .select(
      'id, slug, title, summary, starts_at, ends_at, location, status, audience, audience_role, created_by, org_id',
    )
    .eq('id', id)
    .maybeSingle()

  if (!event) redirect('/calendar?error=not-found')

  if (event.created_by !== session.id && !canOversee(session.roles)) {
    redirect(`/calendar/${event.slug}?error=not-allowed`)
  }

  if (isWideAudience(event.audience) && !canOversee(session.roles)) {
    redirect(`/calendar/${event.slug}?error=not-allowed`)
  }

  if (event.status === 'cancelled') {
    redirect(`/calendar/${event.slug}?error=cancelled`)
  }

  if (event.status !== 'published') {
    const { error } = await supabase
      .from('events')
      .update({ status: 'published', published_at: new Date().toISOString() })
      .eq('id', event.id)

    if (error) redirect(`/calendar/${event.slug}?error=failed`)

    await notifyEventPublished({
      id: event.id,
      slug: event.slug,
      title: event.title,
      summary: event.summary,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      location: event.location,
      audience: event.audience,
      audienceRole: event.audience_role,
      preset: null,
      actorId: session.id,
      orgId: event.org_id ?? session.orgId,
    })
  }

  revalidatePath('/calendar')
  revalidatePath(`/calendar/${event.slug}`)
  redirect(`/calendar/${event.slug}`)
}

/** Cancel an event, keeping the row and its history. */
export async function cancelEvent(formData: FormData): Promise<void> {
  const session = await getSession()
  if (!session) redirect('/login')

  const id = text(formData, 'id')
  if (!UUID.test(id)) redirect('/calendar?error=not-found')
  if (session.status !== 'active') redirect('/calendar?error=not-allowed')

  const supabase = await createClient()
  const { data: event } = await supabase
    .from('events')
    .select('id, slug, title, starts_at, status, created_by, org_id')
    .eq('id', id)
    .maybeSingle()

  if (!event) redirect('/calendar?error=not-found')

  if (event.created_by !== session.id && !canOversee(session.roles)) {
    redirect(`/calendar/${event.slug}?error=not-allowed`)
  }

  if (event.status !== 'cancelled') {
    const { error } = await supabase
      .from('events')
      .update({ status: 'cancelled' })
      .eq('id', event.id)

    if (error) redirect(`/calendar/${event.slug}?error=failed`)

    await notifyEventCancelled({
      id: event.id,
      slug: event.slug,
      title: event.title,
      starts_at: event.starts_at,
      orgId: event.org_id ?? session.orgId,
    })
  }

  revalidatePath('/calendar')
  revalidatePath(`/calendar/${event.slug}`)
  redirect(`/calendar/${event.slug}`)
}
