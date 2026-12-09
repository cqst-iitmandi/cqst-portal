'use client'

import { useEffect } from 'react'

/**
 * Registers the service worker once per page load. Renders nothing.
 * Registration is deliberately silent: a failed registration must never surface
 * as an error to the user, it only means no offline shell or push.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!('serviceWorker' in navigator)) return
    if (process.env.NODE_ENV !== 'production') return

    navigator.serviceWorker.register('/sw.js').catch(() => {
      // No service worker: the app still works, it just loses offline and push.
    })
  }, [])

  return null
}
