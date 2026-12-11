'use client'

import { useEffect } from 'react'

/**
 * Registers the service worker once per page load. Renders nothing.
 *
 * The portal is served over plain HTTP on the centre LAN, where browsers refuse
 * service-worker registration because it is not a secure context. Registering
 * anyway only produces a failed-promise warning in the console, so the check is
 * explicit: over HTTP the app runs normally and loses only the offline shell
 * and push. Registration is otherwise silent; a failure must never surface.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!window.isSecureContext) return
    if (!('serviceWorker' in navigator)) return
    if (process.env.NODE_ENV !== 'production') return

    navigator.serviceWorker.register('/sw.js').catch(() => {
      // No service worker: the app still works, it just loses offline and push.
    })
  }, [])

  return null
}
