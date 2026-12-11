'use client'

import { useSyncExternalStore } from 'react'
import Link from 'next/link'
import { Smartphone, X } from 'lucide-react'

const DISMISS_KEY = 'cqst:install-banner-dismissed'
const listeners = new Set<() => void>()

function isStandalone(): boolean {
  if (window.matchMedia('(display-mode: standalone)').matches) return true
  const ios = navigator as Navigator & { standalone?: boolean }
  return ios.standalone === true
}

function isDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * A quiet, dismissible pointer to `/install`.
 *
 * It is shown on authenticated pages until dismissed, because the portal runs
 * over HTTP where the browser's install prompt never appears on its own: the
 * instructions page is the only reliable route to a home-screen app. The
 * external store keeps the installed state and the stored dismissal out of
 * render, so nothing is read during server rendering.
 */
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

function getSnapshot(): boolean {
  return !isStandalone() && !isDismissed()
}

function getServerSnapshot(): boolean {
  return false
}

function dismissForGood(): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, '1')
  } catch {
    // Storage may be unavailable; hiding for this visit is enough.
  }
  for (const notify of listeners) notify()
}

export function InstallBanner() {
  const visible = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  if (!visible) return null

  return (
    <div className="mb-6 flex items-start gap-3 rounded-sm border border-line bg-surface px-4 py-3">
      <Smartphone
        aria-hidden="true"
        strokeWidth={1.5}
        className="mt-0.5 size-4 shrink-0 text-ink-300"
      />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">Install the CQST Portal</p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-ink-500">
          Add it to your home screen so it opens full-screen. On Android use Chrome&rsquo;s
          menu &rarr; <span className="text-ink">Add to Home screen</span>; on iPhone use
          Share &rarr; <span className="text-ink">Add to Home Screen</span>.
        </p>
        <Link
          href="/install"
          className="mt-1 inline-block rounded-xs text-[12px] font-medium text-gold-700 underline underline-offset-4 hover:text-gold-600"
        >
          See the installation steps
        </Link>
      </div>
      <button
        type="button"
        onClick={dismissForGood}
        aria-label="Dismiss the install hint"
        className="shrink-0 rounded-xs p-1 text-ink-300 transition-colors hover:bg-paper hover:text-ink"
      >
        <X aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
      </button>
    </div>
  )
}
