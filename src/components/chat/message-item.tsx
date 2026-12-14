'use client'

import { useMemo, useState } from 'react'
import {
  Download,
  FileText,
  Image as ImageIcon,
  Pin,
  Reply,
  TriangleAlert,
} from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { formatChatBody } from '@/lib/chat/format'
import { istStamp, istTime } from '@/lib/datetime'
import { cn, pluralise } from '@/lib/utils'
import type { ChatAttachment, ChatPerson, ChatPost } from './types'
import { chatCopy } from './copy'
import { Composer } from './composer'
import { MessageActions } from './message-actions'
import { ReactionBar } from './reaction-bar'

/**
 * Turns the tokenizer's segments into elements. Only these typed segments can
 * become markup, and only `link` produces an anchor, so a body containing HTML
 * stays text. No `dangerouslySetInnerHTML` is used anywhere in chat.
 */
function ChatBody({ body }: { body: string }) {
  const segments = useMemo(() => formatChatBody(body), [body])
  return (
    <>
      {segments.map((segment, index) => {
        switch (segment.type) {
          case 'break':
            return <br key={index} />
          case 'bold':
            return (
              <strong key={index} className="font-semibold">
                {segment.text}
              </strong>
            )
          case 'italic':
            return <em key={index}>{segment.text}</em>
          case 'code':
            return (
              <code
                key={index}
                className="rounded-xs bg-ink-50 px-1 py-px font-mono text-[12px] text-ink-700"
              >
                {segment.text}
              </code>
            )
          case 'mention':
            return (
              <span
                key={index}
                className="rounded-xs bg-gold-50 px-1 py-px font-medium text-gold-700"
              >
                {segment.text}
              </span>
            )
          case 'link':
            return (
              <a
                key={index}
                href={segment.href}
                target="_blank"
                rel="noreferrer noopener"
                className="text-ink-600 underline underline-offset-2 hover:text-ink"
              >
                {segment.text}
              </a>
            )
          default:
            return <span key={index}>{segment.text}</span>
        }
      })}
    </>
  )
}

export interface MessageItemProps {
  post: ChatPost
  currentUserId: string
  /** Channel owner / team owner / super admin: may delete anyone's post. */
  isManager?: boolean
  /** Opens the thread pane. Omitted inside the thread pane itself. */
  onOpenThread?: (postId: string) => void
  /** @mention completion names, forwarded to the edit composer. */
  members?: readonly ChatPerson[]
  /** Continuation row: the author and time are already shown above. */
  compact?: boolean
  /** Shown as the thread root: no reply-count control. */
  inThread?: boolean
  className?: string
}

function formatBytes(bytes: number | null | undefined): string | null {
  if (!bytes || bytes <= 0) return null
  const units = ['B', 'KB', 'MB', 'GB'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)
  return `${rounded} ${units[unit] ?? 'B'}`
}

const IMPORTANCE_CHIPS: Record<'high' | 'urgent', string> = {
  high: 'border-gold bg-gold-50 text-gold-700',
  urgent: 'border-danger/40 bg-danger-soft/50 text-danger',
}

function AttachmentChip({ attachment }: { attachment: ChatAttachment }) {
  const isImage = attachment.mimeType.startsWith('image/')
  const Icon = isImage ? ImageIcon : FileText
  const size = formatBytes(attachment.sizeBytes)
  const content = (
    <>
      <Icon
        aria-hidden="true"
        strokeWidth={1.75}
        className="size-3.5 shrink-0 text-ink-400"
      />
      <span className="max-w-48 truncate">{attachment.fileName}</span>
      {size ? <span className="tnum text-[10px] text-ink-300">{size}</span> : null}
      {attachment.url ? (
        <Download
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-3 shrink-0 text-ink-300"
        />
      ) : null}
    </>
  )

  const className =
    'inline-flex max-w-full items-center gap-1.5 rounded-xs border border-line bg-paper px-2 py-1 text-[11px] text-ink-600'

  if (!attachment.url) {
    return (
      <span className={className} title={`${attachment.fileName} is not available`}>
        {content}
      </span>
    )
  }

  return (
    <a
      href={attachment.url}
      target="_blank"
      rel="noreferrer noopener"
      className={cn(className, 'hover:border-line-strong hover:text-ink')}
      aria-label={`${chatCopy.files.download} ${attachment.fileName}`}
    >
      {content}
    </a>
  )
}

/**
 * One post or reply. The body is rendered by `formatChatBody`, which returns
 * typed segments for bold/italic/code, bare links, @mentions and newlines; no
 * HTML is injected and no `dangerouslySetInnerHTML` is used anywhere here.
 */
