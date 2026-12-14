'use client'

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useRouter } from 'next/navigation'
import { Bold, Code, Italic, Link2, Paperclip, Send } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { editChatMessageAction, sendChatMessageAction } from '@/server/actions/chat'
import {
  AttachmentPicker,
  type AttachmentPickerHandle,
  type AttachmentState,
} from './attachment-picker'
import { chatCopy } from './copy'
import type { ChatPerson } from './types'

/** Mirrors the `chat_messages.body` check constraint (0078). */
export const MAX_CHAT_BODY = 8000
/** Mirrors the `chat_messages.subject` limit. */
export const MAX_CHAT_SUBJECT = 200

const IMPORTANCE_OPTIONS = [
  { value: 'normal', label: chatCopy.composer.importanceNormal },
  { value: 'high', label: chatCopy.composer.importanceHigh },
  { value: 'urgent', label: chatCopy.composer.importanceUrgent },
] as const

export type ChatImportance = (typeof IMPORTANCE_OPTIONS)[number]['value']

/** The draft state the picker reports back to the composer. */
export interface ComposerProps {
  channelId: string
  /** Used only for accessible naming. */
  channelName?: string
  /** Channel members, used for @mention completion. */
  members?: readonly ChatPerson[]
  /** Set for a reply: the root post's id. */
  parentId?: string | null
  /** Edit mode. The action is `editChatMessageAction` and only the body changes. */
  editing?: { messageId: string; body: string } | null
  variant?: 'channel' | 'thread'
  /** `false` when the channel is archived or the caller cannot post. */
  canPost?: boolean
  disabledReason?: string | null
  placeholder?: string
  autoFocus?: boolean
  /** A keystroke; the realtime hook throttles it into a typing signal. */
  onTyping?: () => void
  onDone?: () => void
  onCancel?: () => void
  className?: string
}

interface MentionState {
  /** Text typed after the `@`, used to filter the member list. */
  query: string
  /** Index of the `@` in the textarea value. */
  start: number
}

function draftKeyFor(channelId: string, parentId: string | null): string {
  return `chat:draft:${channelId}:${parentId ?? 'root'}`
}

function ToolbarButton({
  label,
  onClick,
  expanded,
  children,
}: {
  label: string
  onClick: () => void
  expanded?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
    >
      {children}
    </button>
  )
}

/**
 * Posts, replies and edits share one composer so the formatting, mention and
 * attachment behaviour cannot drift between them. Enter sends, Shift+Enter
 * breaks the line; a draft survives a channel switch in `sessionStorage`.
 */
