'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { RealtimeChannel } from '@supabase/supabase-js'

import { createClient } from '@/lib/supabase/client'

/**
 * One refresh for a burst of changes, not one per row. A reaction toggled four
 * times, or a server action that touches a message and its root, should paint
 * once. 400 ms is below the point a person notices, above a double click.
 */
const REFRESH_DEBOUNCE_MS = 400

/** Presence is re-tracked while visible so a missed socket heals within 30 s. */
const PRESENCE_HEARTBEAT_MS = 30_000

/** At most one typing broadcast every 2 s per client (PLAN §2: presence is ephemeral). */
const TYPING_BROADCAST_MS = 2_000

/** A typing indicator disappears 4 s after the last keystroke broadcast. */
const TYPING_CLEAR_MS = 4_000

interface PresenceMeta {
  userId: string
  name: string
  at: string
}

interface TypingSignal {
  userId: string
  channelId: string
}

export interface UseChatRealtimeOptions {
  /** The org whose `chat:<orgId>` presence channel this client joins. */
  orgId: string
  /** The open conversation, or `null` on the sidebar-only shell. */
  channelId: string | null
  userId: string
  /** Display name tracked in presence (never a message body or email). */
  name: string
}

export interface ChatRealtime {
  /** Everyone currently tracked on `chat:<orgId>`, including the caller. */
  onlineUserIds: ReadonlySet<string>
  /** People typing in the open channel. Always excludes the caller. */
  typingUserIds: ReadonlySet<string>
  /** Call on each keystroke in `channelId`; throttled to one broadcast per 2 s. */
  setTyping: (channelId: string) => void
}

/** Shared empty value so an idle channel keeps a stable state identity. */
const NO_TYPING: ReadonlySet<string> = new Set<string>()

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) {
    if (!b.has(id)) return false
  }
  return true
}

/**
 * Narrow an untrusted broadcast payload. The realtime client hands us `any`, and
 * anything else on the org channel must not crash the presence handler.
 */
function readTypingSignal(payload: unknown): TypingSignal | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  if (typeof record.userId !== 'string' || typeof record.channelId !== 'string') {
    return null
  }
  return { userId: record.userId, channelId: record.channelId }
}

/**
 * Live chat plumbing: table changes, presence and typing.
 *
 * Changes never mutate the message list locally. Every row insert/update/delete
 * only schedules a debounced `router.refresh()`, so the query, the RLS filter and
 * the grouping stay in the server component that already owns them — one place
 * to be right about what a person may see. Realtime is a hint to re-read, not a
 * second source of truth.
 *
 * Two channels are used:
 *
 * - `chat-db:<channelId>` — `postgres_changes` on the open channel, its
 *   reactions, pins and members. Messages, pins and memberships carry
 *   `channel_id` and are filtered server-side; a reaction row does not, so it is
 *   received for any message the caller can see and coalesced by the debounce.
 * - `chat:<orgId>` — the org-wide presence/broadcast channel. Payloads hold
 *   `{ userId, name, at }` and never a message body.
 *
 * There is no polling: a hidden tab drops its sockets and reconnects on
 * `visibilitychange`, and the debounce timer is cleared on unmount.
 */
