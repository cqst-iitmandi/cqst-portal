import type { Metadata } from 'next'
import Link from 'next/link'
import { CalendarPlus, ChevronLeft, ChevronRight, Plus } from 'lucide-react'

import { AgendaList } from '@/components/calendar/agenda-list'
import { groupItemsByDay } from '@/components/calendar/aggregate'
import {
  CALENDAR_COPY,
  CALENDAR_SOURCE_LABELS,
  CALENDAR_SOURCE_ORDER,
  calendarError,
} from '@/components/calendar/copy'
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
import { MonthGrid } from '@/components/calendar/month-grid'
import { CALENDAR_SOURCE_STYLES } from '@/components/calendar/sources'
import { WeekGrid } from '@/components/calendar/week-grid'
import { buttonVariants } from '@/components/ui/button'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { InlineError } from '@/components/ui/inline-error'
import { orgBranding } from '@/lib/branding'
import { cn } from '@/lib/utils'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import { loadCalendarItems } from '@/server/queries/calendar'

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
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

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

  // A failed read is an error panel, not an empty month: the grid would
  // otherwise claim the centre has nothing scheduled (audit 08 §11).
  let items: Awaited<ReturnType<typeof loadCalendarItems>> = []
  let loadFailed = false
  try {
    items = await loadCalendarItems({
      viewerId: session.id,
      roles: session.roles,
      // Reference data (room and group names) is cached per org, so a month
      // change does not re-read the same two tables.
      orgId: session.orgId,
      window: {
        startKey: windowStartKey,
        endKey: windowEndKey,
        startIso: new Date(dateKeyMs(windowStartKey)).toISOString(),
        endIso: new Date(dateKeyMs(windowEndKey)).toISOString(),
      },
    })
  } catch {
    loadFailed = true
  }

  const personalCount = items.filter((item) => item.private).length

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
                view === tab.value ? 'bg-ink text-paper' : 'text-ink-500 hover:text-ink',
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

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-ink-500">
        {CALENDAR_SOURCE_ORDER.map((source) => (
          <span key={source} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn('size-2.5 rounded-xs', CALENDAR_SOURCE_STYLES[source].dot)}
            />
            {CALENDAR_SOURCE_LABELS[source].legend}
          </span>
        ))}
      </div>

      {banner ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          {banner}
        </div>
      ) : null}

      {loadFailed ? (
        <InlineError
          title="The calendar could not be loaded"
          description="Your entries are safe; this view just could not be read. Try the same period again."
          retryHref={href(view, anchor)}
        />
      ) : view === 'month' ? (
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
          dayHref={(dayKey) => href('agenda', dayKey)}
        />
      ) : (
        <AgendaList items={items} fromKey={windowStartKey} />
      )}

      {view === 'month' && !loadFailed ? (
        <p className="text-[11px] text-ink-400">
          Tap a date to open its week. Cancelled events, closed meetings, decided office
          requests and finished tasks are not shown.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <p className="text-[11px] text-ink-400">
          {loadFailed
            ? 'No entry count is available while the calendar cannot be read.'
            : `${items.length} ${items.length === 1 ? 'entry' : 'entries'} in this period · all times IST${
                personalCount > 0
                  ? ` · ${personalCount} personal ${personalCount === 1 ? 'entry is' : 'entries are'} visible only to you`
                  : ''
              }`}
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

      <CircuitRule label={`${org.shortName} · IIT Mandi`} />
    </div>
  )
}
