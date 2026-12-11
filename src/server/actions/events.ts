'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import type { RoleKey } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import {
  AUDIENCE_VALUES,
  EVENT_KIND_VALUES,
  audienceColumn,
  isWideAudience,
} from '@/components/events/copy'
import { getSession } from '@/server/auth/session'

/**
 * Calendar mutations.
 *
 * Every action re-checks the session and the role here, then lets RLS be the
 * final word (`events_insert` / `events_update` in 0002_rls.sql). Slugs carry a
 * random suffix so a retried submission or a common title never collides: the
 * insert is attempted, and a unique violation is retried with a fresh suffix
 * rather than guessed at.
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

  return {
    ok: true,
    value: {
      title: data.title,
      summary: data.summary.length > 0 ? data.summary : null,
      description_md: data.description.length > 0 ? data.description : null,
      kind: data.kind,
      audience: audienceColumn(data.audience),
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

  const { state, ...fields } = parsed.value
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

    const { error } = await supabase.from('events').insert({
      ...fields,
      slug,
      status: published ? 'published' : 'draft',
      published_at: published ? new Date().toISOString() : null,
      created_by: session.id,
    })

    if (!error) {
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
    .select('id, slug, status, created_by')
    .eq('id', id)
    .maybeSingle()

  if (!existing) {
    return { ok: false, message: 'That event could not be found.' }
  }

  if (existing.created_by !== session.id && !canOversee(session.roles)) {
    return { ok: false, message: 'You cannot edit this event.' }
  }

  const { state, ...fields } = parsed.value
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
    return { ok: false, message: error.message }
  }

  revalidatePath('/calendar')
  revalidatePath(`/calendar/${existing.slug}`)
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
    .select('id, slug, status, audience, created_by')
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
    .select('id, slug, status, created_by')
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
  }

  revalidatePath('/calendar')
  revalidatePath(`/calendar/${event.slug}`)
  redirect(`/calendar/${event.slug}`)
}
