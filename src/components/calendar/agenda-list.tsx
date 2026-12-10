import Link from 'next/link'
import { CalendarDays } from 'lucide-react'

import { eventKindLabel } from '@/components/events/copy'
import { EmptyState } from '@/components/ui/empty-state'
import { cn } from '@/lib/utils'

import { CALENDAR_COPY } from './copy'
import { dayLabel, istDateKey, istTime } from './format'
import type { CalendarItem } from './types'
import { itemPlace } from './types'

export interface AgendaListProps {
  items: ReadonlyArray<CalendarItem>
}

interface DayGroup {
  key: string
  items: CalendarItem[]
}

function groupByDay(items: ReadonlyArray<CalendarItem>): DayGroup[] {
  const groups: DayGroup[] = []

  for (const item of items) {
    const key = istDateKey(item.startsAt)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(item)
    else groups.push({ key, items: [item] })
  }

  return groups
}

function labelOf(item: CalendarItem): string {
  if (item.kind === 'meeting') return CALENDAR_COPY.meetingTag
  return eventKindLabel(item.eventKind)
}

export function AgendaList({ items }: AgendaListProps) {
  if (items.length === 0) {
    return (
      <div className="overflow-hidden rounded-sm border border-line bg-surface">
        <EmptyState
          icon={<CalendarDays aria-hidden="true" className="size-4" />}
          title={CALENDAR_COPY.emptyTitle}
          description={CALENDAR_COPY.emptyDescription}
        />
      </div>
    )
  }

  const groups = groupByDay(items)

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`agenda-${group.key}`}>
          <h2
            id={`agenda-${group.key}`}
            className="text-stamp font-normal text-gold-700"
          >
            {dayLabel(group.key)}
          </h2>

          <div className="mt-2 overflow-hidden rounded-sm border border-line bg-surface">
            <ul className="divide-y divide-line">
              {group.items.map((item) => {
                const meeting = item.kind === 'meeting'
                const place = itemPlace(item)

                return (
                  <li key={`${item.kind}-${item.id}`}>
                    <Link
                      href={item.href}
                      className={cn(
                        'flex gap-3 border-l-2 px-4 py-3.5 transition-colors duration-150 hover:bg-paper/70',
                        meeting
                          ? 'border-l-gold'
                          : 'border-l-ink',
                      )}
                    >
                      <div className="w-12 shrink-0">
                        <p className="tnum font-mono text-[11px] leading-5 text-ink">
                          {item.kind === 'event' && item.allDay
                            ? 'All day'
                            : istTime(item.startsAt)}
                        </p>
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          {meeting ? (
                            <span className="text-stamp text-gold-700">
                              {CALENDAR_COPY.meetingTag}
                            </span>
                          ) : null}
                          <span className="truncate text-[13px] font-medium text-ink">
                            {item.title}
                          </span>
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-ink-400">
                          {labelOf(item)}
                          {place ? ` · ${place}` : ''}
                        </p>
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>
      ))}
    </div>
  )
}
