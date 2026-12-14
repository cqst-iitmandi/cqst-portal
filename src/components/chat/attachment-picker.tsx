'use client'

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type Ref,
} from 'react'
import { File as FileIcon, LoaderCircle, Paperclip, TriangleAlert, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { uploadChatAttachmentAction } from '@/server/actions/chat'
import { cn } from '@/lib/utils'

/** The storage cap from `0079_chat_storage.sql`; the bucket rejects more. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** How many files one message may carry. Keeps the send payload small. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10

/** Mirrors the bucket MIME allow-list in `0079_chat_storage.sql`. */
const ALLOWED_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/x-zip-compressed',
]

/** Some browsers hand over an empty `type`; fall back to the extension. */
const ALLOWED_EXTENSIONS: readonly string[] = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'pdf',
  'txt',
  'csv',
  'md',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'zip',
]

const ACCEPT = [
  ...ALLOWED_MIME_TYPES,
  ...ALLOWED_EXTENSIONS.map((ext) => `.${ext}`),
].join(',')

/** `1.4 MB`, `860 KB`, `12 B`. Shared with the Files tab. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kilobytes = bytes / 1024
  if (kilobytes < 1024) return `${roundUnit(kilobytes)} KB`
  const megabytes = kilobytes / 1024
  if (megabytes < 1024) return `${roundUnit(megabytes)} MB`
  return `${roundUnit(megabytes / 1024)} GB`
}

function roundUnit(value: number): string {
  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

/** An empty `File.type` would reach the action as octet-stream and be refused. */
const EXTENSION_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
}

function extensionOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? ''
}

/** The file as it will be sent: a real MIME type, never an empty string. */
function withResolvedType(file: File): File {
  if (file.type) return file
  const type = EXTENSION_MIME[extensionOf(file.name)]
  if (!type) return file
  return new File([file], file.name, { type, lastModified: file.lastModified })
}

function rejectionReason(file: File): string | null {
  if (file.size === 0) return `${file.name} is empty.`
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `${file.name} is larger than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`
  }
  const extension = extensionOf(file.name)
  if (!ALLOWED_EXTENSIONS.includes(extension)) {
    return `${file.name}: that file type is not accepted.`
  }
  if (file.type && !ALLOWED_MIME_TYPES.includes(file.type.toLowerCase())) {
    return `${file.name}: ${file.type} files are not accepted.`
  }
  return null
}

type ItemStatus = 'uploading' | 'done' | 'error'

interface PendingAttachment {
  key: string
  name: string
  size: number
  /** Staged storage path once the upload lands; `null` while it is in flight. */
  stagedPath: string | null
  status: ItemStatus
}

/** What the composer needs to enable or block Send. */
export interface AttachmentState {
  /** Staged storage paths, ready for `sendChatMessageAction({ attachmentIds })`. */
  ids: string[]
  uploading: boolean
  error: string | null
}

/** Imperative handle so a composer can read ids and clear the list on send. */
export interface AttachmentPickerHandle extends AttachmentState {
  reset: () => void
}

export interface AttachmentPickerProps {
  /** Channel the draft attachments belong to. */
  channelId: string
  /**
   * Set when the attachment belongs to a message that already exists (an edit,
   * or a reply whose post is already stored). The action then writes the
   * attachment row immediately. Leave it out for a new message: the object is
   * staged and linked by `sendChatMessageAction`.
   */
  messageId?: string
  disabled?: boolean
  maxFiles?: number
  /** Fired whenever ids, uploading or error change. */
  onChange?: (state: AttachmentState) => void
  className?: string
}

let sequence = 0

function nextKey(): string {
  sequence += 1
  return `attachment-${Date.now()}-${sequence}`
}

/**
 * Draft-first attachment picker. Each accepted file is uploaded immediately
 * through `uploadChatAttachmentAction({ file, channelId })`: the action stores
 * the object under `chat/<channelId>/…` and returns its `storagePath` (the
 * attachment row is written when the message exists). The composer sends those
 * paths as `sendChatMessageAction({ attachmentIds })`, which links them to the
 * message it just created.
 *
 * Files are validated here as well as in the action: the bucket is the
 * authority, but a 10 MB rejection should not cost a round trip.
 */
