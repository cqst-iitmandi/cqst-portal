'use client'

import { useEffect, useState } from 'react'
import { Bell, BellOff, Check } from 'lucide-react'

import { cn } from '@/lib/utils'

type PermissionState = 'unsupported' | 'default' | 'granted' | 'denied' | 'ios-install'

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const normalised = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(normalised)
  const output = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i)
  return output
}

/**
 * Registers the service worker and offers push notifications.
 *
 * It never asks for permission on page load — browsers penalise that and users
 * ignore it. The prompt only appears when the person presses the button.
 *
 * iOS exposes push only to an installed PWA (16.4+), so Safari-in-a-tab gets an
 * explicit instruction instead of a button that cannot work.
 */
export function PushOptIn({ className }: { className?: string }) {
  const [state, setState] = useState<PermissionState>('default')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function detect() {
      // Yield first: React 19 forbids synchronous setState inside an effect.
      await Promise.resolve()
      if (cancelled || typeof window === 'undefined') return

      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent)
        const standalone =
          window.matchMedia('(display-mode: standalone)').matches ||
          (navigator as unknown as { standalone?: boolean }).standalone === true
        setState(isIos && !standalone ? 'ios-install' : 'unsupported')
        return
      }

      setState(Notification.permission as PermissionState)

      try {
        const registration = await navigator.serviceWorker.register('/sw.js')
        const existing = await registration.pushManager.getSubscription()
        if (!cancelled && existing) setDone(true)
      } catch {
        if (!cancelled) setState('unsupported')
      }
    }

    void detect()
    return () => {
      cancelled = true
    }
  }, [])

  async function enable() {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
    if (!publicKey) return

    setBusy(true)
    try {
      const permission = await Notification.requestPermission()
      setState(permission as PermissionState)
      if (permission !== 'granted') return

      const registration = await navigator.serviceWorker.ready
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
        }))

      const response = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription.toJSON()),
      })

      if (response.ok) setDone(true)
    } finally {
      setBusy(false)
    }
  }

  if (state === 'unsupported') return null

  if (done) {
    return (
      <p
        className={cn(
          'inline-flex items-center gap-1.5 rounded-xs border border-success/40 bg-success-soft/50 px-2.5 py-1.5 text-[11px] text-success',
          className,
        )}
      >
        <Check aria-hidden="true" strokeWidth={2} className="size-3" />
        Notifications on this device
      </p>
    )
  }

  if (state === 'ios-install') {
    return (
      <p
        className={cn(
          'rounded-xs border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-ink-500',
          className,
        )}
      >
        On iPhone, add the portal to your Home Screen first — iOS only allows
        notifications for installed apps.
      </p>
    )
  }

  if (state === 'denied') {
    return (
      <p
        className={cn(
          'inline-flex items-center gap-1.5 text-[11px] text-ink-400',
          className,
        )}
      >
        <BellOff aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        Notifications blocked in browser settings
      </p>
    )
  }

  return (
    <button
      type="button"
      onClick={enable}
      disabled={busy}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-xs border border-line bg-surface px-2.5 py-1.5 text-[11px] font-medium text-ink-500 transition-colors duration-150 hover:border-line-strong hover:text-ink disabled:opacity-60',
        className,
      )}
    >
      <Bell aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
      {busy ? 'Enabling…' : 'Enable notifications'}
    </button>
  )
}
