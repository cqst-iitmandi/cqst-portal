import Link from 'next/link'
import { CalendarDays } from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import { cn } from '@/lib/utils'

import { groupByStartDay, itemWhenLabel } from './aggregate'
import { CALENDAR_COPY } from './copy'
import { dayLabel } from './format'
import { CALENDAR_SOURCE_STYLES, sourceLabel, sourceTag } from './sources'
import type { CalendarItem } from './types'

export interface AgendaListProps {
  items: ReadonlyArray<CalendarItem>
  /** First visible day; an item that began earlier is filed here. */
  fromKey: string
}

export function AgendaList({ items, fromKey }: AgendaListProps) {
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

  const groups = groupByStartDay(items, fromKey)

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
                const tag = sourceTag(item.source)

                return (
                  <li key={`${item.source}-${item.id}`}>
                    <Link
                      href={item.href}
                      className={cn(
                        'flex gap-3 border-l-2 px-4 py-3.5 transition-colors duration-150 hover:bg-paper/70',
                        CALENDAR_SOURCE_STYLES[item.source].rule,
                      )}
                    >
                      <div className="w-20 shrink-0">
                        <p className="tnum font-mono text-[11px] leading-5 text-ink">
                          {itemWhenLabel(item)}
                        </p>
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-stamp text-ink-500">
                            {tag ?? sourceLabel(item.source)}
                          </span>
                          <span className="truncate text-[13px] font-medium text-ink">
                            {item.title}
                          </span>
                          {item.private ? (
                            <span className="text-stamp text-gold-700">
                              Only you
                            </span>
                          ) : null}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-ink-400">
                          {item.detail ?? sourceLabel(item.source)}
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