export function MessageItem({
  post,
  currentUserId,
  isManager = false,
  onOpenThread,
  members = [],
  compact = false,
  inThread = false,
  className,
}: MessageItemProps) {
  const [editing, setEditing] = useState(false)

  const deleted = post.deletedAt !== null
  const isOwn = post.mine || post.author.id === currentUserId
  const canEdit = !deleted && post.canEdit && isOwn
  // The query already folds channel-manager rights into `canDelete`; the prop
  // keeps the surface honest if a caller has not loaded it.
  const canDelete = !deleted && (post.canDelete || isOwn || isManager)
  const attachments = post.attachments
  const replyCount = post.replyCount

  return (
    <li
      className={cn(
        'group relative flex gap-2.5 px-3 py-1.5 transition-colors duration-150 hover:bg-ink-50/40',
        compact ? 'pt-0.5' : 'pt-2',
        post.mentionsMe && !deleted && 'bg-gold-50/30',
        className,
      )}
    >
      {compact ? (
        <span aria-hidden="true" className="w-7 shrink-0" />
      ) : (
        <Avatar name={post.author.fullName} size="sm" className="mt-0.5" />
      )}

      <div className="min-w-0 flex-1">
        {compact ? null : (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[13px] font-medium text-ink">
              {post.author.fullName}
            </span>
            <time
              dateTime={post.createdAt}
              title={istStamp(post.createdAt)}
              className="tnum text-[11px] text-ink-400"
            >
              {istTime(post.createdAt)}
            </time>
            {post.importance === 'normal' ? null : (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-xs border px-1 py-px text-[10px] font-medium uppercase tracking-wide',
                  IMPORTANCE_CHIPS[post.importance],
                )}
              >
                <TriangleAlert
                  aria-hidden="true"
                  strokeWidth={2}
                  className="size-2.5"
                />
                {post.importance === 'urgent'
                  ? chatCopy.composer.importanceUrgent
                  : chatCopy.composer.importanceHigh}
              </span>
            )}
            {post.pinned ? (
              <span
                className="inline-flex items-center gap-1 text-[10px] text-gold-700"
                title={chatCopy.channel.pinned}
              >
                <Pin aria-hidden="true" strokeWidth={1.75} className="size-3" />
                <span className="sr-only">{chatCopy.channel.pinned}</span>
              </span>
            ) : null}
          </div>
        )}

        {post.subject ? (
          <p className="mt-0.5 text-[13px] font-semibold leading-snug text-ink">
            {post.subject}
          </p>
        ) : null}

        {deleted ? (
          <p className="mt-0.5 text-[13px] italic leading-relaxed text-ink-300">
            {chatCopy.channel.deleted}
          </p>
        ) : (
          <div className="mt-0.5 break-words text-[13px] leading-relaxed text-ink">
            <ChatBody body={post.body} />
          </div>
        )}

        {deleted || attachments.length === 0 ? null : (
          <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Attachments">
            {attachments.map((attachment) => (
              <li key={attachment.id} className="min-w-0">
                <AttachmentChip attachment={attachment} />
              </li>
            ))}
          </ul>
        )}

        {editing ? (
          <Composer
            channelId={post.channelId}
            members={members}
            editing={{ messageId: post.id, body: post.body }}
            autoFocus
            className="mt-2"
            onDone={() => setEditing(false)}
            onCancel={() => setEditing(false)}
          />
        ) : null}

        {deleted ? null : (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <ReactionBar messageId={post.id} reactions={post.reactions} />
            {!inThread && replyCount > 0 && onOpenThread ? (
              <button
                type="button"
                onClick={() => onOpenThread(post.id)}
                aria-label={`Open thread: ${pluralise(replyCount, 'reply', 'replies')}`}
                className="inline-flex h-6 items-center gap-1 rounded-full border border-line bg-paper px-2 text-[11px] text-ink-500 transition-colors duration-150 hover:border-line-strong hover:text-ink"
              >
                <Reply aria-hidden="true" strokeWidth={1.75} className="size-3" />
                {pluralise(replyCount, 'reply', 'replies')}
              </button>
            ) : null}
            {post.editedAt ? (
              <span
                className="text-[10px] text-ink-300"
                title={`${chatCopy.channel.edited} ${istStamp(post.editedAt)}`}
              >
                {chatCopy.channel.edited}
              </span>
            ) : null}
          </div>
        )}
      </div>

      {deleted ? null : (
        <MessageActions
          post={post}
          canEdit={canEdit}
          canDelete={canDelete}
          canReply={!inThread && onOpenThread !== undefined}
          onReply={() => onOpenThread?.(post.id)}
          onEdit={() => setEditing(true)}
          className="absolute right-2 top-1.5"
        />
      )}
    </li>
  )
}
