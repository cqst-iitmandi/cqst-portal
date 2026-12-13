import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { NOTIFICATIONS_COPY } from '@/components/notifications/copy'
import { DeliveryMetricsPanel } from '@/components/notifications/delivery-metrics'
import { NotificationList } from '@/components/notifications/notification-list'
import {
  NOTIFICATION_PAGE_SIZE,
  notificationListHref,
} from '@/components/notifications/paging'
import {
  getDeliveryMetrics,
  getUnreadNotificationCount,
  listNotifications,
  type NotificationFilter,
} from '@/server/actions/notifications'
import { requirePageAccess } from '@/server/auth/guard'
import {
  NOTIFICATION_CATEGORIES,
  PREFERENCE_CATEGORY_COPY,
} from '@/lib/notification-policy'
import { cn } from '@/lib/utils'

export const metadata: Metadata = { title: 'Notifications' }

const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  PREFERENCE_CATEGORY_COPY.map((entry) => [entry.key, entry.label]),
)

const FILTERS: readonly { key: NotificationFilter; label: string }[] = [
  { key: 'all', label: NOTIFICATIONS_COPY.filterAll },
  { key: 'unread', label: NOTIFICATIONS_COPY.filterUnread },
  ...NOTIFICATION_CATEGORIES.map((category) => ({
    key: category as NotificationFilter,
    label: CATEGORY_LABELS[category] ?? category,
  })),
]

function resolveFilter(value: string | string[] | undefined): NotificationFilter {
  const raw = Array.isArray(value) ? value[0] : value
  return FILTERS.some((filter) => filter.key === raw)
    ? (raw as NotificationFilter)
    : 'all'
}

/** A cursor is only accepted when it is a real timestamp. */
function resolveBefore(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw || Number.isNaN(Date.parse(raw))) return null
  return raw
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string | string[]; before?: string | string[] }>
}) {
  await requirePageAccess('/notifications')
  const params = await searchParams
  const filter = resolveFilter(params.filter)
  const before = resolveBefore(params.before)

  const [items, unreadCount, metrics] = await Promise.all([
    listNotifications({ filter, before }),
    getUnreadNotificationCount(),
    getDeliveryMetrics(),
  ])

  const olderHref =
    items.length >= NOTIFICATION_PAGE_SIZE
      ? notificationListHref({ filter, before: items[items.length - 1]?.created_at })
      : null

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{NOTIFICATIONS_COPY.eyebrow}</p>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="font-display text-3xl leading-tight text-ink">
            {NOTIFICATIONS_COPY.title}
          </h1>
          <Link
            href="/settings#notifications"
            className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
          >
            {NOTIFICATIONS_COPY.preferencesLink}
            <ArrowUpRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          </Link>
        </div>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {NOTIFICATIONS_COPY.intro}
        </p>
      </header>

      {metrics ? <DeliveryMetricsPanel metrics={metrics} /> : null}

      <nav aria-label="Filter notifications" className="flex flex-wrap gap-2">
        {FILTERS.map((entry) => {
          const active = entry.key === filter
          return (
            <Link
              key={entry.key}
              href={
                entry.key === 'all'
                  ? '/notifications'
                  : `/notifications?filter=${entry.key}`
              }
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex h-8 items-center rounded-xs border px-3 text-[12px] font-medium transition-colors duration-150',
                active
                  ? 'border-ink bg-ink text-paper'
                  : 'border-line bg-surface text-ink-500 hover:border-line-strong hover:text-ink',
              )}
            >
              {entry.label}
              {entry.key === 'unread' && unreadCount > 0 ? (
                <span className="ml-2 rounded-xs bg-gold px-1.5 py-0.5 font-mono text-[10px] leading-none text-ink-900">
                  {unreadCount}
                </span>
              ) : null}
            </Link>
          )
        })}
      </nav>

      <NotificationList
        items={items}
        filter={filter}
        unreadCount={unreadCount}
        olderHref={olderHref}
      />
    </div>
  )
}
