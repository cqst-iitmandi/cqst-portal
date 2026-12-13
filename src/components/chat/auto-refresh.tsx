'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'

/**
 * 20 s, not 6 s: the cursor request is one row, and a message that arrives
 * within a few seconds is still seen while the sender's own message appears
 * immediately through `router.refresh()` after submit.
 */
const POLL_INTERVAL_MS = 20_000

interface ChatCursorResponse {
  ok: boolean
  latest?: string | null
}

/**
 * Keeps an open channel current without re-rendering the server tree on a
 * timer.
 *
 * The old component called `router.refresh()` every 6 s while visible, so an
 * idle tab cost ~10 full RSC renders and ~80 queries a minute (audit 08 §16).
 * This asks `/api/chat/messages` for the newest message timestamp (one indexed
 * row), aborts an in-flight request on unmount, pauses while the tab is
 * hidden, and refreshes only when the cursor moves.
 *
 * `router.refresh()` keeps Client Component state, so a half-typed message
 * survives.
 */
export function ChatAutoRefresh({
  channelId,
  latestMessageAt,
}: {
  channelId: string
  /** Newest `created_at` rendered on the server, used as the first cursor. */
  latestMessageAt: string | null
}) {
  const router = useRouter()
  const cursor = useRef<string | null>(latestMessageAt)

  // A server refresh (own message, member change) moves the cursor forward, so
  // the next poll does not fire a second refresh for the message just painted.
  useEffect(() => {
    cursor.current = latestMessageAt
  }, [latestMessageAt])

  useEffect(() => {
    let cancelled = false
    let controller: AbortController | null = null

    async function check() {
      if (document.visibilityState !== 'visible') return

      controller?.abort()
      controller = new AbortController()

      try {
        const response = await fetch(
          `/api/chat/messages?channel=${encodeURIComponent(channelId)}`,
          {
            signal: controller.signal,
            cache: 'no-store',
            headers: { accept: 'application/json' },
          },
        )
        if (!response.ok) return

        const data = (await response.json()) as ChatCursorResponse
        if (cancelled || !data.ok) return

        const next = data.latest ?? null
        if (next === cursor.current) return

        cursor.current = next
        router.refresh()
      } catch {
        // Aborted or offline: keep the last painted state and try next tick.
      }
    }

    const timer = window.setInterval(() => void check(), POLL_INTERVAL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }

    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      controller?.abort()
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [channelId, router])

  return null
}
