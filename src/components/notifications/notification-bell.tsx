'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Bell } from 'lucide-react'

import { NotificationBellBadge } from '@/components/notifications/badge'
import { unreadBellLabel } from '@/lib/notification-policy'
import { getUnreadNotificationCount } from '@/server/actions/notifications'
import { cn } from '@/lib/utils'

interface UnreadChangeDetail {
  count?: number
}

/**
 * The topbar bell.
 *
 * The authoritative count is rendered by the layout on the server and passed
 * in, so the badge is correct on first paint. The client keeps it fresh:
 *
 *   - the notification list dispatches `cqst:notifications-changed` with the
 *     new count after a mark-read (instant, no request);
 *   - a navigation or a tab that becomes visible refetches the real count;
 *   - a one-minute poll catches events written by a job while the page is open.
 *
 * There is no hardcoded number anywhere: every value comes from
 * `getUnreadNotificationCount()` / the layout query.
 */
export function NotificationBell({
  initialCount,
  className,
}: {
  initialCount?: number
  className?: string
}) {
  const pathname = usePathname()
  const [count, setCount] = useState<number | null>(
    typeof initialCount === 'number' ? initialCount : null,
  )

  // A layout refresh (router.refresh after mark-read) is the authoritative
  // value. Adjust during render rather than in an effect: React supports this
  // prop-change pattern and it avoids a cascading render pass.
  const [renderedInitial, setRenderedInitial] = useState(initialCount)
  if (renderedInitial !== initialCount) {
    setRenderedInitial(initialCount)
    if (typeof initialCount === 'number') setCount(initialCount)
  }

  useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        const next = await getUnreadNotificationCount()
        if (!cancelled) setCount(next)
      } catch {
        // Keep the last known value rather than flashing zero.
      }
    }

    // The server-rendered count paints immediately; this reconciles it with a
    // direct read (and covers a client-only mount).
    void load()

    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<UnreadChangeDetail>).detail
      if (typeof detail?.count === 'number') {
        setCount(Math.max(0, Math.trunc(detail.count)))
      } else {
        void load()
      }
    }

    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('cqst:notifications-changed', onChanged)
    const timer = window.setInterval(() => void load(), 60_000)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('cqst:notifications-changed', onChanged)
      window.clearInterval(timer)
    }
  }, [pathname])

  const unread = count ?? 0
  const label = unreadBellLabel(unread)

  return (
    <Link
      href="/notifications"
      aria-label={label}
      title={label}
      className={cn(
        'relative inline-flex size-9 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink',
        className,
      )}
    >
      <Bell aria-hidden="true" strokeWidth={1.75} className="size-4" />
      {count !== null ? <NotificationBellBadge count={count} /> : null}
    </Link>
  )
}
