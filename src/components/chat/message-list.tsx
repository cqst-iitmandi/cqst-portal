'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { MessagesSquare } from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import { istDateKey, istDayLong, istTodayKey } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import type { ChatPerson, ChatPost } from './types'
import { chatCopy } from './copy'
import { MessageItem } from './message-item'

/** Two posts by the same author closer than this share one header. */
const GROUP_WINDOW_MS = 5 * 60 * 1000
/** "Near the bottom" for stick-to-newest. */
const BOTTOM_SLACK_PX = 96

export interface MessageListProps {
  /** Scroll position is reset when this changes. */
  channelId: string
  /** Used only for accessible naming. */
  channelName?: string
  /** Any order; root posts are selected and sorted here. Replies are ignored. */
  posts: readonly ChatPost[]
  currentUserId: string
  isManager?: boolean
  members?: readonly ChatPerson[]
  /** A keyset page older than the first rendered post exists. */
  hasMore?: boolean
  loadingOlder?: boolean
  onLoadOlder?: () => void
  onOpenThread?: (postId: string) => void
  emptyState?: ReactNode
  className?: string
}

type Row =
  | { kind: 'day'; key: string; keyDate: string; label: string }
  | { kind: 'post'; key: string; post: ChatPost; compact: boolean }

function dayLabel(dayKey: string, createdAt: string): string {
  const today = istTodayKey()
  if (dayKey === today) return 'Today'

  const todayStart = Date.parse(`${today}T00:00:00Z`)
  if (!Number.isNaN(todayStart)) {
    const yesterday = istDateKey(new Date(todayStart - 86_400_000))
    if (dayKey === yesterday) return 'Yesterday'
  }

  return istDayLong(createdAt)
}

function buildRows(posts: readonly ChatPost[]): Row[] {
  const ordered = posts
    .filter((post) => post.parentId === null)
    .slice()
    .sort((a, b) => {
      const delta = Date.parse(a.createdAt) - Date.parse(b.createdAt)
      return delta !== 0 ? delta : a.id.localeCompare(b.id)
    })

  const rows: Row[] = []
  let previousDay = ''
  let previous: ChatPost | null = null

  for (const post of ordered) {
    const day = istDateKey(post.createdAt)
    if (day !== previousDay) {
      rows.push({
        kind: 'day',
        key: `day-${day}`,
        keyDate: day,
        label: dayLabel(day, post.createdAt),
      })
      previousDay = day
      previous = null
    }

    const compact =
      previous !== null &&
      previous.author.id === post.author.id &&
      previous.deletedAt === null &&
      post.deletedAt === null &&
      previous.importance === post.importance &&
      Date.parse(post.createdAt) - Date.parse(previous.createdAt) <=
        GROUP_WINDOW_MS &&
      (previous.subject ?? null) === (post.subject ?? null)

    rows.push({ kind: 'post', key: post.id, post, compact })
    previous = post
  }

  return rows
}

/**
 * The nearest element that actually scrolls. `channel-view` wraps this list in
 * its own `overflow-y-auto` pane, so the list cannot assume it is the scroller;
 * resolving the host keeps auto-scroll and "load older" working either way.
 */
function findScrollHost(start: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = start
  while (node) {
    const style = window.getComputedStyle(node)
    const scrollable = style.overflowY === 'auto' || style.overflowY === 'scroll'
    if (scrollable && node.scrollHeight > node.clientHeight + 1) return node
    node = node.parentElement
  }
  return start
}

/**
 * The posts surface. Root posts only: replies belong to the thread pane.
 * Grouping and day dividers are derived, never stored, so a refresh cannot
 * leave a stale "Today" band behind.
 */
