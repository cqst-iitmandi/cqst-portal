'use client'

import { useLayoutEffect, useRef } from 'react'
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Composer } from './composer'
import { chatCopy } from './copy'
import { MessageItem } from './message-item'
import type { ChatPerson, ChatPost, ChatThreadView } from './types'

export interface ThreadPaneProps {
  /**
   * The loaded thread, when the caller has `ChatThreadView`. Either this or the
   * `root`/`replies` pair is required; both shapes are accepted so the shell can
   * pass whichever it already holds without reshuffling.
   */
  thread?: ChatThreadView
  root?: ChatPost
  replies?: readonly ChatPost[]
  /** Posting right for the channel; `false` while archived. */
  canPost?: boolean
  currentUserId: string
  /** The account itself is read-only (on hold / alumni), not just the channel. */
  readOnly?: boolean
  /** Channel owner / team owner / super admin; the query also folds it into `canDelete`. */
  isManager?: boolean
  /** Channel members for @mention completion, when the caller has them. */
  members?: readonly ChatPerson[]
  /** A keystroke in the reply box; the realtime hook throttles it. */
  onTyping?: () => void
  onClose: () => void
  className?: string
}

/**
 * One level of threading, Teams-style: the root post, its replies, and a reply
 * composer that sends with `parentId` set. Replies never nest further, so this
 * pane never renders another thread control.
 */
export function ThreadPane({
  thread,
  root: rootProp,
  replies: repliesProp,
  canPost: canPostProp = true,
  currentUserId,
  readOnly = false,
  isManager = false,
  members = [],
  onTyping,
  onClose,
  className,
}: ThreadPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  const root = thread?.root ?? rootProp
  const replies = thread?.replies ?? repliesProp ?? []
  const canPost = (thread?.canPost ?? canPostProp) && !readOnly

  const ordered = replies
    .slice()
    .sort((a, b) => {
      const delta = Date.parse(a.createdAt) - Date.parse(b.createdAt)
      return delta !== 0 ? delta : a.id.localeCompare(b.id)
    })

  const replyCount = root ? Math.max(root.replyCount, ordered.length) : 0

  // A thread is short enough to keep pinned to the newest reply; a reply sent
  // from here should never land below the fold.
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!container) return
    container.scrollTop = container.scrollHeight
  }, [root?.id, ordered.length])

  if (!root) {
    return (
      <aside
        aria-label={chatCopy.thread.title}
        className={cn('flex h-full min-h-0 flex-col border-l border-line', className)}
      >
        <p className="p-3 text-[12px] text-ink-400">{chatCopy.errors.loadFailed}</p>
      </aside>
    )
  }

  return (
    <aside
      aria-label={chatCopy.thread.title}
      className={cn(
        'flex h-full min-h-0 flex-col border-l border-line bg-surface',
        className,
      )}
    >
      <header className="flex items-start justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0">
          <h2 className="font-display text-[13px] leading-tight text-ink">
            {chatCopy.thread.title}
          </h2>
          <p className="text-[11px] text-ink-400">
            {chatCopy.thread.replyCount(replyCount)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={chatCopy.thread.close}
          className="-mr-1 flex size-7 shrink-0 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
        >
          <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
        </button>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto py-2">
        <ol aria-label={chatCopy.thread.title} className="m-0 list-none p-0">
          <MessageItem
            post={root}
            currentUserId={currentUserId}
            isManager={isManager}
            members={members}
            inThread
          />

          {ordered.length > 0 ? (
            <li className="flex items-center gap-2 px-3 pb-1 pt-2">
              <span aria-hidden="true" className="h-px flex-1 bg-line" />
              <span className="text-[10px] font-medium uppercase tracking-wide text-ink-400">
                {chatCopy.thread.replyCount(ordered.length)}
              </span>
              <span aria-hidden="true" className="h-px flex-1 bg-line" />
            </li>
          ) : null}

          {ordered.map((reply) => (
            <MessageItem
              key={reply.id}
              post={reply}
              currentUserId={currentUserId}
              isManager={isManager}
              members={members}
              inThread
            />
          ))}
        </ol>

        {ordered.length === 0 ? (
          <div className="px-3 py-2">
            <p className="text-[12px] font-medium text-ink-600">
              {chatCopy.thread.emptyTitle}
            </p>
            <p className="text-[12px] text-ink-400">
              {chatCopy.thread.emptyDescription}
            </p>
          </div>
        ) : null}
      </div>

      <div className="border-t border-line p-2">
        <Composer
          channelId={root.channelId}
          parentId={root.id}
          members={members}
          canPost={canPost}
          variant="thread"
          placeholder={chatCopy.composer.replyPlaceholder}
          onTyping={onTyping}
          disabledReason={
            readOnly ? chatCopy.composer.readOnly : chatCopy.channel.archived
          }
        />
      </div>
    </aside>
  )
}
