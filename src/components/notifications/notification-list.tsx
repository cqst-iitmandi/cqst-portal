'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, MailOpen } from 'lucide-react'

import { NOTIFICATIONS_COPY } from '@/components/notifications/copy'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { cn } from '@/lib/utils'
import {
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationListItem,
} from '@/server/actions/notifications'

const CATEGORY_LABELS: Record<string, string> = {
  approval: 'Approval',
  decision: 'Decision',
  booking: 'Booking',
  meeting: 'Meeting',
  task: 'Task',
  announcement: 'Announcement',
  security: 'Security',
  system: 'System',
  general: 'Portal',
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

function displayDate(value: string): string {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : DATE_FORMAT.format(parsed)
}

export interface NotificationListProps {
  items: readonly NotificationListItem[]
  filter: string
  /** Unread count across all categories, for the "mark all" control. */
  unreadCount: number
  /** Keyset link for the next page, or null on the last page. */
  olderHref?: string | null
}

export function NotificationList({
  items,
  filter,
  unreadCount,
  olderHref,
}: NotificationListProps) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unread, setUnread] = useState(unreadCount)

  // A router.refresh (or a new filter) brings a fresh server count. Adjust the
  // state during render instead of in an effect: React re-renders immediately
  // and there is no cascading effect pass.
  const [renderedCount, setRenderedCount] = useState(unreadCount)
  if (renderedCount !== unreadCount) {
    setRenderedCount(unreadCount)
    setUnread(unreadCount)
  }

  function announce(next: number) {
    setUnread(next)
    window.dispatchEvent(
      new CustomEvent('cqst:notifications-changed', { detail: { count: next } }),
    )
  }

  async function onMarkRead(id: string) {
    setBusyId(id)
    setError(null)
    try {
      const result = await markNotificationRead({ id })
      if (!result.ok) setError(result.message)
      else {
        announce(Math.max(0, unread - 1))
        router.refresh()
      }
    } finally {
      setBusyId(null)
    }
  }

  async function onMarkAll() {
    setMarkingAll(true)
    setError(null)
    try {
      const result = await markAllNotificationsRead()
      if (!result.ok) setError(result.message)
      else {
        announce(0)
        router.refresh()
      }
    } finally {
      setMarkingAll(false)
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] text-ink-400">
          {NOTIFICATIONS_COPY.shown(items.length, filter === 'unread')}
        </p>

        {unread > 0 ? (
          <button
            type="button"
            onClick={onMarkAll}
            disabled={markingAll}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Check aria-hidden="true" className="size-3.5" />
            {NOTIFICATIONS_COPY.markAllRead}
          </button>
        ) : null}
      </div>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="rounded-sm border border-line bg-surface">
          <EmptyState
            icon={<MailOpen aria-hidden="true" className="size-5" />}
            title={NOTIFICATIONS_COPY.emptyTitle}
            description={NOTIFICATIONS_COPY.emptyDescription}
          />
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-sm border border-line bg-surface">
          {items.map((item) => {
            const unread = item.read_at === null
            return (
              <li
                key={item.id}
                className={cn('px-4 py-4 sm:px-5', unread && 'bg-gold-50/30')}
              >
                <div className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      unread ? 'bg-gold' : 'bg-line',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <p className="text-[14px] leading-snug font-medium text-ink">
                        {item.title}
                      </p>
                      <span className="text-stamp text-ink-300">
                        {CATEGORY_LABELS[item.category] ?? CATEGORY_LABELS.system}
                      </span>
                      {unread ? (
                        <span className="text-stamp text-gold-700">
                          {NOTIFICATIONS_COPY.unread}
                        </span>
                      ) : null}
                    </div>

                    {item.body ? (
                      <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-500">
                        {item.body}
                      </p>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                      <span className="font-mono text-[11px] text-ink-400">
                        {displayDate(item.created_at)}
                      </span>

                      {item.deep_link ? (
                        <Link
                          href={item.deep_link}
                          className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 underline decoration-line underline-offset-4 transition-colors hover:text-ink"
                        >
                          {NOTIFICATIONS_COPY.openRecord}
                        </Link>
                      ) : null}

                      {unread ? (
                        <button
                          type="button"
                          onClick={() => onMarkRead(item.id)}
                          disabled={busyId === item.id}
                          className="rounded-xs text-[12px] font-medium text-ink-400 transition-colors hover:text-ink disabled:opacity-50"
                        >
                          {NOTIFICATIONS_COPY.markRead}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {items.length > 0 && olderHref ? (
        <div className="flex justify-center pt-1">
          <Link
            href={olderHref}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            rel="prev"
          >
            {NOTIFICATIONS_COPY.loadOlder}
          </Link>
        </div>
      ) : null}
    </section>
  )
}
