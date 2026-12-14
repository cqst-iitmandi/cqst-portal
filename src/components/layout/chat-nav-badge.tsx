'use client'

import { useEffect, useState } from 'react'

import { unreadBadgeText } from '@/lib/chat/unread'
import { cn } from '@/lib/utils'

/**
 * The Chat nav badge (docs/CHAT_TEAMS_REWRITE.md §7).
 *
 * The layout renders the authoritative total on the server, so the badge is
 * correct on first paint. The client keeps it fresh from
 * `GET /api/chat/unread`, which answers `304` against an `ETag` when nothing
 * changed — the same contract as the topbar bell, so an idle tab costs one
 * conditional request and never a Server Action.
 *
 *   - visible tab, count waiting: one read a minute;
 *   - zero, or the tab hidden: nothing is fetched, and the poll backs off to
 *     five minutes so an idle rail does not generate traffic;
 *   - `visibilitychange` and window `focus` read immediately, because that is
 *     the moment the number is about to be looked at.
 */

/** Where the badge reads the total. Same-origin, authenticated by cookie. */
export const CHAT_UNREAD_PATH = '/api/chat/unread'

/** One minute while something is waiting: the count is worth being fresh. */
export const CHAT_UNREAD_ACTIVE_MS = 60_000

/** Five minutes at zero. An empty badge does not need a per-minute round trip. */
export const CHAT_UNREAD_IDLE_MS = 300_000

/** Delay before the next poll for a known (or still unknown) count. */
export function nextChatUnreadPollDelayMs(count: number | null): number {
  if (count !== null && Number.isFinite(count) && count <= 0) return CHAT_UNREAD_IDLE_MS
  return CHAT_UNREAD_ACTIVE_MS
}

/**
 * The count from an API body, or `null` when the payload is not the shape this
 * client expects. A badge must never show `NaN`, a negative number or a count
 * borrowed from an error envelope.
 */
export function readChatUnreadPayload(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const record = value as { ok?: unknown; count?: unknown }
  if (record.ok !== true) return null
  if (typeof record.count !== 'number' || !Number.isFinite(record.count)) return null
  if (record.count < 0) return null

  return Math.trunc(record.count)
}

export function ChatNavBadge({
  initialCount,
  className,
}: {
  /** The layout's server-rendered total; omitted when the read failed. */
  initialCount?: number
  className?: string
}) {
  const [count, setCount] = useState<number | null>(
    typeof initialCount === 'number' ? initialCount : null,
  )

  // A layout refresh is the authoritative value. Adjust during render rather
  // than in an effect: React supports this prop-change pattern and it avoids a
  // cascading render pass.
  const [renderedInitial, setRenderedInitial] = useState(initialCount)
  if (renderedInitial !== initialCount) {
    setRenderedInitial(initialCount)
    if (typeof initialCount === 'number') setCount(initialCount)
  }

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined

    const visible = () => document.visibilityState === 'visible'

    async function read(): Promise<void> {
      // A hidden tab has nothing to show and should not ask. The next
      // `visibilitychange` or `focus` reads immediately.
      if (!visible()) return

      try {
        const response = await fetch(CHAT_UNREAD_PATH, {
          // Let the browser revalidate against the ETag; a 304 is a cheap no-op
          // and leaves the stored body valid.
          cache: 'no-cache',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
        })

        // 401/503 leave the last known value alone rather than flashing zero.
        if (!response.ok) return

        const next = readChatUnreadPayload(await response.json())
        if (!cancelled && next !== null && next !== count) setCount(next)
      } catch {
        // Offline or a proxy hiccup: keep the last known value and retry.
      }
    }

    // A one-shot timer per tick, re-armed after every attempt so the chain
    // survives a tick that fired while the tab was hidden.
    function schedule(): void {
      if (cancelled) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void read().finally(schedule)
      }, nextChatUnreadPollDelayMs(count))
    }

    // A client-only mount reads once straight away; a server-rendered count
    // waits for the first poll instead of duplicating the layout's read.
    if (count === null) void read()
    schedule()

    const onVisibilityChange = () => {
      if (visible()) void read()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onVisibilityChange)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onVisibilityChange)
    }
  }, [count])

  // Unknown (still loading or the read failed) and zero both render nothing:
  // an empty badge never claims a waiting message.
  if (count === null) return null

  const text = unreadBadgeText(count)
  if (!text) return null

  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'ml-auto inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-danger px-1 font-mono text-[10px] leading-none text-paper tnum',
          className,
        )}
      >
        {text}
      </span>
      {/* The link's accessible name becomes "Chat, 3 unread messages"; the
          visual badge alone would be silent to a screen reader. */}
      <span className="sr-only">
        {count > 99
          ? ', more than 99 unread messages'
          : `, ${count} unread ${count === 1 ? 'message' : 'messages'}`}
      </span>
    </>
  )
}
