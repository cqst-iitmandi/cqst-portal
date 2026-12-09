import type { Metadata } from 'next'
import Link from 'next/link'
import { CalendarDays, CalendarPlus } from 'lucide-react'

import { AgendaRow, type AgendaEvent } from '@/components/events/agenda-row'
import { eventError } from '@/components/events/copy'
import { dayCell, dayKey } from '@/components/events/format'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { EmptyState } from '@/components/ui/empty-state'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import { cn, pluralise } from '@/lib/utils'

export const metadata: Metadata = { title: 'Calendar' }

const MANAGER_ROLES = ['prof', 'chair', 'office', 'super_admin'] as const

const COLUMNS = 'slug, title, kind, starts_at, ends_at, all_day, location, status'

interface DayGroup {
  key: string
  cell: ReturnType<typeof dayCell>
  events: AgendaEvent[]
}

interface CalendarWindow {
  nowMs: number
  nowIso: string
  lookBackIso: string
}

/**
 * Read the clock once, before the queries: the cut-off, the window and the
 * "has ended" filter must all agree on the same instant. Keeping the read here
 * also keeps the component body free of a second, drifting timestamp.
 */
function calendarWindow(): CalendarWindow {
  const nowMs = Date.now()
  return {
    nowMs,
    nowIso: new Date(nowMs).toISOString(),
    // A week of slack keeps a session that started yesterday in the upcoming
    // list until it finishes, instead of dropping it at midnight.
    lookBackIso: new Date(nowMs - 7 * 86_400_000).toISOString(),
  }
}

function endsAtMs(event: AgendaEvent): number {
  return event.ends_at ? Date.parse(event.ends_at) : Date.parse(event.starts_at)
}

function groupByDay(events: readonly AgendaEvent[]): DayGroup[] {
  const groups: DayGroup[] = []

  for (const event of events) {
    const key = dayKey(event.starts_at)
    const last = groups[groups.length - 1]

    if (last && last.key === key) {
      last.events.push(event)
    } else {
      groups.push({ key, cell: dayCell(event.starts_at), events: [event] })
    }
  }

  return groups
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; error?: string }>
}) {
  const session = await requirePageAccess('/calendar')
  const { view, error } = await searchParams

  const past = view === 'past'
  const canCreate = hasAnyRole(session.roles, MANAGER_ROLES)
  const banner = eventError(error)

  const supabase = await createClient()
  const { nowMs, nowIso, lookBackIso } = calendarWindow()

  const { data } = past
    ? await supabase
        .from('events')
        .select(COLUMNS)
        .lt('starts_at', nowIso)
        .order('starts_at', { ascending: false })
        .limit(120)
    : await supabase
        .from('events')
        .select(COLUMNS)
        .gte('starts_at', lookBackIso)
        .order('starts_at', { ascending: true })
        .limit(200)

  const events = (data ?? []).filter((event) =>
    past ? endsAtMs(event) < nowMs : endsAtMs(event) >= nowMs,
  )

  const groups = groupByDay(events)

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-5 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Programme</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Calendar</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            Talks, seminars, defences and centre meetings, grouped by day. All times are
            IST.
          </p>
        </div>

        {canCreate ? (
          <Link
            href="/calendar/new"
            className={buttonVariants({ variant: 'primary', size: 'md' })}
          >
            <CalendarPlus aria-hidden="true" strokeWidth={1.75} className="size-4" />
            New event
          </Link>
        ) : null}
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          aria-label="Calendar range"
          className="inline-flex rounded-xs border border-line bg-surface p-0.5"
        >
          {[
            { label: 'Upcoming', href: '/calendar', active: !past },
            { label: 'Past', href: '/calendar?view=past', active: past },
          ].map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={tab.active ? 'page' : undefined}
              className={cn(
                'rounded-xs px-3 py-1.5 text-[12px] font-medium transition-colors duration-150',
                tab.active ? 'bg-ink text-paper' : 'text-ink-500 hover:text-ink',
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        <p className="text-[12px] text-ink-400">
          {pluralise(events.length, 'event')} {past ? 'in the archive' : 'ahead'}
        </p>
      </div>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      {groups.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CalendarDays aria-hidden="true" className="size-4" />}
            title={past ? 'Nothing in the archive' : 'Nothing scheduled'}
            description={
              past
                ? 'Past events will appear here once they have finished.'
                : 'The centre has no events ahead. Staff can add the next talk or meeting.'
            }
            action={
              canCreate && !past ? (
                <Link
                  href="/calendar/new"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  New event
                </Link>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <section
              key={group.key}
              aria-label={`${group.cell.weekday} ${group.cell.day} ${group.cell.month}`}
              className="grid gap-2 sm:grid-cols-[5.5rem_1fr] sm:gap-4"
            >
              <div className="flex items-baseline gap-2 sm:block sm:pt-2">
                <p className="tnum font-display text-2xl leading-none text-ink">
                  {group.cell.day}
                </p>
                <p className="text-stamp text-ink-400">
                  {group.cell.weekday} · {group.cell.month}
                </p>
              </div>

              <Card>
                {group.events.map((event, index) => (
                  <AgendaRow
                    key={event.slug}
                    event={event}
                    last={index === group.events.length - 1}
                  />
                ))}
              </Card>
            </section>
          ))}
        </div>
      )}

      <CircuitRule label="CQST · IIT Mandi" />
    </div>
  )
}