export function Composer({
  channelId,
  channelName,
  members = [],
  parentId = null,
  editing = null,
  variant = 'channel',
  canPost = true,
  disabledReason = null,
  placeholder,
  autoFocus = false,
  onTyping,
  onDone,
  onCancel,
  className,
}: ComposerProps) {
  const router = useRouter()
  const hintId = useId()
  const [pending, startTransition] = useTransition()
  const [body, setBody] = useState(editing?.body ?? '')
  const [subject, setSubject] = useState('')
  const [importance, setImportance] = useState<ChatImportance>('normal')
  const [metaOpen, setMetaOpen] = useState(false)
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [attachment, setAttachment] = useState<AttachmentState>({
    ids: [],
    uploading: false,
    error: null,
  })
  const [error, setError] = useState<string | null>(null)
  const [mention, setMention] = useState<MentionState | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(
    null,
  )

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pickerRef = useRef<AttachmentPickerHandle>(null)
  const sendingRef = useRef(false)
  const skipNextDraftSave = useRef(false)

  const draftKey = editing ? null : draftKeyFor(channelId, parentId)
  const readOnly = canPost === false && !editing

  // Load the draft for this exact channel (and thread) once. The skip flag stops
  // the save effect that runs in the same commit from deleting it immediately;
  // the frame keeps the state update out of the effect body (and out of SSR).
  useEffect(() => {
    if (!draftKey) return
    let stored = ''
    try {
      stored = window.sessionStorage.getItem(draftKey) ?? ''
    } catch {
      stored = ''
    }
    skipNextDraftSave.current = true
    const frame = requestAnimationFrame(() => setBody(stored))
    return () => cancelAnimationFrame(frame)
  }, [draftKey])

  useEffect(() => {
    if (!draftKey) return
    if (skipNextDraftSave.current) {
      skipNextDraftSave.current = false
      return
    }
    try {
      if (body) {
        window.sessionStorage.setItem(draftKey, body)
      } else {
        window.sessionStorage.removeItem(draftKey)
      }
    } catch {
      // A blocked storage API only costs the draft, never the message.
    }
  }, [body, draftKey])

  // Auto-grow up to roughly eight lines, then scroll inside the textarea.
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 220)}px`
  }, [body])

  useEffect(() => {
    if (!selection) return
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    textarea.setSelectionRange(selection.start, selection.end)
    setSelection(null)
  }, [selection])

  const suggestions =
    mention === null
      ? []
      : members
          .filter((member) =>
            member.fullName
              .toLowerCase()
              .includes((mention.query ?? '').trim().toLowerCase()),
          )
          .slice(0, 6)

  function syncMention(textarea: HTMLTextAreaElement) {
    const caret = textarea.selectionStart ?? 0
    if (caret !== (textarea.selectionEnd ?? caret)) {
      setMention(null)
      return
    }
    const upToCaret = textarea.value.slice(0, caret)
    const match = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(upToCaret)
    if (!match) {
      setMention(null)
      return
    }
    const query = match[1] ?? ''
    setMention({ query, start: caret - query.length - 1 })
    setMentionIndex(0)
  }

  function insertMention(member: ChatPerson) {
    const textarea = textareaRef.current
    if (!mention) return
    const caret = textarea?.selectionStart ?? body.length
    // The formatter's mention grammar (and the action's resolver) treat a
    // mention as one token, so the name is inserted without spaces. The server
    // matches it against `full name without spaces`.
    const name = member.fullName.trim().replace(/\s+/g, '')
    const next = `${body.slice(0, mention.start)}@${name} ${body.slice(caret)}`
    const cursor = mention.start + name.length + 2
    setBody(next)
    setMention(null)
    setSelection({ start: cursor, end: cursor })
  }

  /** Wrap the current selection in markers, leaving the caret after them. */
  function wrapSelection(before: string, after: string) {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? body.length
    const end = textarea?.selectionEnd ?? start
    const selected = body.slice(start, end)
    const next = `${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`
    setBody(next)
    setSelection({
      start: start + before.length,
      end: start + before.length + selected.length,
    })
  }

  function insertLink() {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? body.length
    const end = textarea?.selectionEnd ?? start
    const selected = body.slice(start, end)
    // The renderer only auto-links bare http(s) URLs, so the button prefixes
    // the selection (or the caret) with a scheme instead of markdown syntax.
    if (/^https?:\/\//i.test(selected)) {
      setSelection({ start, end })
      textarea?.focus()
      return
    }
    wrapSelection('https://', '')
  }

  function submit() {
    if (readOnly || sendingRef.current) return
    const trimmed = body.trim()
    if (!trimmed) return
    if (trimmed.length > MAX_CHAT_BODY) {
      setError(`A message can be at most ${MAX_CHAT_BODY} characters.`)
      return
    }
    if (subject.trim().length > MAX_CHAT_SUBJECT) {
      setError(`A subject can be at most ${MAX_CHAT_SUBJECT} characters.`)
      return
    }
    if (attachment.uploading) {
      setError('Wait for the upload to finish before sending.')
      return
    }

    setError(null)
    sendingRef.current = true

    startTransition(async () => {
      try {
        const result = editing
          ? await editChatMessageAction({ messageId: editing.messageId, body: trimmed })
          : await sendChatMessageAction({
              channelId,
              body: trimmed,
              parentId: parentId ?? undefined,
              subject: subject.trim() || undefined,
              importance: importance === 'normal' ? undefined : importance,
              attachmentIds: attachment.ids,
            })

        if (!result.ok) {
          setError(result.message)
          return
        }

        if (!editing) {
          setBody('')
          setSubject('')
          setImportance('normal')
          setMention(null)
          pickerRef.current?.reset()
          setAttachmentsOpen(false)
          if (draftKey) {
            try {
              window.sessionStorage.removeItem(draftKey)
            } catch {
              // Nothing to clear.
            }
          }
        }

        router.refresh()
        onDone?.()
      } finally {
        sendingRef.current = false
      }
    })
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return

    if (mention && suggestions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMentionIndex((index) => (index + 1) % suggestions.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionIndex(
          (index) => (index - 1 + suggestions.length) % suggestions.length,
        )
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const chosen = suggestions[mentionIndex]
        if (chosen) {
          event.preventDefault()
          insertMention(chosen)
          return
        }
      }
    }

    if (event.key === 'Escape' && mention) {
      event.preventDefault()
      setMention(null)
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const key = event.key.toLowerCase()
      if (key === 'b') {
        event.preventDefault()
        wrapSelection('**', '**')
        return
      }
      if (key === 'i') {
        event.preventDefault()
        wrapSelection('_', '_')
        return
      }
      if (key === 'e') {
        event.preventDefault()
        wrapSelection('`', '`')
        return
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  if (readOnly) {
    return (
      <p
        className={cn(
          'rounded-xs border border-line bg-paper px-3 py-2 text-[12px] text-ink-400',
          className,
        )}
      >
        {disabledReason ?? chatCopy.composer.readOnly}
      </p>
    )
  }

  const overLimit = body.length > MAX_CHAT_BODY

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
      className={cn(
        'rounded-sm border border-line bg-surface focus-within:border-line-strong',
        variant === 'thread' && 'bg-paper',
        className,
      )}
      aria-label={
        editing
          ? 'Edit message'
          : parentId
            ? `Reply${channelName ? ` in ${channelName}` : ''}`
            : `Post${channelName ? ` in ${channelName}` : ''}`
      }
    >
      <div className="flex items-center gap-0.5 border-b border-line px-1.5 py-1">
        <ToolbarButton
          label={chatCopy.composer.bold}
          onClick={() => wrapSelection('**', '**')}
        >
          <Bold aria-hidden="true" strokeWidth={2} className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={chatCopy.composer.italic}
          onClick={() => wrapSelection('_', '_')}
        >
          <Italic aria-hidden="true" strokeWidth={2} className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={chatCopy.composer.code}
          onClick={() => wrapSelection('`', '`')}
        >
          <Code aria-hidden="true" strokeWidth={2} className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton label={chatCopy.composer.link} onClick={insertLink}>
          <Link2 aria-hidden="true" strokeWidth={2} className="size-3.5" />
        </ToolbarButton>
        {editing ? null : (
          <ToolbarButton
            label={chatCopy.composer.attach}
            expanded={attachmentsOpen}
            onClick={() => setAttachmentsOpen((value) => !value)}
          >
            <Paperclip aria-hidden="true" strokeWidth={2} className="size-3.5" />
          </ToolbarButton>
        )}
        {editing ? null : (
          <button
            type="button"
            aria-expanded={metaOpen}
            onClick={() => setMetaOpen((value) => !value)}
            className="ml-1 rounded-xs px-2 py-1 text-[11px] text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
          >
            {chatCopy.composer.subject} / {chatCopy.composer.importance}
          </button>
        )}
      </div>

      {metaOpen && !editing ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1.5">
          <input
            type="text"
            value={subject}
            maxLength={MAX_CHAT_SUBJECT}
            onChange={(event) => setSubject(event.target.value)}
            placeholder={chatCopy.composer.subject}
            aria-label={chatCopy.composer.subject}
            className="h-7 min-w-40 flex-1 rounded-xs border border-line bg-paper px-2 text-[12px] text-ink placeholder:text-ink-300"
          />
          <select
            value={importance}
            onChange={(event) => setImportance(event.target.value as ChatImportance)}
            aria-label={chatCopy.composer.importance}
            className="h-7 rounded-xs border border-line bg-paper px-2 text-[12px] text-ink"
          >
            {IMPORTANCE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="relative px-2 pt-1.5">
        <textarea
          ref={textareaRef}
          value={body}
          rows={1}
          autoFocus={autoFocus}
          maxLength={MAX_CHAT_BODY}
          onChange={(event) => {
            setBody(event.target.value)
            syncMention(event.target)
            if (event.target.value.trim()) onTyping?.()
          }}
          onKeyDown={onKeyDown}
          onClick={(event) => syncMention(event.currentTarget)}
          onBlur={() => setMention(null)}
          placeholder={
            placeholder ??
            (editing
              ? 'Edit your message…'
              : parentId
                ? chatCopy.composer.replyPlaceholder
                : chatCopy.composer.placeholder)
          }
          aria-label={editing ? 'Message body' : parentId ? 'Reply body' : 'Message body'}
          aria-describedby={hintId}
          className="w-full resize-none bg-transparent text-[13px] leading-relaxed text-ink placeholder:text-ink-300 focus:outline-none"
        />

        {mention && suggestions.length > 0 ? (
          <ul
            role="listbox"
            aria-label="Mention a member"
            className="absolute bottom-full left-2 z-40 mb-1 w-64 rounded-sm border border-line bg-surface p-1 shadow-lift animate-fade"
          >
            {suggestions.map((member, index) => (
              <li
                key={member.id}
                role="option"
                aria-selected={index === mentionIndex}
                // `onMouseDown` keeps focus in the textarea so the caret does
                // not move before the name is inserted.
                onMouseDown={(event) => {
                  event.preventDefault()
                  insertMention(member)
                }}
                className={cn(
                  'cursor-pointer rounded-xs px-2 py-1.5 text-[12px]',
                  index === mentionIndex
                    ? 'bg-ink-50 text-ink'
                    : 'text-ink-600 hover:bg-ink-50',
                )}
              >
                {member.fullName}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {attachmentsOpen && !editing ? (
        <div className="border-t border-line px-2 py-2">
          <AttachmentPicker
            ref={pickerRef}
            channelId={channelId}
            disabled={pending}
            onChange={setAttachment}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5">
        <div className="flex items-center gap-2">
          <p id={hintId} className="text-[11px] text-ink-300">
            {attachment.ids.length > 0
              ? `${attachment.ids.length} ${
                  attachment.ids.length === 1 ? 'file' : 'files'
                } attached`
              : 'Enter sends · Shift+Enter adds a line'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={cn(
              'tnum text-[11px]',
              overLimit ? 'text-danger' : 'text-ink-300',
            )}
          >
            {body.length} / {MAX_CHAT_BODY}
          </span>
          {editing ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {chatCopy.dialogs.cancel}
            </Button>
          ) : null}
          <Button
            type="submit"
            size="sm"
            loading={pending}
            disabled={!body.trim() || overLimit || attachment.uploading}
            aria-label={editing ? 'Save changes' : chatCopy.composer.send}
          >
            {editing ? null : (
              <Send aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            )}
            {editing ? chatCopy.dialogs.save : chatCopy.composer.send}
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="border-t border-line px-2 py-1.5 text-[11px] text-danger">
          {error}
        </p>
      ) : null}
    </form>
  )
}
