import Link from 'next/link'
import { MapPin } from 'lucide-react'

import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { cn } from '@/lib/utils'

import { EVENT_STATUS_LABELS, eventKindLabel } from './copy'
import { timeRange } from './format'

/** The narrow shape the calendar list selects. */
export interface AgendaEvent {
  slug: string
  title: string
  kind: string
  starts_at: string
  ends_at: string | null
  all_day: boolean
  location: string | null
  status: string
}

export interface AgendaRowProps {
  event: AgendaEvent
  /** The last row in a day card draws no closing hairline. */
  last?: boolean
}

function statusStamp(status: string): StampVariant | null {
  if (status === 'draft') return 'neutral'
  if (status === 'scheduled') return 'info'
  if (status === 'cancelled') return 'rejected'
  return null
}

/**
 * One event in the agenda. The status stamp is the organiser's cue: a member
 * never sees a row that is not published, so `null` keeps the row quiet.
 */
export function AgendaRow({ event, last = false }: AgendaRowProps) {
  const stamp = statusStamp(event.status)
  const cancelled = event.status === 'cancelled'

  return (
    <div
      className={cn(
        'flex flex-col gap-1 px-5 py-4 sm:flex-row sm:gap-5',
        !last && 'border-b border-line',
      )}
    >
      <p className="tnum shrink-0 font-mono text-[11px] leading-5 text-ink-500 sm:w-24">
        {timeRange(event.starts_at, event.ends_at, event.all_day)}
      </p>

      <div className="min-w-0 flex-1">
        <Link
          href={`/calendar/${event.slug}`}
          className={cn(
            'rounded-xs text-[14px] leading-snug font-medium text-ink transition-colors duration-150 hover:text-ink-600 hover:underline hover:underline-offset-4',
            cancelled && 'text-ink-400 line-through',
          )}
        >
          {event.title}
        </Link>

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-400">
          <span>{eventKindLabel(event.kind)}</span>
          {event.location ? (
            <span className="inline-flex min-w-0 items-center gap-1">
              <MapPin aria-hidden="true" strokeWidth={1.75} className="size-3 shrink-0" />
              <span className="truncate">{event.location}</span>
            </span>
          ) : null}
        </div>
      </div>

      {stamp ? (
        <StatusStamp variant={stamp} className="self-start sm:mt-0.5">
          {EVENT_STATUS_LABELS[event.status] ?? event.status}
        </StatusStamp>
      ) : null}
    </div>
  )
}
