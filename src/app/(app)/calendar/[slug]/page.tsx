import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Clock, Link2, MapPin, Users } from 'lucide-react'

import { eventError, EVENT_STATUS_LABELS, eventKindLabel, audienceSummary } from '@/components/events/copy'
import { ExternalInvitePanel } from '@/components/events/external-invite-panel'
import { MinutesPanel } from '@/components/meetings/minutes-panel'
import { whenLabel } from '@/components/events/format'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import { cancelEvent, publishEvent } from '@/server/actions/events'

export const metadata: Metadata = { title: 'Event' }

const OVERSEERS = ['chair', 'office', 'super_admin'] as const

function statusVariant(status: string): StampVariant {
  if (status === 'published') return 'approved'
  if (status === 'cancelled') return 'rejected'
  if (status === 'scheduled') return 'info'
  return 'neutral'
}

/** Blank lines separate paragraphs; single newlines stay inside one. */
function paragraphs(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export default async function EventDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ error?: string }>
}) {
  const session = await requirePageAccess('/calendar')
  const [{ slug }, { error }] = await Promise.all([params, searchParams])
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const supabase = await createClient()
  // Slugs are unique per org (0069). Resolve the slug inside the org the person
  // is looking at, so a person who belongs to two orgs cannot land on the other
  // org's event that happens to use the same slug. A platform super admin has
  // no active org and resolves only an unambiguous slug.
  const baseQuery = supabase
    .from('events')
    .select(
      'id, slug, title, summary, description_md, kind, audience, audience_role, location, join_url, starts_at, ends_at, all_day, status, capacity, registration_required, created_by',
    )
    .eq('slug', slug)

  const { data: event } = await (session.orgId
    ? baseQuery.eq('org_id', session.orgId)
    : baseQuery
  ).maybeSingle()

  if (!event) notFound()

  const { data: organiser } = await supabase
    .from('directory')
    .select('id, full_name')
    .eq('id', event.created_by)
    .maybeSingle()

  const canManage =
    event.created_by === session.id || hasAnyRole(session.roles, OVERSEERS)

  // Registrations are only visible to the organiser and the office, so the
  // count is asked for only when it can be truthful.
  let registered: number | null = null
  if (canManage) {
    const { count } = await supabase
      .from('event_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', event.id)
      .in('status', ['registered', 'attended'])
    registered = count ?? null
  }

  const banner = eventError(error)
  const body = event.description_md ? paragraphs(event.description_md) : []
  const audienceNote = audienceSummary(event.audience, event.audience_role)

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/calendar"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Calendar
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-stamp text-gold-700">{eventKindLabel(event.kind)}</p>
            <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
              {event.title}
            </h1>
            <p className="mt-1.5 text-[13px] text-ink-500">
              {whenLabel(event.starts_at, event.ends_at, event.all_day)}
            </p>
          </div>

          <StatusStamp variant={statusVariant(event.status)}>
            {EVENT_STATUS_LABELS[event.status] ?? event.status}
          </StatusStamp>
        </div>
      </div>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      {event.summary ? (
        <p className="max-w-2xl text-[15px] leading-relaxed text-ink-600">
          {event.summary}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          {body.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">About this event</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {body.map((part, index) => (
                  <p
                    key={index}
                    className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600"
                  >
                    {part}
                  </p>
                ))}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent>
                <p className="text-[13px] text-ink-400">
                  No description has been added for this event.
                </p>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-3">
                <Clock
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="mt-0.5 size-4 shrink-0 text-ink-300"
                />
                <div className="min-w-0">
                  <p className="text-stamp text-ink-400">When</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
                    {whenLabel(event.starts_at, event.ends_at, event.all_day)}
                  </p>
                </div>
              </div>

              <div className="flex gap-3">
                <MapPin
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="mt-0.5 size-4 shrink-0 text-ink-300"
                />
                <div className="min-w-0">
                  <p className="text-stamp text-ink-400">Where</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
                    {event.location ?? 'Venue to be announced'}
                  </p>
                  {event.join_url ? (
                    <a
                      href={event.join_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink underline underline-offset-4"
                    >
                      <Link2 aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                      Join online
                    </a>
                  ) : null}
                </div>
              </div>

              <div className="flex gap-3">
                <Users
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="mt-0.5 size-4 shrink-0 text-ink-300"
                />
                <div className="min-w-0">
                  <p className="text-stamp text-ink-400">Organiser</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
                    {organiser?.full_name ?? `${org.shortName} office`}
                  </p>
                  {registered !== null ? (
                    <p className="tnum mt-1 text-[11px] text-ink-400">
                      {registered} registered
                      {event.capacity !== null ? ` of ${event.capacity}` : ''}
                    </p>
                  ) : event.registration_required ? (
                    <p className="mt-1 text-[11px] text-ink-400">Registration required</p>
                  ) : null}
                  {audienceNote ? (
                    <p className="mt-1 text-[11px] text-ink-400">{audienceNote}</p>
                  ) : null}
                </div>
              </div>
            </CardContent>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Manage</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2">
                {event.status !== 'cancelled' ? (
                  <Link
                    href={`/calendar/${event.slug}/edit`}
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  >
                    Edit event
                  </Link>
                ) : null}

                {event.status === 'draft' ? (
                  <form action={publishEvent}>
                    <input type="hidden" name="id" value={event.id} />
                    <button
                      type="submit"
                      className={buttonVariants({ variant: 'primary', size: 'sm' })}
                    >
                      Publish
                    </button>
                  </form>
                ) : null}

                {event.status !== 'cancelled' ? (
                  <form action={cancelEvent}>
                    <input type="hidden" name="id" value={event.id} />
                    <button
                      type="submit"
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      Cancel event
                    </button>
                  </form>
                ) : null}

                <p className="w-full text-[11px] leading-relaxed text-ink-400">
                  Cancelling keeps the record and hides the event from the calendar.
                </p>
                {event.audience === 'public' && event.status === 'published' ? (
                  <p className="w-full text-[12px] text-ink-600">
                    Public page:{' '}
                    <Link href={`/events/${event.slug}`} className="underline">
                      /events/{event.slug}
                    </Link>
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>

      {canManage ? <ExternalInvitePanel eventId={event.id} /> : null}

      <MinutesPanel
        eventId={event.id}
        viewerId={session.id}
        canSubmit={
          session.status === 'active' &&
          event.status === 'published' &&
          Date.parse(event.ends_at ?? event.starts_at) <= new Date().getTime()
        }
        submitHint={
          event.status !== 'published'
            ? 'Minutes are filed after the event has taken place.'
            : Date.parse(event.ends_at ?? event.starts_at) > new Date().getTime()
              ? 'Minutes can be filed once the event has taken place.'
              : 'Only participants of this event can file its minutes.'
        }
        canApprove={
          event.created_by === session.id ||
          hasAnyRole(session.roles, ['chair', 'office', 'super_admin'])
        }
        entries={
          (
            await supabase
              .from('meeting_minutes')
              .select(
                'id, summary, decisions, action_items, status, approval_note, submitted_by, version, revises_id, created_at',
              )
              .eq('event_id', event.id)
              .order('version', { ascending: false })
          ).data ?? []
        }
      />
    </div>
  )
}
