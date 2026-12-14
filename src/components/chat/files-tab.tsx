'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  Download,
  File as FileIcon,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  LoaderCircle,
  Paperclip,
  type LucideIcon,
} from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import { buttonVariants } from '@/components/ui/button'
import { istDate, istDateKey } from '@/lib/datetime'
import { createClient } from '@/lib/supabase/client'
import { formatFileSize } from './attachment-picker'
import type { ChatFileRow } from './types'

/** Matches `0079_chat_storage.sql`; never a public bucket. */
const CHAT_BUCKET = 'chat'
/** Five minutes is enough for a click and short-lived if the link is copied. */
const SIGNED_URL_SECONDS = 300

const MONTH_KEY = /^\d{4}-\d{2}/
const MONTH_LABEL = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/**
 * A `ChatFileRow` with the two fields a page may add: the MIME type (the row
 * itself only carries the name) and the object path, when the page chose not to
 * sign the link itself.
 */
export interface ChatFileItem extends ChatFileRow {
  mimeType?: string | null
  /** Object path inside the private `chat` bucket, for the fallback signing. */
  storagePath?: string | null
}

export interface FilesTabProps {
  /** Attachments of the channel, newest first; already scoped by RLS. */
  files: readonly ChatFileItem[]
  className?: string
}

/** The MIME type when the page supplied one, else the name's extension. */
function iconFor(file: ChatFileItem): LucideIcon {
  const mime = file.mimeType?.toLowerCase() ?? ''
  const extension = file.fileName.split('.').pop()?.toLowerCase() ?? ''
  const kind = mime || extension
  if (kind.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(kind)) {
    return FileImage
  }
  if (kind === 'application/pdf' || kind === 'pdf') return FileText
  if (kind.includes('zip')) return FileArchive
  if (
    kind.includes('sheet') ||
    kind.includes('excel') ||
    kind === 'text/csv' ||
    ['csv', 'xls', 'xlsx'].includes(kind)
  ) {
    return FileSpreadsheet
  }
  if (
    kind.includes('word') ||
    kind.includes('presentation') ||
    kind === 'application/msword' ||
    kind === 'application/vnd.ms-powerpoint' ||
    ['doc', 'docx', 'ppt', 'pptx'].includes(kind)
  ) {
    return FileText
  }
  if (kind.startsWith('text/') || ['txt', 'md'].includes(kind)) return FileText
  return FileIcon
}

function monthKey(createdAt: string): string {
  const day = istDateKey(createdAt)
  return MONTH_KEY.test(day) ? day.slice(0, 7) : 'unknown'
}

function monthLabel(key: string): string {
  if (key === 'unknown') return 'Undated'
  const date = new Date(`${key}-01T12:00:00Z`)
  return Number.isNaN(date.getTime()) ? key : MONTH_LABEL.format(date)
}

function sortNewestFirst(left: ChatFileItem, right: ChatFileItem): number {
  return right.createdAt.localeCompare(left.createdAt)
}

/**
 * The Files tab of a channel: attachments grouped by IST month, newest first.
 *
 * Downloads always go through a signed URL tied to the caller's session; the
 * bucket is private, so there is no public link to leak. The page normally
 * signs the URLs (`ChatFileRow.url`); when it does not, one batched
 * `createSignedUrls` call covers the page using the caller's own session.
 */
export function FilesTab({ files, className }: FilesTabProps) {
  const [signed, setSigned] = useState<Record<string, string>>({})
  const [linkError, setLinkError] = useState<string | null>(null)

  useEffect(() => {
    if (linkError) return
    const missing = files.flatMap((file) =>
      !file.url && file.storagePath && !signed[file.storagePath]
        ? [file.storagePath]
        : [],
    )
    if (missing.length === 0) return

    let cancelled = false
    void (async () => {
      try {
        const supabase = createClient()
        const { data, error } = await supabase.storage
          .from(CHAT_BUCKET)
          .createSignedUrls(missing, SIGNED_URL_SECONDS)
        if (cancelled) return
        if (error) {
          setLinkError('Download links could not be prepared. Try again.')
          return
        }
        const entries = data ?? []
        if (entries.length === 0 || entries.some((entry) => !entry.signedUrl)) {
          setLinkError('Some download links could not be prepared.')
        }
        setSigned((previous) => {
          const next = { ...previous }
          for (const entry of entries) {
            if (entry.path && entry.signedUrl) next[entry.path] = entry.signedUrl
          }
          return next
        })
      } catch {
        if (!cancelled) {
          setLinkError('Download links could not be prepared. Try again.')
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [files, linkError, signed])

  const groups = useMemo(() => {
    const byMonth = new Map<string, ChatFileItem[]>()
    for (const file of [...files].sort(sortNewestFirst)) {
      const key = monthKey(file.createdAt)
      byMonth.set(key, [...(byMonth.get(key) ?? []), file])
    }
    return [...byMonth.entries()].map(([key, items]) => ({
      key,
      label: monthLabel(key),
      items,
    }))
  }, [files])

  if (files.length === 0) {
    return (
      <EmptyState
        className={className}
        icon={<Paperclip aria-hidden="true" strokeWidth={1.75} className="size-4" />}
        title="No files yet"
        description="Files posted in this channel appear here, grouped by month. Attach one from the composer to start the library."
      />
    )
  }

  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2 px-1 pb-2">
        <p className="text-[11px] font-semibold tracking-wide text-ink-400 uppercase">
          {files.length} {files.length === 1 ? 'file' : 'files'}
        </p>
        {linkError ? (
          <button
            type="button"
            onClick={() => setLinkError(null)}
            className="text-[11px] font-medium text-ink underline underline-offset-2 hover:text-ink-700"
          >
            Retry download links
          </button>
        ) : null}
      </div>

      <div className="space-y-4">
        {groups.map((group) => (
          <section key={group.key} aria-label={group.label}>
            <h3 className="px-1 pb-1 text-[11px] font-semibold tracking-wide text-ink-400 uppercase">
              {group.label}
            </h3>
            <ul className="divide-y divide-line rounded-sm border border-line bg-surface">
              {group.items.map((file) => {
                const url =
                  file.url ?? (file.storagePath ? signed[file.storagePath] : null) ?? null
                const Icon = iconFor(file)
                return (
                  <li
                    key={file.id}
                    className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-paper/60"
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-xs border border-line bg-paper text-ink-400"
                    >
                      <Icon strokeWidth={1.75} className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] text-ink" title={file.fileName}>
                        {file.fileName}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink-400">
                        <span className="tnum">{formatFileSize(file.sizeBytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{file.authorName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tnum">{istDate(file.createdAt)}</span>
                      </p>
                    </div>
                    {url ? (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer noopener"
                        download={file.fileName}
                        aria-label={`Download ${file.fileName}`}
                        className={buttonVariants({
                          variant: 'outline',
                          size: 'sm',
                          className: 'shrink-0',
                        })}
                      >
                        <Download
                          aria-hidden="true"
                          strokeWidth={1.75}
                          className="size-3.5"
                        />
                        <span className="sr-only sm:not-sr-only">Download</span>
                      </a>
                    ) : file.storagePath && !linkError ? (
                      <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-ink-400">
                        <LoaderCircle
                          aria-hidden="true"
                          strokeWidth={1.75}
                          className="size-3.5 animate-spin"
                        />
                        Preparing…
                      </span>
                    ) : (
                      <span className="shrink-0 text-[11px] text-ink-400">
                        Link unavailable
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
