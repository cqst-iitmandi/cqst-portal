import Link from 'next/link'

import { cn } from '@/lib/utils'

import { CALENDAR_COPY } from './copy'
import {
  GRID_BODY_HEIGHT,
  GRID_END_MINUTES,
  GRID_START_MINUTES,
  HOUR_HEIGHT,
  addDays,
  dateKeyMs,
  dayLabel,
  gridHours,
  hourLabel,
  istDateKey,
  istTime,
  minutesToPx,
  startOfWeek,
  todayIst,
  weekdayShort,
} from './format'
import type { CalendarItem } from './types'
import { itemEndsAt } from './types'

interface PositionedItem {
  item: CalendarItem
  top: number
  height: number
  lane: number
  lanes: number
}

export interface WeekGridProps {
  /** Any day in the week; the week is normalised to Monday. */
  weekStartKey: string
  items: ReadonlyArray<CalendarItem>
  /** IST minutes since midnight, read once by the page. */
  nowMinutes: number
}

function clampToGrid(
  item: CalendarItem,
  dayKey: string,
): { start: number; end: number } | null {
  const dayStart = dateKeyMs(dayKey)
  const gridStart = dayStart + GRID_START_MINUTES * 60_000
  const gridEnd = dayStart + GRID_END_MINUTES * 60_000

  const rawStart = Date.parse(item.startsAt)
  const rawEnd = Date.parse(itemEndsAt(item))
  if (Number.isNaN(rawStart) || Number.isNaN(rawEnd)) return null

  const start = Math.max(rawStart, gridStart)
  const end = Math.min(rawEnd, gridEnd)
  if (end <= start) return null

  return {
    start: (start - dayStart) / 60_000,
    end: (end - dayStart) / 60_000,
  }
}

function positionItems(items: ReadonlyArray<CalendarItem>, dayKey: string): PositionedItem[] {
  const positioned: PositionedItem[] = []

  for (const item of items) {
    const window = clampToGrid(item, dayKey)
    if (!window) continue

    const top = minutesToPx(window.start)
    positioned.push({
      item,
      top,
      height: Math.max(minutesToPx(window.end) - top, 20),
      lane: 0,
      lanes: 1,
    })
  }

  positioned.sort((a, b) => a.top - b.top || a.height - b.height)

  // Split into overlapping clusters, then assign the first free lane in each.
  let cluster: PositionedItem[] = []
  let clusterEnd = -1

  const flush = () => {
    if (cluster.length === 0) return
    const laneEnds: number[] = []

    for (const entry of cluster) {
      let lane = laneEnds.findIndex((end) => end <= entry.top)
      if (lane === -1) {
        lane = laneEnds.length
        laneEnds.push(0)
      }
      laneEnds[lane] = entry.top + entry.height
      entry.lane = lane
    }

    for (const entry of cluster) entry.lanes = Math.max(laneEnds.length, 1)
    cluster = []
    clusterEnd = -1
  }

  for (const entry of positioned) {
    if (cluster.length > 0 && entry.top >= clusterEnd) flush()
    cluster.push(entry)
    clusterEnd = Math.max(clusterEnd, entry.top + entry.height)
  }
  flush()

  return positioned
}

function blockClass(item: CalendarItem): string {
  return item.kind === 'event'
    ? 'border-ink bg-ink text-paper hover:bg-ink-700'
    : 'border-gold bg-gold-50 text-ink hover:border-gold-600'
}

