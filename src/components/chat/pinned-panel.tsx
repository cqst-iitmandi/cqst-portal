'use client'

import { useId, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronRight, Pin, PinOff, TriangleAlert } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { istStamp } from '@/lib/datetime'
import { unpinMessageAction } from '@/server/actions/chat'
import { cn } from '@/lib/utils'

const SNIPPET_LENGTH = 160

export interface PinnedPost {
  messageId: string
  authorName: string
  /** ISO instant of the post itself, not of the pin. */
  createdAt: string
  body: string
  /** Replies under the post, when the page knows them. */
  replyCount?: number
}

export interface PinnedPanelProps {
  /** Pinned posts for the active channel, newest pin first. */
  posts: readonly PinnedPost[]
  /** Channel owner, team owner or platform admin. */
  canUnpin?: boolean
  defaultOpen?: boolean
  className?: string
}

function snippetFor(body: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  return collapsed.length <= SNIPPET_LENGTH
    ? collapsed
    : `${collapsed.slice(0, SNIPPET_LENGTH - 1)}…`
}

/**
 * Pinned posts for the open channel. Collapsible, because pins are reference
 * material rather than the conversation itself, and every unpin is confirmed
 * by the server before the row disappears.
 */
export function PinnedPanel({
  posts,
  canUnpin = false,
  defaultOpen = false,
  className,
}: PinnedPanelProps) {
  const router = useRouter()
  const regionId = useId()
  const [open, setOpen] = useState(defaultOpen)
  const [pending, startTransition] = useTransition()
  const [unpinningId, setUnpinningId] = useState<string | null>(null)
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)

  const visible = posts.filter((post) => !removed.has(post.messageId))
  const count = visible.length

  function unpin(post: PinnedPost) {
    setError(null)
    setUnpinningId(post.messageId)
    startTransition(async () => {
      let failure: string | null = null
      try {
        const result = await unpinMessageAction({ messageId: post.messageId })
        if (!result.ok) failure = result.message
      } catch {
        failure = 'The unpin did not reach the server. Check the connection.'
      } finally {
        setUnpinningId(null)
      }

      if (failure) {
        setError(failure)
        return
      }

      setRemoved((previous) => new Set(previous).add(post.messageId))
      router.refresh()
    })
  }

  return (
    <section
      className={cn('rounded-sm border border-line bg-surface', className)}
      aria-labelledby={`${regionId}-title`}
    >
      <h2 id={`${regionId}-title`} className="sr-only">
        Pinned posts in this channel
      </h2>
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-controls={`${regionId}-body`}
        className="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
      >
        <Pin aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-gold-700" />
        <span className="text-[12px] font-medium text-ink">Pinned</span>
        <Badge className="ml-1">{count}</Badge>
        <ChevronRight
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn(
            'ml-auto size-3.5 text-ink-400 transition-transform duration-150',
            open && 'rotate-90',
          )}
        />
      </button>

      <div id={`${regionId}-body`} hidden={!open} className="border-t border-line">
        {error ? (
          <p
            role="alert"
            className="flex items-start gap-1.5 border-b border-line px-3 py-2 text-[12px] leading-relaxed text-danger"
          >
            <TriangleAlert
              aria-hidden="true"
              strokeWidth={1.75}
              className="mt-0.5 size-3.5 shrink-0"
            />
            <span>{error}</span>
          </p>
        ) : null}

        {count === 0 ? (
          <p className="px-3 py-5 text-center text-[12px] text-ink-400">
            No pinned posts yet. Pin a post from its menu to keep it here.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((post) => {
              const busy = pending && unpinningId === post.messageId
              return (
                <li key={post.messageId} className="flex items-start gap-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-ink-400">
                      <span className="font-medium text-ink-600">{post.authorName}</span>
                      {post.createdAt ? (
                        <span className="tnum">{istStamp(post.createdAt)}</span>
                      ) : null}
                      {post.replyCount && post.replyCount > 0 ? (
                        <span>
                          {post.replyCount} {post.replyCount === 1 ? 'reply' : 'replies'}
                        </span>
                      ) : null}
                    </p>
                    <p
                      className="mt-0.5 text-[13px] leading-relaxed text-ink-600"
                      title={post.body}
                    >
                      {snippetFor(post.body)}
                    </p>
                  </div>
                  {canUnpin ? (
                    <button
                      type="button"
                      onClick={() => unpin(post)}
                      disabled={busy}
                      aria-label={`Unpin post by ${post.authorName}`}
                      title="Unpin"
                      className="flex size-7 shrink-0 items-center justify-center rounded-xs text-ink-400 transition-colors hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:pointer-events-none disabled:opacity-55"
                    >
                      <PinOff
                        aria-hidden="true"
                        strokeWidth={1.75}
                        className="size-3.5"
                      />
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
