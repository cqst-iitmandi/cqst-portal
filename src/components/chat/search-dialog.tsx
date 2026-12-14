'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { MessageSquare, Search, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { istStamp } from '@/lib/datetime'
import { searchChatAction } from '@/server/actions/chat'
import type { ChatSearchHit } from '@/server/queries/chat'

const DEBOUNCE_MS = 300
/** One letter matches most of the archive; two is the first useful query. */
const MIN_QUERY = 2

export interface SearchChannelOption {
  id: string
  name: string
}

export interface SearchDialogProps {
  open: boolean
  onClose: () => void
  /** Channels the caller can see, for the optional filter. */
  channels: readonly SearchChannelOption[]
  initialChannelId?: string | null
}

interface SearchResult {
  /** Channel plus query the hits belong to, so a stale list is never shown. */
  key: string
  status: 'ready' | 'error'
  hits: ChatSearchHit[]
  message: string | null
}

function requestKeyFor(channelId: string, query: string): string {
  return `${channelId}\u0000${query}`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Distinct query terms long enough to be worth marking. */
function highlightTerms(query: string): string[] {
  const seen = new Set<string>()
  for (const term of query.toLowerCase().split(/\s+/)) {
    if (term.length >= 2) seen.add(term)
  }
  return [...seen]
}

/**
 * Marks the matched terms inside a snippet. React escapes every string, so the
 * highlight never becomes HTML: `dangerouslySetInnerHTML` is not used anywhere
 * in this component.
 */
function HighlightedText({ text, query }: { text: string; query: string }) {
  const terms = highlightTerms(query)
  if (terms.length === 0) return <>{text}</>

  const splitter = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi')
  const matcher = new RegExp(`^(?:${terms.map(escapeRegExp).join('|')})$`, 'i')

  return (
    <>
      {text.split(splitter).map((part, index) =>
        matcher.test(part) ? (
          <mark
            // Parts are positional and the list is never reordered.
            key={`${index}-${part}`}
            className="rounded-[2px] bg-gold-100 px-0.5 text-ink"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}

function hrefFor(hit: ChatSearchHit): string {
  const channel = `channel=${encodeURIComponent(hit.channelId)}`
  return hit.rootId
    ? `/chat?${channel}&thread=${encodeURIComponent(hit.rootId)}`
    : `/chat?${channel}`
}

/**
 * Modal search over the channels the caller can see. The query is debounced,
 * results are grouped by channel, and a reply opens its thread.
 */
export function SearchDialog({
  open,
  onClose,
  channels,
  initialChannelId,
}: SearchDialogProps) {
  // Mounting the body only while open gives every opening a clean slate
  // without a "reset state when the prop changes" effect.
  if (!open) return null
  return (
    <SearchDialogBody
      onClose={onClose}
      channels={channels}
      initialChannelId={initialChannelId ?? ''}
    />
  )
}

function SearchDialogBody({
  onClose,
  channels,
  initialChannelId,
}: {
  onClose: () => void
  channels: readonly SearchChannelOption[]
  initialChannelId: string
}) {
  const router = useRouter()
  const panelRef = useRef<HTMLDivElement>(null)
  const flushRef = useRef(false)
  const [query, setQuery] = useState('')
  const [channelId, setChannelId] = useState(initialChannelId)
  const [result, setResult] = useState<SearchResult | null>(null)
  // Enter re-runs the search immediately instead of waiting out the debounce.
  const [flushTick, setFlushTick] = useState(0)

  useFocusTrap(panelRef)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [onClose])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < MIN_QUERY) return

    const key = requestKeyFor(channelId, trimmed)
    const delay = flushRef.current ? 0 : DEBOUNCE_MS
    flushRef.current = false
    let cancelled = false

    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await searchChatAction({
            query: trimmed,
            channelId: channelId || undefined,
          })
          if (cancelled) return
          setResult(
            response.ok
              ? { key, status: 'ready', hits: response.results, message: null }
              : { key, status: 'error', hits: [], message: response.message },
          )
        } catch {
          if (cancelled) return
          setResult({
            key,
            status: 'error',
            hits: [],
            message:
              'Search did not reach the server. Check the connection and try again.',
          })
        }
      })()
    }, delay)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [channelId, flushTick, query])

  const trimmed = query.trim()
  const currentKey = requestKeyFor(channelId, trimmed)
  const searchable = trimmed.length >= MIN_QUERY
  const stale = result !== null && result.key !== currentKey
  const hits = result?.hits ?? []
  const loading = searchable && (result === null || stale)
  const failed = searchable && !stale && result?.status === 'error'
  const ready = searchable && !stale && result?.status === 'ready'
  const empty = ready && hits.length === 0

  const groups = useMemo(() => {
    if (!ready || !result) return []
    const byChannel = new Map<
      string,
      { channelId: string; channelName: string; hits: ChatSearchHit[] }
    >()
    for (const hit of result.hits) {
      const group = byChannel.get(hit.channelId)
      if (group) group.hits.push(hit)
      else
        byChannel.set(hit.channelId, {
          channelId: hit.channelId,
          channelName: hit.channelName,
          hits: [hit],
        })
    }
    return [...byChannel.values()]
  }, [ready, result])

  function openHit(hit: ChatSearchHit) {
    router.push(hrefFor(hit))
    onClose()
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    flushRef.current = true
    setFlushTick((tick) => tick + 1)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[10vh]">
      <button
        type="button"
        aria-label="Close search"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onClose}
        className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-search-title"
        className="animate-fade relative flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2
            id="chat-search-title"
            className="flex items-center gap-2 font-display text-base text-ink"
          >
            <Search
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 text-gold-700"
            />
            Search messages
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="flex size-8 items-center justify-center rounded-xs text-ink-400 transition-colors hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
          >
            <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="space-y-2 border-b border-line px-4 py-3">
          <div className="flex gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search posts and replies…"
              aria-label="Search messages"
              autoFocus
              autoComplete="off"
              maxLength={200}
              className="flex-1"
            />
            <Button type="submit" variant="outline" size="md" disabled={!searchable}>
              Search
            </Button>
          </div>
          <div className="flex items-center gap-2 text-[12px] text-ink-500">
            <span className="shrink-0">In</span>
            <Select
              value={channelId}
              onChange={(event) => setChannelId(event.target.value)}
              aria-label="Filter search by channel"
              className="h-8 max-w-xs text-[13px]"
            >
              <option value="">All channels</option>
              {channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channel.name}
                </option>
              ))}
            </Select>
          </div>
        </form>

        <div className="min-h-24 flex-1 overflow-y-auto px-2 py-2">
          <p role="status" aria-live="polite" className="sr-only">
            {loading
              ? 'Searching'
              : empty
                ? 'No matching messages'
                : ready
                  ? `${hits.length} results`
                  : ''}
          </p>

          {!searchable ? (
            <p className="px-3 py-6 text-center text-[12px] text-ink-400">
              Type at least {MIN_QUERY} characters. Only posts in channels you can see are
              searched.
            </p>
          ) : null}

          {loading ? (
            <p className="px-3 py-2 text-[12px] text-ink-400">Searching…</p>
          ) : null}

          {failed ? (
            <div
              role="alert"
              className="mx-1 my-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-ink"
            >
              <p>{result?.message ?? 'Search failed.'}</p>
              <button
                type="button"
                onClick={() => {
                  flushRef.current = true
                  setFlushTick((tick) => tick + 1)
                }}
                className="mt-1 text-[12px] font-medium text-ink underline underline-offset-2 hover:text-ink-700"
              >
                Try again
              </button>
            </div>
          ) : null}

          {empty ? (
            <p className="px-3 py-6 text-center text-[12px] text-ink-400">
              No post matches “{trimmed}”.
            </p>
          ) : null}

          {groups.length > 0 ? (
            <ul className="space-y-3">
              {groups.map((group) => (
                <li key={group.channelId}>
                  <p className="px-3 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-ink-400 uppercase">
                    {group.channelName}
                    <span className="tnum ml-1.5 font-mono text-[10px]">
                      {group.hits.length}
                    </span>
                  </p>
                  <ul>
                    {group.hits.map((hit) => (
                      <li key={hit.id}>
                        <button
                          type="button"
                          onClick={() => openHit(hit)}
                          className="flex w-full items-start gap-2 rounded-xs px-3 py-2 text-left transition-colors hover:bg-paper focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
                        >
                          <MessageSquare
                            aria-hidden="true"
                            strokeWidth={1.75}
                            className="mt-0.5 size-3.5 shrink-0 text-ink-300"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-ink-400">
                              <span className="font-medium text-ink-600">
                                {hit.authorName}
                              </span>
                              {hit.createdAt ? (
                                <span className="tnum">{istStamp(hit.createdAt)}</span>
                              ) : null}
                              {hit.rootId ? (
                                <span className="text-gold-700">in a thread</span>
                              ) : null}
                            </span>
                            <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-600">
                              <HighlightedText text={hit.body} query={trimmed} />
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2 text-[11px] text-ink-400">
          <span>Esc to close · Enter to search now</span>
          {ready && !empty ? (
            <span className="tnum">
              {hits.length} {hits.length === 1 ? 'result' : 'results'}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}
