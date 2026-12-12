import type { Metadata } from 'next'
import Link from 'next/link'
import { CalendarPlus, ChevronLeft, ChevronRight, Plus } from 'lucide-react'

import { AgendaList } from '@/components/calendar/agenda-list'
import { CALENDAR_COPY, calendarError } from '@/components/calendar/copy'
import {
  addDays,
  dateKeyMs,
  dayLabel,
  istNowMinutes,
  monthGrid,
  monthLabel,
  normaliseDateKey,
  startOfWeek,
  todayIst,
  weekRangeLabel,
} from '@/components/calendar/format'
import { MonthGrid, groupItemsByDay } from '@/components/calendar/month-grid'
import type { CalendarItem } from '@/components/calendar/types'
import { WeekGrid } from '@/components/calendar/week-grid'
import { buttonVariants } from '@/components/ui/button'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { createClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Calendar' }

const CREATORS = ['prof', 'chair', 'office', 'super_admin'] as const
const AGENDA_DAYS = 60

type CalendarView = 'month' | 'week' | 'agenda'

function resolveView(value: string | undefined): CalendarView {
  if (value === 'week' || value === 'agenda') return value
  return 'month'
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function shiftMonth(key: string, delta: number): string {
  const [year = 0, month = 1] = key.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-01`
}

function href(view: CalendarView, dateKey: string): string {
  return `/calendar?view=${view}&date=${dateKey}`
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; date?: string; error?: string }>
}) {
  const session = await requirePageAccess('/calendar')
  const params = await searchParams

  const view = resolveView(params.view)
  const anchor = normaliseDateKey(params.date) ?? todayIst()
  const canCreate = hasAnyRole(session.roles, CREATORS)
  const banner = calendarError(params.error)

  const weeks = view === 'month' ? monthGrid(anchor) : []
  const weekStart = startOfWeek(anchor)

  const windowStartKey =
    view === 'month'
      ? (weeks[0]?.[0]?.key ?? anchor)
      : view === 'week'
        ? weekStart
        : anchor

  const windowEndKey =
    view === 'month'
      ? addDays(weeks[weeks.length - 1]?.[6]?.key ?? anchor, 1)
      : view === 'week'
        ? addDays(weekStart, 7)
        : addDays(anchor, AGENDA_DAYS)

  const windowStartIso = new Date(dateKeyMs(windowStartKey)).toISOString()
  const windowEndIso = new Date(dateKeyMs(windowEndKey)).toISOString()

  const supabase = await createClient()

  const [
    { data: eventRows, error: eventError },
    { data: meetingRows, error: meetingError },
    { data: roomRows, error: roomError },
  ] = await Promise.all([
      supabase
        .from('events')
        .select('id, slug, title, kind, starts_at, ends_at, all_day, location, status')
        .neq('status', 'cancelled')
        .lt('starts_at', windowEndIso)
        .or(
          `ends_at.gte.${windowStartIso},and(ends_at.is.null,starts_at.gte.${windowStartIso})`,
        )
        .order('starts_at', { ascending: true })
        .limit(500),
      supabase
        .from('meetings')
        .select('id, title, starts_at, ends_at, status, room_id, join_url')
        .eq('status', 'scheduled')
        .lt('starts_at', windowEndIso)
        .gte('ends_at', windowStartIso)
        .order('starts_at', { ascending: true })
        .limit(300),
      supabase.from('rooms').select('id, name'),
    ])

  if (eventError || meetingError || roomError) {
    throw new Error('The calendar could not be loaded. Try again.')
  }

  const roomNameById = new Map<string, string>(
    (roomRows ?? []).map((room) => [room.id, room.name]),
  )

  const items: CalendarItem[] = [
    ...(eventRows ?? []).map(
      (row): CalendarItem => ({
        kind: 'event',
        id: row.id,
        title: row.title,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        href: `/calendar/${row.slug}`,
        eventKind: row.kind,
        location: row.location,
        allDay: row.all_day,
        status: row.status,
      }),
    ),
    ...(meetingRows ?? []).map(
      (row): CalendarItem => ({
        kind: 'meeting',
        id: row.id,
        title: row.title,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        href: `/meetings/${row.id}`,
        place: row.room_id
          ? (roomNameById.get(row.room_id) ?? 'Room')
          : row.join_url
            ? 'Online'
            : null,
        joinUrl: row.join_url,
      }),
    ),
  ].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))

  const periodLabel =
    view === 'month'
      ? monthLabel(anchor)
      : view === 'week'
        ? weekRangeLabel(weekStart)
        : `${dayLabel(anchor)} onward`

  const previousKey =
    view === 'month'
      ? shiftMonth(anchor, -1)
      : view === 'week'
        ? addDays(anchor, -7)
        : addDays(anchor, -AGENDA_DAYS)

  const nextKey =
    view === 'month'
      ? shiftMonth(anchor, 1)
      : view === 'week'
        ? addDays(anchor, 7)
        : addDays(anchor, AGENDA_DAYS)

  const tabs: ReadonlyArray<{ value: CalendarView; label: string }> = [
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'agenda', label: 'Agenda' },
  ]

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-5 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{CALENDAR_COPY.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {CALENDAR_COPY.title}
          </h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            {CALENDAR_COPY.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/calendar/academic"
            className={buttonVariants({ variant: 'outline', size: 'md' })}
          >
            Academic calendar
          </Link>
          {canCreate ? (
            <Link
              href="/calendar/new"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <CalendarPlus aria-hidden="true" strokeWidth={1.75} className="size-4" />
              {CALENDAR_COPY.newAction}
            </Link>
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <nav
          aria-label="Calendar view"
          className="inline-flex self-start rounded-xs border border-line bg-surface p-0.5"
        >
          {tabs.map((tab) => (
            <Link
              key={tab.value}
              href={href(tab.value, anchor)}
              aria-current={view === tab.value ? 'page' : undefined}
              className={cn(
                'rounded-xs px-3 py-1.5 text-[12px] font-medium transition-colors duration-150',
                view === tab.value
                  ? 'bg-ink text-paper'
                  : 'text-ink-500 hover:text-ink',
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xs border border-line bg-surface">
            <Link
              href={href(view, previousKey)}
              aria-label={`Previous ${view}`}
              className="inline-flex size-8 items-center justify-center text-ink-500 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
            >
              <ChevronLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </Link>
            <Link
              href={href(view, nextKey)}
              aria-label={`Next ${view}`}
              className="inline-flex size-8 items-center justify-center border-l border-line text-ink-500 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
            >
              <ChevronRight aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </Link>
          </div>

          <p className="tnum min-w-0 text-[13px] font-medium text-ink">{periodLabel}</p>

          <Link
            href={href(view, todayIst())}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            Today
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-xs bg-ink" />
          {CALENDAR_COPY.legendEvent}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-xs border border-gold bg-gold-50"
          />
          {CALENDAR_COPY.legendMeeting}
        </span>
      </div>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      {view === 'month' ? (
        <MonthGrid
          weeks={weeks}
          itemsByDay={groupItemsByDay(items)}
          weekHref={(dayKey) => href('week', dayKey)}
        />
      ) : view === 'week' ? (
        <WeekGrid
          weekStartKey={weekStart}
          items={items}
          nowMinutes={istNowMinutes()}
        />
      ) : (
        <AgendaList items={items} />
      )}

      {view === 'month' ? (
        <p className="text-[11px] text-ink-400">
          Tap a date to open its week. Cancelled events and closed meetings are not
          shown.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <p className="text-[11px] text-ink-400">
          {items.length} {items.length === 1 ? 'entry' : 'entries'} in this period · all
          times IST
        </p>
        {canCreate ? (
          <Link
            href="/calendar/new"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Plus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            {CALENDAR_COPY.newAction}
          </Link>
        ) : null}
      </div>

      <CircuitRule label="CQST · IIT Mandi" />
    </div>
  )
}