export function MessageList({
  channelId,
  channelName,
  posts,
  currentUserId,
  isManager = false,
  members = [],
  hasMore = false,
  loadingOlder = false,
  onLoadOlder,
  onOpenThread,
  emptyState,
  className,
}: MessageListProps) {
  const rows = useMemo(() => buildRows(posts), [posts])
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollHost = useRef<HTMLElement | null>(null)
  const stickToBottom = useRef(true)
  const pendingPrepend = useRef<{ height: number; firstId: string | null } | null>(
    null,
  )
  const lastChannelId = useRef<string | null>(null)

  const firstPostId =
    rows.find((row): row is Extract<Row, { kind: 'post' }> => row.kind === 'post')
      ?.key ?? null

  // Follow the newest post unless the reader has scrolled up.
  useEffect(() => {
    const host = findScrollHost(rootRef.current)
    if (!host) return
    scrollHost.current = host

    const onScroll = () => {
      stickToBottom.current =
        host.scrollHeight - host.scrollTop - host.clientHeight < BOTTOM_SLACK_PX
    }

    host.addEventListener('scroll', onScroll, { passive: true })
    return () => host.removeEventListener('scroll', onScroll)
  }, [rows, channelId])

  useLayoutEffect(() => {
    const host = findScrollHost(rootRef.current)
    if (!host) return
    scrollHost.current = host

    if (lastChannelId.current !== channelId) {
      lastChannelId.current = channelId
      pendingPrepend.current = null
      stickToBottom.current = true
      host.scrollTop = host.scrollHeight
      return
    }

    // A keyset page arrived. If the window was *extended* upwards, hold the
    // reading position by the height the list grew; if the shell replaced the
    // window with an older one, land on the newest post of that page.
    const saved = pendingPrepend.current
    if (saved && firstPostId !== saved.firstId) {
      const stillPresent =
        saved.firstId !== null &&
        rows.some((row) => row.kind === 'post' && row.key === saved.firstId)
      host.scrollTop = stillPresent
        ? host.scrollTop + (host.scrollHeight - saved.height)
        : host.scrollHeight
      pendingPrepend.current = null
      return
    }

    if (stickToBottom.current) {
      host.scrollTop = host.scrollHeight
    }
  }, [rows, channelId, firstPostId])

  function handleLoadOlder() {
    const host = scrollHost.current ?? findScrollHost(rootRef.current)
    if (!host || !onLoadOlder) return
    pendingPrepend.current = { height: host.scrollHeight, firstId: firstPostId }
    onLoadOlder()
  }

  return (
    <div
      ref={rootRef}
      className={cn('min-h-0 flex-1 overflow-y-auto', className)}
    >
      {rows.length === 0 ? (
        (emptyState ?? (
          <EmptyState
            icon={
              <MessagesSquare
                aria-hidden="true"
                strokeWidth={1.5}
                className="size-5"
              />
            }
            title={chatCopy.channel.emptyTitle}
            description={chatCopy.channel.emptyDescription}
          />
        ))
      ) : (
        <ol
          className="pb-3"
          aria-label={channelName ? `Posts in ${channelName}` : 'Channel posts'}
        >
          {hasMore || loadingOlder ? (
            <li className="px-3 pt-3">
              <button
                type="button"
                onClick={handleLoadOlder}
                disabled={loadingOlder}
                aria-busy={loadingOlder || undefined}
                className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-line bg-paper px-2.5 text-[11px] text-ink-500 transition-colors duration-150 hover:border-line-strong hover:text-ink disabled:opacity-55"
              >
                {loadingOlder ? (
                  <span
                    aria-hidden="true"
                    className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
                  />
                ) : null}
                {loadingOlder ? 'Loading older posts…' : chatCopy.channel.loadOlder}
              </button>
            </li>
          ) : null}

          {rows.map((row) =>
            row.kind === 'day' ? (
              <li
                key={row.key}
                data-day={row.keyDate}
                className="flex items-center gap-3 px-3 pb-1 pt-4"
              >
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
                <span className="text-[10px] font-medium uppercase tracking-wide text-ink-400">
                  {row.label}
                </span>
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
              </li>
            ) : (
              <MessageItem
                key={row.key}
                post={row.post}
                currentUserId={currentUserId}
                isManager={isManager}
                members={members}
                compact={row.compact}
                onOpenThread={onOpenThread}
              />
            ),
          )}
        </ol>
      )}
    </div>
  )
}
