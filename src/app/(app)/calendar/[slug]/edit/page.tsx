import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { EventForm } from '@/components/events/event-form'
import {
  presetForAudienceRole,
  type AudiencePreset,
  type EventKind,
  EVENT_KIND_VALUES,
} from '@/components/events/copy'
import { toDateTimeLocalValue } from '@/components/bookings/format'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Edit event' }

const OVERSEERS = ['chair', 'office', 'super_admin'] as const

function kindOf(value: string): EventKind {
  return (EVENT_KIND_VALUES as readonly string[]).includes(value)
    ? (value as EventKind)
    : 'other'
}

/** The stored coarse audience -> the preset the form shows. */
function presetOf(audience: string, audienceRole: string | null): AudiencePreset {
  if (audience === 'public') return 'public'
  if (audience === 'project') return 'project_staff'
  if (audience === 'role') return presetForAudienceRole(audienceRole) ?? 'all'
  return 'all'
}

function localValue(iso: string | null, allDay: boolean): string {
  if (!iso) return ''
  const value = toDateTimeLocalValue(iso)
  return allDay ? value.slice(0, 10) : value
}

export default async function EditEventPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const session = await requirePageAccess('/calendar')
  const { slug } = await params

  const supabase = await createClient()
  // Slugs are unique per org (0069); resolve inside the active org so an edit
  // link cannot open a same-slug event from another org. With no active org (a
  // platform super admin) only an unambiguous slug resolves.
  const baseQuery = supabase
    .from('events')
    .select(
      'id, slug, title, summary, description_md, kind, audience, audience_role, location, join_url, starts_at, ends_at, all_day, status, created_by',
    )
    .eq('slug', slug)

  const { data: event } = await (session.orgId
    ? baseQuery.eq('org_id', session.orgId)
    : baseQuery
  ).maybeSingle()

  if (!event) notFound()

  if (event.created_by !== session.id && !hasAnyRole(session.roles, OVERSEERS)) {
    redirect(`/calendar/${event.slug}?error=not-allowed`)
  }

  return (
    <div className="space-y-7">
      <div>
        <Link
          href={`/calendar/${event.slug}`}
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Back to the event
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">Edit event</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          A published event that moves or changes venue mails everyone who registered.
          Times are recorded in IST.
        </p>
      </div>

      <EventForm
        eventId={event.id}
        initial={{
          title: event.title,
          summary: event.summary ?? '',
          description: event.description_md ?? '',
          kind: kindOf(event.kind),
          audience: presetOf(event.audience, event.audience_role),
          location: event.location ?? '',
          joinUrl: event.join_url ?? '',
          starts: localValue(event.starts_at, event.all_day),
          ends: localValue(event.ends_at, event.all_day),
          allDay: event.all_day,
          state: event.status === 'published' ? 'published' : 'draft',
        }}
      />
    </div>
  )
}