export function useChatRealtime({
  orgId,
  channelId,
  userId,
  name,
}: UseChatRealtimeOptions): ChatRealtime {
  const router = useRouter()

  const [onlineUserIds, setOnlineUserIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  )
  /**
   * Typing is keyed by channel, so switching conversations needs no state reset
   * in an effect: the next render simply reads the other set.
   */
  const [typingByChannel, setTypingByChannel] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map())

  const refreshTimer = useRef<number | null>(null)
  const presenceChannel = useRef<RealtimeChannel | null>(null)
  const peerTypingTimers = useRef(new Map<string, number>())
  const ownTypingTimer = useRef<number | null>(null)
  const lastTypingBroadcastAt = useRef(0)
  const activeChannelId = useRef<string | null>(channelId)

  /** Collapse a burst of realtime events into one server render. */
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current !== null) return
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null
      router.refresh()
    }, REFRESH_DEBOUNCE_MS)
  }, [router])

  // ---------------------------------------------------------------------------
  // Table changes for the open channel.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!channelId) return

    const supabase = createClient()
    let channel: RealtimeChannel | null = null
    let disposed = false

    function connect() {
      if (disposed) return
      // A joined/joining channel is healthy; realtime-js reconnects its socket.
      if (channel && channel.state !== 'closed' && channel.state !== 'errored') {
        return
      }

      if (channel) {
        const stale = channel
        channel = null
        void supabase.removeChannel(stale)
      }

      const next = supabase
        .channel(`chat-db:${channelId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'chat_messages',
            filter: `channel_id=eq.${channelId}`,
          },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'chat_messages',
            filter: `channel_id=eq.${channelId}`,
          },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'chat_reactions' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'chat_reactions' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'chat_pins',
            filter: `channel_id=eq.${channelId}`,
          },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'chat_pins',
            filter: `channel_id=eq.${channelId}`,
          },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'chat_channel_members',
            filter: `channel_id=eq.${channelId}`,
          },
          scheduleRefresh,
        )

      channel = next
      next.subscribe()
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') connect()
    }

    connect()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (refreshTimer.current !== null) {
        window.clearTimeout(refreshTimer.current)
        refreshTimer.current = null
      }
      if (channel) void supabase.removeChannel(channel)
      channel = null
    }
  }, [channelId, scheduleRefresh])

  // ---------------------------------------------------------------------------
  // Presence + typing on `chat:<orgId>`.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!orgId || !userId) return

    const supabase = createClient()
    const timers = peerTypingTimers.current
    let channel: RealtimeChannel | null = null
    let disposed = false
    let heartbeat: number | null = null

    function applyTyping(
      targetChannelId: string,
      update: (previous: ReadonlySet<string>) => ReadonlySet<string>,
    ) {
      setTypingByChannel((previous) => {
        const current = previous.get(targetChannelId) ?? NO_TYPING
        const next = update(current)
        if (next === current) return previous
        const map = new Map(previous)
        if (next.size === 0) map.delete(targetChannelId)
        else map.set(targetChannelId, next)
        return map
      })
    }

    function removeTyping(peerId: string, targetChannelId: string) {
      const key = `${targetChannelId}:${peerId}`
      const timer = timers.get(key)
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timers.delete(key)
      }
      applyTyping(targetChannelId, (previous) => {
        if (!previous.has(peerId)) return previous
        const next = new Set(previous)
        next.delete(peerId)
        return next
      })
    }

    function markTyping(peerId: string, targetChannelId: string) {
      applyTyping(targetChannelId, (previous) =>
        previous.has(peerId) ? previous : new Set(previous).add(peerId),
      )

      // Sliding expiry: someone still typing keeps the indicator alive; a peer
      // that stops (or closes the tab) drops out 4 s after the last signal.
      const key = `${targetChannelId}:${peerId}`
      const existing = timers.get(key)
      if (existing !== undefined) window.clearTimeout(existing)
      timers.set(
        key,
        window.setTimeout(() => removeTyping(peerId, targetChannelId), TYPING_CLEAR_MS),
      )
    }

    function syncPresence() {
      if (!channel) return
      const next = new Set<string>()
      const state = channel.presenceState<PresenceMeta>()
      for (const entries of Object.values(state)) {
        for (const entry of entries) {
          if (typeof entry.userId === 'string' && entry.userId.length > 0) {
            next.add(entry.userId)
          }
        }
      }
      setOnlineUserIds((previous) => (sameIds(previous, next) ? previous : next))
    }

    function trackPresence() {
      // `track` is only sent once the channel has joined; the SUBSCRIBED
      // callback above performs the initial track for a freshly opened socket.
      if (disposed || !channel || channel.state !== 'joined') return
      if (document.visibilityState !== 'visible') return
      void channel.track({
        userId,
        name,
        at: new Date().toISOString(),
      } satisfies PresenceMeta)
    }

    function untrackPresence() {
      if (channel && channel.state === 'joined') void channel.untrack()
    }

    function startHeartbeat() {
      if (heartbeat !== null) return
      heartbeat = window.setInterval(trackPresence, PRESENCE_HEARTBEAT_MS)
    }

    function stopHeartbeat() {
      if (heartbeat === null) return
      window.clearInterval(heartbeat)
      heartbeat = null
    }

    function connect() {
      if (disposed) return
      if (channel && channel.state !== 'closed' && channel.state !== 'errored') {
        return
      }

      if (channel) {
        const stale = channel
        channel = null
        void supabase.removeChannel(stale)
      }

      const next = supabase
        .channel(`chat:${orgId}`)
        .on('presence', { event: 'sync' }, syncPresence)
        .on('presence', { event: 'join' }, syncPresence)
        .on('presence', { event: 'leave' }, syncPresence)
        .on('broadcast', { event: 'typing' }, (message) => {
          const signal = readTypingSignal(message.payload)
          if (!signal || signal.userId === userId) return
          if (signal.channelId !== activeChannelId.current) return
          markTyping(signal.userId, signal.channelId)
        })
        .on('broadcast', { event: 'stop-typing' }, (message) => {
          const signal = readTypingSignal(message.payload)
          if (!signal || signal.userId === userId) return
          removeTyping(signal.userId, signal.channelId)
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            trackPresence()
            startHeartbeat()
          }
        })

      channel = next
      presenceChannel.current = next
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') {
        // A background tab may have lost its socket while the OS slept; only a
        // reconnect re-registers this client's presence.
        connect()
        trackPresence()
        startHeartbeat()
        return
      }

      stopHeartbeat()
      untrackPresence()
    }

    function onFocus() {
      connect()
      trackPresence()
      startHeartbeat()
    }

    function onBlur() {
      // Blur alone must not mark the person offline if the document is still
      // visible (e.g. focus moved to browser chrome); only a hidden document
      // untracks, and the heartbeat re-tracks a returning tab.
      if (document.visibilityState === 'visible') return
      stopHeartbeat()
      untrackPresence()
    }

    connect()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)

    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      stopHeartbeat()

      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
      setOnlineUserIds((previous) => (previous.size === 0 ? previous : new Set()))
      setTypingByChannel((previous) => (previous.size === 0 ? previous : new Map()))

      if (channel) void supabase.removeChannel(channel)
      channel = null
      presenceChannel.current = null
    }
  }, [orgId, userId, name])

  // Keep the ref the presence handlers read, and let the first keystroke in a
  // new conversation broadcast immediately instead of waiting out the throttle.
  useEffect(() => {
    activeChannelId.current = channelId
    lastTypingBroadcastAt.current = 0
  }, [channelId])

  const typingUserIds = channelId
    ? (typingByChannel.get(channelId) ?? NO_TYPING)
    : NO_TYPING

  const setTyping = useCallback(
    (targetChannelId: string) => {
      const channel = presenceChannel.current
      if (!channel || channel.state !== 'joined') return

      const now = Date.now()
      if (now - lastTypingBroadcastAt.current >= TYPING_BROADCAST_MS) {
        lastTypingBroadcastAt.current = now
        void channel.send({
          type: 'broadcast',
          event: 'typing',
          payload: { userId, channelId: targetChannelId } satisfies TypingSignal,
        })
      }

      if (ownTypingTimer.current !== null) {
        window.clearTimeout(ownTypingTimer.current)
      }
      ownTypingTimer.current = window.setTimeout(() => {
        ownTypingTimer.current = null
        lastTypingBroadcastAt.current = 0
        const current = presenceChannel.current
        if (!current || current.state !== 'joined') return
        void current.send({
          type: 'broadcast',
          event: 'stop-typing',
          payload: { userId, channelId: targetChannelId } satisfies TypingSignal,
        })
      }, TYPING_CLEAR_MS)
    },
    [userId],
  )

  return useMemo(
    () => ({ onlineUserIds, typingUserIds, setTyping }),
    [onlineUserIds, typingUserIds, setTyping],
  )
}
