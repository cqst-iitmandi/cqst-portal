'use client'

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Smartphone, X } from 'lucide-react'

/**
 * Written the first time the banner is displayed, and again when dismissed.
 * "Seen" rather than "dismissed": one appearance per browser is the contract,
 * so a reload never brings it back whether or not anyone clicked the cross.
 */
export const INSTALL_BANNER_STORAGE_KEY = 'cqst:install-banner-seen'

/** The subset of `Storage` the banner needs; injected so the logic is testable. */
export interface BannerStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * `seen` — already displayed in this browser; `unseen` — never displayed;
 * `unavailable` — storage is blocked (private mode, disabled cookies), so the
 * banner can only be shown once per visit and cannot remember anything.
 */
export type InstallBannerSeenState = 'seen' | 'unseen' | 'unavailable'

export interface InstallBannerEnvironment {
  standalone: boolean
  pathname?: string | null
  seen: InstallBannerSeenState
}

const listeners = new Set<() => void>()

/**
 * The storage answer for this visit, cached so writing the flag in an effect
 * does not immediately flip the snapshot and hide the banner mid-visit. It is
 * reset on a full reload, which is exactly when the stored flag must be read.
 */
let seenForVisit: InstallBannerSeenState | null = null

export function readInstallBannerSeenState(
  storage?: BannerStorage | null,
): InstallBannerSeenState {
  if (!storage) return 'unavailable'
  try {
    return storage.getItem(INSTALL_BANNER_STORAGE_KEY) === '1' ? 'seen' : 'unseen'
  } catch {
    return 'unavailable'
  }
}

/** Returns whether the flag was actually stored; blocked storage is not fatal. */
export function writeInstallBannerSeen(storage?: BannerStorage | null): boolean {
  if (!storage) return false
  try {
    storage.setItem(INSTALL_BANNER_STORAGE_KEY, '1')
    return true
  } catch {
    return false
  }
}

export function isInstallPage(pathname?: string | null): boolean {
  if (!pathname) return false
  return pathname === '/install' || pathname.startsWith('/install/')
}

export function shouldShowInstallBanner(environment: InstallBannerEnvironment): boolean {
  if (environment.seen === 'seen') return false
  if (environment.standalone) return false
  if (isInstallPage(environment.pathname)) return false
  return true
}

export function installBannerTitle(orgName?: string | null): string {
  const org = orgName?.trim()
  return org ? `Install the ${org} app` : 'Install the portal app'
}

function isStandalone(): boolean {
  try {
    if (typeof window === 'undefined') return false
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true
    const ios = navigator as Navigator & { standalone?: boolean }
    return ios.standalone === true
  } catch {
    return false
  }
}

/** `window.localStorage` itself can throw when storage is disabled. */
function browserStorage(): BannerStorage | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

function seenForThisVisit(): InstallBannerSeenState {
  if (seenForVisit === null) {
    seenForVisit = readInstallBannerSeenState(browserStorage())
  }
  return seenForVisit
}

/**
 * A quiet pointer to `/install`, shown once per browser.
 *
 * The portal runs over HTTP where the browser's install prompt never appears on
 * its own, so the instructions page is the only reliable route to a home-screen
 * app — but an undismissed banner on every page is noise. The first render that
 * actually shows it records `seen=1`, so the next load is clean; dismissing
 * records the same flag and ends this visit's banner early. The external store
 * keeps the installed state and the stored flag out of render, so nothing is
 * read during server rendering.
 */
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

function notifyListeners(): void {
  for (const notify of listeners) notify()
}

function getServerSnapshot(): boolean {
  return false
}

function dismissForGood(): void {
  writeInstallBannerSeen(browserStorage())
  seenForVisit = 'seen'
  notifyListeners()
}

export interface InstallBannerProps {
  /** Optional active org, so the copy can name it instead of saying "the portal". */
  orgName?: string | null
}

export function InstallBanner({ orgName }: InstallBannerProps) {
  const pathname = usePathname()

  const getSnapshot = useCallback(
    () =>
      shouldShowInstallBanner({
        standalone: isStandalone(),
        pathname,
        seen: seenForThisVisit(),
      }),
    [pathname],
  )

  const visible = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  useEffect(() => {
    if (!visible) return
    // First display, not dismissal, is what burns the one appearance. Writing
    // the flag without notifying leaves this visit's snapshot intact, so the
    // banner can be read before the next load hides it for good.
    writeInstallBannerSeen(browserStorage())
  }, [visible])

  if (!visible) return null

  return (
    <div className="mb-6 flex items-start gap-3 rounded-sm border border-line bg-surface px-4 py-3">
      <Smartphone
        aria-hidden="true"
        strokeWidth={1.5}
        className="mt-0.5 size-4 shrink-0 text-ink-300"
      />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{installBannerTitle(orgName)}</p>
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
