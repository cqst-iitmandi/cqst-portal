'use client'

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
} from 'react'
import {
  Link2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Reply,
  SmilePlus,
  Trash2,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import {
  deleteChatMessageAction,
  pinMessageAction,
  toggleReactionAction,
  unpinMessageAction,
} from '@/server/actions/chat'
import { CHAT_REACTION_OPTIONS } from './reaction-bar'
import type { ChatPost } from './types'

export interface MessageActionsProps {
  post: ChatPost
  /** Author-only edit. */
  canEdit: boolean
  /** Author or channel manager. */
  canDelete: boolean
  /** Root posts only: replies cannot start another thread. */
  canReply?: boolean
  onReply: () => void
  onEdit: () => void
  className?: string
}

const itemClass =
  'flex h-8 w-full items-center gap-2 rounded-xs px-2.5 text-left text-[12px] text-ink-600 transition-colors duration-150 hover:bg-ink-50 hover:text-ink focus-visible:bg-ink-50'

/**
 * The per-message menu. It is a single small popover rather than four hover
 * buttons so the row stays quiet; the trigger is revealed on hover and on
 * keyboard focus (the parent row is a `group`).
 *
 * Delete confirms inside the menu, which keeps focus management local: closing
 * the menu returns focus to the trigger.
 */
export function MessageActions({
  post,
  canEdit,
  canDelete,
  canReply = false,
  onReply,
  onEdit,
  className,
}: MessageActionsProps) {
  const menuId = useId()
  const [open, setOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function close(restoreFocus = true) {
    setOpen(false)
    setConfirmDelete(false)
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
  }

  useEffect(() => {
    if (!open) return

    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        // Closing because the person clicked elsewhere: do not steal focus back.
        setOpen(false)
        setConfirmDelete(false)
      }
    }

    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [open])

  useEffect(() => {
    return () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
    }
  }, [])

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (event.key === 'Tab') {
      // Let the browser move on, but do not leave a dangling popover behind.
      close(false)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return

    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    )
    if (items.length === 0) return

    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const nextIndex =
      event.key === 'ArrowDown'
        ? (index + 1) % items.length
        : (index - 1 + items.length) % items.length
    items[nextIndex]?.focus()
  }

  function react(emoji: string) {
    if (pending) return
    setError(null)
    startTransition(async () => {
      const result = await toggleReactionAction({ messageId: post.id, emoji })
      if (result.ok) {
        close()
        return
      }
      setError(result.message)
    })
  }

  function togglePin() {
    if (pending) return
    setError(null)
    startTransition(async () => {
      const result = post.pinned
        ? await unpinMessageAction({ messageId: post.id })
        : await pinMessageAction({ messageId: post.id })
      if (result.ok) {
        close()
        return
      }
      setError(result.message)
    })
  }

  function copyLink() {
    setError(null)
    const url = new URL('/chat', window.location.origin)
    url.searchParams.set('channel', post.channelId)
    url.searchParams.set('thread', post.id)
    navigator.clipboard
      .writeText(url.toString())
      .then(() => {
        setCopied(true)
        copiedTimer.current = setTimeout(() => {
          setCopied(false)
          close()
        }, 900)
      })
      .catch(() => {
        setError('The link could not be copied. Copy it from the address bar instead.')
      })
  }

  function remove() {
    if (pending) return
    setError(null)
    startTransition(async () => {
      const result = await deleteChatMessageAction({ messageId: post.id })
      if (result.ok) {
        close()
        return
      }
      setError(result.message)
    })
  }

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Message actions"
        onClick={() => {
          setOpen((value) => !value)
          setConfirmDelete(false)
          setCopied(false)
          setError(null)
        }}
        className="flex size-7 items-center justify-center rounded-xs text-ink-400 opacity-100 transition-opacity duration-150 hover:bg-ink-50 hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-gold md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
      >
        <MoreHorizontal aria-hidden="true" strokeWidth={1.75} className="size-4" />
      </button>

      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Message actions"
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-full z-40 mt-1 w-56 rounded-sm border border-line bg-surface p-1 shadow-lift animate-fade"
        >
          {confirmDelete ? (
            <div className="py-1">
              <p className="px-2.5 pb-2 text-[12px] leading-snug text-ink">
                Delete this message for everyone?
              </p>
              <div className="flex items-center gap-2 px-1">
                <button
                  type="button"
                  role="menuitem"
                  disabled={pending}
                  onClick={remove}
                  className="inline-flex h-7 flex-1 items-center justify-center rounded-xs bg-danger px-2 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-danger/90 disabled:opacity-55"
                >
                  Delete
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={pending}
                  onClick={() => {
                    setConfirmDelete(false)
                    menuRef.current
                      ?.querySelector<HTMLElement>('[role="menuitem"]')
                      ?.focus()
                  }}
                  className="inline-flex h-7 flex-1 items-center justify-center rounded-xs border border-line px-2 text-[12px] text-ink transition-colors duration-150 hover:bg-ink-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <div
                role="presentation"
                className="flex items-center gap-0.5 border-b border-line px-1 pb-1"
              >
                <span className="sr-only">React with</span>
                {CHAT_REACTION_OPTIONS.map((option) => (
                  <button
                    key={option.emoji}
                    type="button"
                    role="menuitem"
                    aria-label={`React with ${option.name}`}
                    disabled={pending}
                    onClick={() => react(option.emoji)}
                    className="flex size-7 items-center justify-center rounded-xs text-[15px] transition-colors duration-150 hover:bg-ink-50 disabled:opacity-55"
                  >
                    <span aria-hidden="true">{option.emoji}</span>
                  </button>
                ))}
              </div>

              <div className="py-1">
                {canReply ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close(false)
                      onReply()
                    }}
                    className={itemClass}
                  >
                    <Reply
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="size-3.5 text-ink-400"
                    />
                    Reply
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={togglePin}
                  disabled={pending}
                  className={itemClass}
                >
                  {post.pinned ? (
                    <PinOff aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-ink-400" />
                  ) : (
                    <Pin aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-ink-400" />
                  )}
                  {post.pinned ? 'Unpin' : 'Pin'}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={copyLink}
                  className={itemClass}
                >
                  <Link2 aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-ink-400" />
                  {copied ? 'Link copied' : 'Copy link'}
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close(false)
                      onEdit()
                    }}
                    className={itemClass}
                  >
                    <Pencil aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-ink-400" />
                    Edit
                  </button>
                ) : null}
                {canDelete ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setConfirmDelete(true)}
                    className={cn(itemClass, 'text-danger hover:bg-danger-soft/50 hover:text-danger')}
                  >
                    <Trash2 aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                    Delete
                  </button>
                ) : null}
              </div>

              <p className="flex items-center gap-1.5 border-t border-line px-2.5 py-1.5 text-[10px] text-ink-300">
                <SmilePlus aria-hidden="true" strokeWidth={1.75} className="size-3" />
                Reactions are visible to everyone in the channel.
              </p>
            </>
          )}

          {error ? (
            <p role="alert" className="border-t border-line px-2.5 py-1.5 text-[11px] text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
