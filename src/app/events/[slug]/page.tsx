import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { CalendarPlus, MapPin } from 'lucide-react'

import { PublicOptInForm } from '@/components/events/public-optin-form'
import { BrandHeader } from '@/components/layout/brand-header'
import { buttonVariants } from '@/components/ui/button'
import { googleCalendarUrl } from '@/lib/calendar-links'
import { createAdminClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'CQST Public Event',
}

export default async function PublicEventPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const admin = createAdminClient()

  // Slugs are unique per org (0069), but a public visitor has no org context:
  // the URL carries only the slug. Two orgs may publish a public event under
  // the same slug, and the URL then names no single row. Resolve only an
  // unambiguous match and 404 on a collision instead of guessing an org (which
  // would show one org's event for the other's link).
  const { data: matches } = await admin
    .from('events')
    .select(
      'id, slug, title, summary, description_md, kind, audience, location, join_url, starts_at, ends_at, status',
    )
    .eq('slug', slug)
    .eq('status', 'published')
    .eq('audience', 'public')
    .order('created_at', { ascending: true })
    .limit(2)

  if (!matches || matches.length !== 1) notFound()

  const event = matches[0]
  if (!event) notFound()

  const gcalUrl = googleCalendarUrl({
    title: event.title,
    startsAt: event.starts_at,
    endsAt: event.ends_at,
    location: event.location ?? event.join_url,
    details: event.summary,
  })

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto max-w-3xl px-6 py-5">
          <BrandHeader />
          <p className="mt-4 text-stamp text-gold-700">Public Event</p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-10">
        <div className="space-y-3 border-b border-line pb-6">
          <p className="font-mono text-[11px] uppercase text-gold-700">{event.kind}</p>
          <h1 className="font-display text-3xl text-ink">{event.title}</h1>
          {event.summary ? (
            <p className="text-[14px] text-ink-600">{event.summary}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-4 pt-2 text-[13px] text-ink-500">
            <span>
              {new Date(event.starts_at).toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                dateStyle: 'full',
                timeStyle: 'short',
              })}{' '}
              IST
            </span>
            {event.location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" />
                {event.location}
              </span>
            ) : null}
          </div>
          <div className="pt-2">
            <a
              href={gcalUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <CalendarPlus className="size-4" />
              Add to Google Calendar
            </a>
          </div>
        </div>

        {event.description_md ? (
          <div className="rounded-sm border border-line bg-surface p-5 text-[14px] leading-relaxed whitespace-pre-wrap text-ink">
            {event.description_md}
          </div>
        ) : null}

        <PublicOptInForm eventId={event.id} />
      </main>
    </div>
  )
}