export function WeekGrid({ weekStartKey, items, nowMinutes }: WeekGridProps) {
  const start = startOfWeek(weekStartKey)
  const days = Array.from({ length: 7 }, (_, index) => addDays(start, index))
  const today = todayIst()
  const hours = gridHours()

  const allDayByDay = new Map<string, CalendarItem[]>()
  const timed: CalendarItem[] = []

  for (const item of items) {
    if (item.kind === 'event' && item.allDay) {
      const key = istDateKey(item.startsAt)
      if (days.includes(key)) {
        const bucket = allDayByDay.get(key) ?? []
        bucket.push(item)
        allDayByDay.set(key, bucket)
      }
      continue
    }
    timed.push(item)
  }

  const nowTop = minutesToPx(nowMinutes)

  return (
    <div className="overflow-x-auto rounded-sm border border-line bg-surface">
      <div
        className="grid min-w-[46rem]"
        style={{ gridTemplateColumns: '3rem repeat(7, minmax(0, 1fr))' }}
      >
        <div className="border-b border-line bg-paper/70" />

        {days.map((day) => {
          const isToday = day === today
          const allDay = allDayByDay.get(day) ?? []
          return (
            <div
              key={day}
              className={cn(
                'min-w-0 border-b border-l border-line bg-paper/70 px-1.5 py-2',
                isToday && 'bg-gold-50/80',
              )}
            >
              <p className="text-[10px] tracking-[0.12em] text-ink-400 uppercase">
                {weekdayShort(day)}
              </p>
              <p
                className={cn(
                  'tnum mt-0.5 font-display text-lg leading-none',
                  isToday ? 'text-gold-700' : 'text-ink',
                )}
              >
                {Number(day.slice(8, 10))}
              </p>

              {allDay.length > 0 ? (
                <div className="mt-1.5 space-y-0.5">
                  {allDay.map((item) => (
                    <Link
                      key={item.id}
                      href={item.href}
                      title={item.title}
                      className={cn(
                        'block truncate rounded-xs border px-1 py-0.5 text-[9px] leading-tight',
                        blockClass(item),
                      )}
                    >
                      {item.title}
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}

        <div className="relative border-b border-line" style={{ height: GRID_BODY_HEIGHT }}>
          {hours.map((hour, index) => (
            <div
              key={hour}
              className="absolute right-1.5 -translate-y-1/2 font-mono text-[10px] text-ink-400"
              style={{ top: index * HOUR_HEIGHT }}
            >
              {hourLabel(hour)}
            </div>
          ))}
        </div>

        {days.map((day) => {
          const positioned = positionItems(timed, day)
          const isToday = day === today

          return (
            <div
              key={day}
              className={cn(
                'relative border-b border-l border-line',
                isToday && 'bg-gold-50/30',
              )}
              style={{ height: GRID_BODY_HEIGHT }}
              aria-label={dayLabel(day)}
            >
              {hours.map((hour, index) => (
                <div
                  key={hour}
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-x-0 border-t border-line/70',
                    index === 0 && 'border-t-0',
                  )}
                  style={{ top: index * HOUR_HEIGHT }}
                />
              ))}

              {isToday && nowMinutes >= GRID_START_MINUTES && nowMinutes <= GRID_END_MINUTES ? (
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 z-20 border-t border-gold"
                  style={{ top: nowTop }}
                >
                  <span className="absolute -top-1 -left-1 size-2 rounded-full bg-gold" />
                </div>
              ) : null}

              {positioned.map(({ item, top, height, lane, lanes }) => {
                const width = 100 / lanes
                return (
                  <Link
                    key={`${item.kind}-${item.id}`}
                    href={item.href}
                    title={`${item.title} · ${istTime(item.startsAt)}`}
                    className={cn(
                      'absolute z-10 overflow-hidden rounded-xs border px-1 py-0.5 text-[10px] leading-tight transition-colors duration-150',
                      blockClass(item),
                    )}
                    style={{
                      top,
                      height,
                      left: `calc(${lane * width}% + 1px)`,
                      width: `calc(${width}% - 2px)`,
                    }}
                  >
                    {item.kind === 'meeting' ? (
                      <span className="block font-mono text-[8px] tracking-wide uppercase text-gold-700">
                        {CALENDAR_COPY.meetingTag}
                      </span>
                    ) : null}
                    <span className="block truncate font-medium">{item.title}</span>
                    <span className="tnum block truncate font-mono text-[9px] opacity-80">
                      {istTime(item.startsAt)}
                      {lanes <= 2 ? `–${istTime(itemEndsAt(item))}` : ''}
                    </span>
                  </Link>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
