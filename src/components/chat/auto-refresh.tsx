'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

const REFRESH_INTERVAL_MS = 6_000

/**
 * Polls the server component tree so new messages appear without a manual reload.
 * `router.refresh()` keeps Client Component state, so a half-typed message
 * survives the refresh. Skipped while the tab is hidden to avoid pointless work.
 */
export function ChatAutoRefresh() {
  const router = useRouter()

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh()
    }, REFRESH_INTERVAL_MS)

    return () => window.clearInterval(timer)
  }, [router])

  return null
}
