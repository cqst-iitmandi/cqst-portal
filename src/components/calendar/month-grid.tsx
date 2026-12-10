import Link from 'next/link'

import { cn } from '@/lib/utils'

import { CALENDAR_COPY } from './copy'
import {
  WEEKDAY_LABELS,
  dayLabel,
  istDateKey,
  istTime,
  type MonthDay,
} from './format'
import type { CalendarItem } from './types'

export interface MonthGridProps {
  weeks: ReadonlyArray<ReadonlyArray<MonthDay>>
  itemsByDay: ReadonlyMap<string, ReadonlyArray<CalendarItem>>
  /** `/calendar?view=week&date=…` — built by the page so one helper drives it. */
  weekHref: (dayKey: string) => string
}

const MAX_ITEMS = 2
const MAX_DOTS = 4

function blockClass(item: CalendarItem): string {
  return item.kind === 'event'
    ? 'bg-ink text-paper hover:bg-ink-700'
    : 'border border-gold bg-gold-50 text-ink hover:border-gold-600'
}

export function MonthGrid({ weeks, itemsByDay, weekHref }: MonthGridProps) {
  return (
    <div className="overflow-hidden rounded-sm border border-line bg-surface">
      <div className="grid grid-cols-7 border-b border-line bg-paper/70">
        {WEEKDAY_LABELS.map((label) => (
          <div
            key={label}
            className="px-1.5 py-2 text-center text-[10px] font-medium tracking-[0.12em] text-ink-400 uppercase"
          >
            <span className="hidden sm:inline">{label}</span>
            <span className="sm:hidden">{label.slice(0, 1)}</span>
          </div>
        ))}
      </div>

      <div>
        {weeks.map((week, weekIndex) => (
          <div key={week[0]?.key ?? weekIndex} className="grid grid-cols-7">
            {week.map((day) => {
              const items = itemsByDay.get(day.key) ?? []
              const shown = items.slice(0, MAX_ITEMS)
              const more = items.length - shown.length

              return (
                <div
                  key={day.key}
                  className={cn(
                    'relative min-h-20 border-r border-b border-line p-1 last:border-r-0 sm:min-h-28 sm:p-1.5',
                    !day.inMonth && 'bg-paper/60',
                    day.isToday && 'bg-gold-50/70',
                  )}
                >
                  <div className="flex items-start justify-between gap-1">
                    <Link
                      href={weekHref(day.key)}
                      aria-label={`Open the week of ${dayLabel(day.key)}`}
                      className={cn(
                        'tnum inline-flex size-5 items-center justify-center rounded-full font-mono text-[11px] transition-colors duration-150 sm:size-6 sm:text-[12px]',
                        day.isToday
                          ? 'bg-ink font-semibold text-paper'
                          : day.inMonth
                            ? 'text-ink hover:bg-ink-50'
                            : 'text-ink-300 hover:bg-ink-50',
                      )}
                    >
                      {day.day}
                    </Link>
                  </div>

                  {/* Phones get dots: a title in a 52px column is unreadable. */}
                  <div className="mt-1 flex flex-wrap gap-0.5 sm:hidden">
                    {items.slice(0, MAX_DOTS).map((item) => (
                      <Link
                        key={`${item.kind}-${item.id}`}
                        href={item.href}
                        aria-label={`${item.kind === 'meeting' ? CALENDAR_COPY.meetingTag : 'Event'}: ${item.title}`}
                        className={cn(
                          'size-2 rounded-full',
                          item.kind === 'event' ? 'bg-ink' : 'border border-gold bg-gold',
                        )}
                      />
                    ))}
                    {items.length === 0 ? (
                      <span className="text-[9px] text-ink-300">—</span>
                    ) : null}
                  </div>

                  <div className="mt-1 hidden space-y-0.5 sm:block">
                    {shown.map((item) => (
                      <Link
                        key={`${item.kind}-${item.id}`}
                        href={item.href}
                        title={item.title}
                        className={cn(
                          'block truncate rounded-xs px-1 py-0.5 text-[10px] leading-tight transition-colors duration-150',
                          blockClass(item),
                        )}
                      >
                        {item.kind === 'meeting' ? (
                          <span className="mr-1 font-mono text-[8px] tracking-wide uppercase text-gold-700">
                            {CALENDAR_COPY.meetingTag}
                          </span>
                        ) : null}
                        <span className="tnum mr-1 font-mono text-[9px] opacity-80">
                          {istTime(item.startsAt)}
                        </span>
                        {item.title}
                      </Link>
                    ))}

                    {more > 0 ? (
                      <Link
                        href={weekHref(day.key)}
                        className="block rounded-xs px-1 text-[10px] text-ink-500 hover:text-ink hover:underline hover:underline-offset-2"
                      >
                        +{more} more
                      </Link>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Groups normalised items into IST day buckets. */
export function groupItemsByDay(
  items: ReadonlyArray<CalendarItem>,
): Map<string, CalendarItem[]> {
  const groups = new Map<string, CalendarItem[]>()

  for (const item of items) {
    const key = istDateKey(item.startsAt)
    const bucket = groups.get(key)
    if (bucket) bucket.push(item)
    else groups.set(key, [item])
  }

  for (const bucket of groups.values()) {
    bucket.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  }

  return groups
}
