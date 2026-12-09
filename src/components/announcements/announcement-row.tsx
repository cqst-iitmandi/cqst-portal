import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { StatusStamp } from '@/components/ui/stamp'
import { cn } from '@/lib/utils'

import { announcementKindLabel } from './copy'
import { announcementDate, excerptOf } from './format'

export interface AnnouncementSummary {
  id: string
  title: string
  body_md: string
  kind: string
  pinned: boolean
  published_at: string | null
}

export interface AnnouncementRowProps {
  item: AnnouncementSummary
  author: string
  last?: boolean
}

/** One published announcement in the list. Pin, kind, date and author in one line. */
export function AnnouncementRow({ item, author, last = false }: AnnouncementRowProps) {
  return (
    <div
      className={cn(
        'group flex items-start gap-4 px-5 py-4',
        !last && 'border-b border-line',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {item.pinned ? <StatusStamp variant="pending">Pinned</StatusStamp> : null}
          <Link
            href={`/announcements/${item.id}`}
            className="rounded-xs text-[14px] leading-snug font-medium text-ink transition-colors duration-150 hover:text-ink-600 hover:underline hover:underline-offset-4"
          >
            {item.title}
          </Link>
        </div>

        <p className="mt-1 text-[11px] text-ink-400">
          {announcementKindLabel(item.kind)} · {announcementDate(item.published_at)} ·{' '}
          {author}
        </p>

        <p className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-ink-500">
          {excerptOf(item.body_md)}
        </p>
      </div>

      <ArrowRight
        aria-hidden="true"
        strokeWidth={1.75}
        className="mt-1 size-4 shrink-0 text-ink-200 transition-colors duration-150 group-hover:text-ink-400"
      />
    </div>
  )
}
