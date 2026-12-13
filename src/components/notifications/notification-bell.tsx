'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Bell } from 'lucide-react'

import { NotificationBellBadge } from '@/components/notifications/badge'
import {
  UNREAD_COUNT_PATH,
  nextUnreadPollDelayMs,
  readUnreadCountPayload,
} from '@/lib/notification-bell'
import { unreadBellLabel } from '@/lib/notification-policy'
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
 *   - `GET /api/notifications/count` is polled while the document is visible,
 *     and it answers `304` against an `ETag` when nothing changed (audit 08
 *     §15). It backs off to five minutes while the count is zero;
 *   - nothing is fetched while the tab is hidden or after the tab is closed,
 *     and there is no navigation-triggered fetch: the layout's count already
 *     arrives with the RSC payload.
 *
 * There is no hardcoded number anywhere: every value comes from
 * `GET /api/notifications/count` or the layout query.
 */
export function NotificationBell({
  initialCount,
  className,
}: {
  initialCount?: number
  className?: string
}) {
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

  // The count is a dependency, not a ref: a new value re-runs the effect with
  // the right back-off, and there is no render-time ref access to reason about.
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined

    const visible = () => document.visibilityState === 'visible'

    async function read(): Promise<void> {
      // A hidden tab has nothing to show and should not ask. The next
      // `visibilitychange` reads immediately.
      if (!visible()) return

      try {
        const response = await fetch(UNREAD_COUNT_PATH, {
          // Let the browser revalidate against the ETag; a 304 is a cheap no-op
          // and leaves the stored body valid.
          cache: 'no-cache',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
        })

        if (!response.ok) return

        const next = readUnreadCountPayload(await response.json())
        if (!cancelled && next !== null && next !== count) setCount(next)
      } catch {
        // Offline or a proxy hiccup: keep the last known value rather than
        // flashing zero, and retry on the next tick.
      }
    }

    // A one-shot timer per tick, re-armed after every attempt so the poll chain
    // survives a tick that fired while the tab was hidden. A new count restarts
    // the chain through the effect's dependency.
    function schedule(): void {
      if (cancelled) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void read().finally(schedule)
      }, nextUnreadPollDelayMs(count))
    }

    // A client-only mount (no server count) reads once straight away; a
    // server-rendered count waits for the first poll instead of duplicating the
    // layout's query on load.
    if (count === null) void read()
    schedule()

    const onVisibilityChange = () => {
      if (visible()) void read()
    }

    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<UnreadChangeDetail>).detail
      if (typeof detail?.count === 'number') {
        setCount(Math.max(0, Math.trunc(detail.count)))
      } else {
        void read()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('cqst:notifications-changed', onChanged)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('cqst:notifications-changed', onChanged)
    }
  }, [count])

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
