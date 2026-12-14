'use client'

import { useEffect } from 'react'

/**
 * Reload a tab whose HTML was served by an older deployment.
 *
 * Next.js Server Action IDs are build-specific. A form left open across a
 * deploy submits an ID the new server does not know and the browser reports a
 * connection error. This watcher compares the build ID embedded in the page
 * with the current server and reloads once, before the user submits.
 */
export function DeploymentWatcher({ buildId }: { buildId: string }) {
  useEffect(() => {
    if (!buildId) return
    let cancelled = false

    async function check() {
      try {
        const response = await fetch('/api/version', { cache: 'no-store' })
        if (!response.ok) return
        const data = (await response.json()) as { buildId?: string }
        if (!cancelled && data.buildId && data.buildId !== buildId) {
          window.location.reload()
        }
      } catch {
        // Offline or a transient network failure; try again on the next tick.
      }
    }

    void check()
    const timer = window.setInterval(check, 60_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [buildId])

  return null
}