export const AttachmentPicker = forwardRef<AttachmentPickerHandle, AttachmentPickerProps>(
  function AttachmentPicker(
    {
      channelId,
      messageId,
      disabled = false,
      maxFiles = MAX_ATTACHMENTS_PER_MESSAGE,
      onChange,
      className,
    },
    ref: Ref<AttachmentPickerHandle>,
  ) {
    const [items, setItems] = useState<PendingAttachment[]>([])
    const [error, setError] = useState<string | null>(null)
    const [dragging, setDragging] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const onChangeRef = useRef(onChange)

    useEffect(() => {
      onChangeRef.current = onChange
    }, [onChange])

    const stagedPaths = useMemo(
      () => items.flatMap((item) => (item.stagedPath ? [item.stagedPath] : [])),
      [items],
    )
    const uploading = useMemo(
      () => items.some((item) => item.status === 'uploading'),
      [items],
    )

    // A parent that only passes `onChange` still sees every transition; its
    // inline callback never causes a re-subscription loop.
    useEffect(() => {
      onChangeRef.current?.({ ids: stagedPaths, uploading, error })
    }, [stagedPaths, uploading, error])

    const reset = useCallback(() => {
      setItems([])
      setError(null)
      if (inputRef.current) inputRef.current.value = ''
    }, [])

    useImperativeHandle(
      ref,
      () => ({
        get ids() {
          return stagedPaths
        },
        get uploading() {
          return uploading
        },
        get error() {
          return error
        },
        reset,
      }),
      [stagedPaths, uploading, error, reset],
    )

    const upload = useCallback(
      async (incoming: FileList | File[]) => {
        if (disabled) return
        const chosen = Array.from(incoming)
        if (chosen.length === 0) return

        const accepted: File[] = []
        const rejected: string[] = []
        for (const file of chosen) {
          const reason = rejectionReason(file)
          if (reason) rejected.push(reason)
          else accepted.push(file)
        }

        const room = Math.max(0, maxFiles - items.length)
        if (accepted.length > room) {
          rejected.push(
            room === 0
              ? `A message can carry at most ${maxFiles} files.`
              : `Only ${room} more ${room === 1 ? 'file fits' : 'files fit'} in this message.`,
          )
        }
        const queue = accepted.slice(0, room)

        // Rows are added before the first await, so a second drop cannot sneak
        // past the per-message cap while the first upload is in flight.
        setError(rejected.length > 0 ? rejected.join(' ') : null)
        if (queue.length === 0) return

        const queued = queue.map((file) => ({
          file: withResolvedType(file),
          key: nextKey(),
        }))
        setItems((previous) => [
          ...previous,
          ...queued.map(({ file, key }) => ({
            key,
            name: file.name,
            size: file.size,
            stagedPath: null,
            status: 'uploading' as const,
          })),
        ])

        for (const { file, key } of queued) {
          const formData = new FormData()
          formData.append('file', file)
          formData.append('channelId', channelId)
          if (messageId) formData.append('messageId', messageId)

          try {
            const result = await uploadChatAttachmentAction(formData)
            if (!result.ok) {
              setItems((previous) =>
                previous.map((item) =>
                  item.key === key ? { ...item, status: 'error' } : item,
                ),
              )
              setError(result.message)
              continue
            }
            // The staged path is what `sendChatMessageAction` links to the new
            // message; `attachmentId` is only set when a message id was passed.
            const stagedPath = result.storagePath
            setItems((previous) =>
              previous.map((item) =>
                item.key === key ? { ...item, stagedPath, status: 'done' } : item,
              ),
            )
          } catch {
            setItems((previous) =>
              previous.map((item) =>
                item.key === key ? { ...item, status: 'error' } : item,
              ),
            )
            setError('The upload did not reach the server. Check the connection.')
          }
        }
      },
      [channelId, disabled, items.length, maxFiles, messageId],
    )

    function onPick(event: ChangeEvent<HTMLInputElement>) {
      const picked = event.target.files
      if (picked && picked.length > 0) void upload(picked)
      // Clearing lets the same file be picked again after a removal.
      event.target.value = ''
    }

    function removeItem(key: string) {
      setItems((previous) => previous.filter((item) => item.key !== key))
      setError(null)
    }

    function onDragOver(event: DragEvent<HTMLDivElement>) {
      if (disabled) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    }

    function onDragLeave(event: DragEvent<HTMLDivElement>) {
      const next = event.relatedTarget
      if (next instanceof Node && event.currentTarget.contains(next)) return
      setDragging(false)
    }

    function onDrop(event: DragEvent<HTMLDivElement>) {
      event.preventDefault()
      setDragging(false)
      if (disabled) return
      if (event.dataTransfer.files.length > 0) void upload(event.dataTransfer.files)
    }

    const doneCount = items.filter((item) => item.status === 'done').length
    const statusText = uploading
      ? 'Uploading…'
      : doneCount > 0
        ? `${doneCount} ${doneCount === 1 ? 'file' : 'files'} attached.`
        : ''

    return (
      <div className={cn('space-y-2', className)}>
        <div
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            'rounded-sm border border-dashed px-3 py-3 transition-colors duration-150',
            dragging ? 'border-gold bg-gold-50' : 'border-line bg-paper',
            disabled && 'opacity-60',
          )}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT}
            disabled={disabled}
            onChange={onPick}
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || items.length >= maxFiles}
              onClick={() => inputRef.current?.click()}
            >
              <Paperclip aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              Choose files
            </Button>
            <p className="text-[12px] text-ink-500">
              or drop files here. Up to {maxFiles} files,{' '}
              {formatFileSize(MAX_ATTACHMENT_BYTES)} each.
            </p>
          </div>
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {statusText}
        </p>

        {items.length > 0 ? (
          <ul className="divide-y divide-line rounded-sm border border-line bg-surface">
            {items.map((item) => (
              <li key={item.key} className="flex items-center gap-2 px-3 py-2">
                <FileIcon
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-ink-400"
                />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                  {item.name}
                </span>
                <span className="tnum shrink-0 text-[11px] text-ink-400">
                  {formatFileSize(item.size)}
                </span>
                {item.status === 'uploading' ? (
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-ink-400">
                    <LoaderCircle
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="size-3.5 animate-spin"
                    />
                    Uploading…
                  </span>
                ) : null}
                {item.status === 'error' ? (
                  <span className="shrink-0 text-[11px] font-medium text-danger">
                    Failed
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => removeItem(item.key)}
                  aria-label={`Remove ${item.name}`}
                  className="flex size-6 shrink-0 items-center justify-center rounded-xs text-ink-400 transition-colors hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                >
                  <X aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="flex items-start gap-1.5 text-[12px] leading-relaxed text-danger"
          >
            <TriangleAlert
              aria-hidden="true"
              strokeWidth={1.75}
              className="mt-0.5 size-3.5 shrink-0"
            />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
    )
  },
)
