'use client'

import { useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  Hash,
  Lock,
  Menu,
  MessageSquare,
  MessagesSquare,
  Pin,
  Search,
  Settings,
  Users,
} from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import { InlineError } from '@/components/ui/inline-error'
import { cn } from '@/lib/utils'
import { Composer } from './composer'
import { chatCopy } from './copy'
import { FilesTab } from './files-tab'
import { MessageList } from './message-list'
import { PinnedPanel } from './pinned-panel'
import type { ChatChannelView, ChatFileRow, ChatPost, ChatTab } from './types'

export interface ChannelViewProps {
  channel: ChatChannelView
  /** Newest keyset window, ascending. */
  posts: ChatPost[]
  hasMorePosts: boolean
  /** The read failed; the channel header is intact but the window is not. */
  postsError?: boolean
  loadingOlder?: boolean
  /** Attachments of the channel, newest first, with signed links. */
  files: ChatFileRow[]
  /** The window ends at a `before` cursor, so newer posts are not on screen. */
  viewingOlder: boolean
  activeTab: ChatTab
  threadId: string | null
  /** Names of people typing in this channel, already excluded to the caller. */
  typingNames: readonly string[]
  /** A keystroke in the composer; throttled by the realtime hook. */
  onTyping?: () => void
  currentUserId: string
  /** The account itself is read-only (on hold / alumni), not just the channel. */
  readOnly: boolean
  onTabChange: (tab: ChatTab) => void
  onOpenThread: (rootId: string) => void
  onCloseThread: () => void
  onLoadOlder: () => void
  onBackToLatest: () => void
  onOpenSearch: () => void
  onOpenSettings: () => void
  onOpenMembers: () => void
  onOpenRail: () => void
}

const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-xs text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold disabled:pointer-events-none disabled:opacity-40'

const TABS: ReadonlyArray<{ id: ChatTab; label: string }> = [
  { id: 'posts', label: chatCopy.channel.postsTab },
  { id: 'files', label: chatCopy.channel.filesTab },
]

/** Direct messages have no stored name; they are labelled by their people. */
function channelTitle(channel: ChatChannelView, currentUserId: string): string {
  if (channel.kind === 'dm' || channel.kind === 'group_dm') {
    const others = channel.people.filter((person) => person.id !== currentUserId)
    const people = others.length > 0 ? others : channel.people
    if (people.length > 0) {
      return people.map((person) => person.fullName).join(', ')
    }
    return channel.name ?? 'Direct message'
  }
  return channel.name ?? 'Channel'
}

/**
 * The conversation pane: header, Posts | Files tabs, posts with the composer,
 * and the pinned drawer. It fills the height the shell gives it, so only the
 * post list scrolls and the composer stays put.
 *
 * The Files tab is fed by the page's signed attachment read: the page signs
 * each file, so one the caller may no longer read arrives without a link and is
 * labelled unavailable rather than rendered as a dead anchor.
 */
export function ChannelView({
  channel,
  posts,
  hasMorePosts,
  postsError = false,
  loadingOlder = false,
  files,
  viewingOlder,
  activeTab,
  threadId,
  typingNames,
  onTyping,
  currentUserId,
  readOnly,
  onTabChange,
  onOpenThread,
  onCloseThread,
  onLoadOlder,
  onBackToLatest,
  onOpenSearch,
  onOpenSettings,
  onOpenMembers,
  onOpenRail,
}: ChannelViewProps) {
  const idPrefix = useId()
  const [pinnedOpen, setPinnedOpen] = useState(false)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const title = channelTitle(channel, currentUserId)
  const isDirect = channel.kind === 'dm' || channel.kind === 'group_dm'
  const archived = channel.archivedAt !== null
  const canPost = channel.canPost && !readOnly && !archived
  const latestThreadRoot =
    [...posts].reverse().find((post) => post.replyCount > 0) ?? null
  const threadOpen = threadId !== null

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    event.preventDefault()
    const last = TABS.length - 1
    let next = index
    if (event.key === 'ArrowRight') next = index >= last ? 0 : index + 1
    if (event.key === 'ArrowLeft') next = index <= 0 ? last : index - 1
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = last
    const target = TABS[next]
    if (!target) return
    onTabChange(target.id)
    tabRefs.current[next]?.focus()
  }

  return (
    <section
      aria-label={title}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface"
    >
      <header className="shrink-0 border-b border-line px-3 py-3 sm:px-4">
        <div className="flex items-start gap-2">
          <button
            type="button"
            onClick={onOpenRail}
            aria-label="Open conversations"
            className={cn(iconButton, 'md:hidden')}
          >
            <Menu aria-hidden="true" strokeWidth={1.75} className="size-5" />
          </button>

          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 items-center gap-1.5 font-display text-base leading-snug text-ink">
              {isDirect ? null : channel.kind === 'private' ? (
                <Lock
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-ink-400"
                />
              ) : (
                <Hash
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-ink-400"
                />
              )}
              <span className="truncate">{title}</span>
              {channel.kind === 'private' ? (
                <span className="sr-only">{chatCopy.channel.private}</span>
              ) : null}
            </h2>

            <p className="truncate text-[12px] text-ink-500">
              {channel.topic?.trim() || chatCopy.channel.topicFallback}
            </p>

            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-ink-400">
              {isDirect ? (
                <span className="inline-flex items-center gap-1">
                  <Users aria-hidden="true" strokeWidth={1.75} className="size-3" />
                  {chatCopy.channel.memberCount(channel.memberCount)}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onOpenMembers}
                  className="rounded-xs underline-offset-2 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
                >
                  {chatCopy.channel.memberCount(channel.memberCount)}
                </button>
              )}
              {channel.teamName ? <span>·</span> : null}
              {channel.teamName ? (
                <span className="truncate">{channel.teamName}</span>
              ) : null}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {channel.pinned.length > 0 ? (
              <button
                type="button"
                onClick={() => setPinnedOpen((open) => !open)}
                aria-expanded={pinnedOpen}
                aria-controls={`${idPrefix}-pinned`}
                aria-label={chatCopy.channel.pinned}
                title={chatCopy.channel.pinned}
                className={iconButton}
              >
                <Pin aria-hidden="true" strokeWidth={1.75} className="size-4" />
                <span className="ml-0.5 font-mono text-[10px] text-ink-400">
                  {channel.pinned.length}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => {
                if (threadOpen) {
                  onCloseThread()
                  return
                }
                if (latestThreadRoot) onOpenThread(latestThreadRoot.id)
              }}
              disabled={!threadOpen && latestThreadRoot === null}
              aria-pressed={threadOpen}
              aria-label={chatCopy.thread.title}
              title={chatCopy.thread.title}
              className={iconButton}
            >
              <MessagesSquare aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </button>

            <button
              type="button"
              onClick={onOpenSearch}
              aria-label={chatCopy.search.title}
              title={chatCopy.search.title}
              className={iconButton}
            >
              <Search aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </button>

            {channel.canManage ? (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label={chatCopy.channel.channelSettings}
                title={chatCopy.channel.channelSettings}
                className={iconButton}
              >
                <Settings aria-hidden="true" strokeWidth={1.75} className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        <div
          role="tablist"
          aria-label={`${title} views`}
          className="mt-3 flex gap-1 border-b border-line"
        >
          {TABS.map((tab, index) => {
            const selected = tab.id === activeTab
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  tabRefs.current[index] = element
                }}
                id={`${idPrefix}-tab-${tab.id}`}
                role="tab"
                type="button"
                aria-selected={selected}
                aria-controls={`${idPrefix}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold',
                  selected
                    ? 'border-gold-600 font-medium text-ink'
                    : 'border-transparent text-ink-500 hover:border-line-strong hover:text-ink',
                )}
              >
                {tab.label}
                {tab.id === 'files' && files.length > 0 ? (
                  <span className="ml-1.5 font-mono text-[10px] text-ink-400">
                    {files.length}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </header>

      {archived ? (
        <p
          role="status"
          className="shrink-0 border-b border-line bg-warning-soft/40 px-4 py-2 text-[12px] leading-relaxed text-ink-600"
        >
          {chatCopy.channel.archived}
        </p>
      ) : null}

      {pinnedOpen && channel.pinned.length > 0 ? (
        <div
          id={`${idPrefix}-pinned`}
          className="max-h-64 shrink-0 overflow-y-auto border-b border-line bg-paper"
        >
          <PinnedPanel
            posts={channel.pinned.map((post) => ({
              messageId: post.id,
              authorName: post.author.fullName,
              createdAt: post.createdAt,
              body: post.body,
              replyCount: post.replyCount,
            }))}
            canUnpin={channel.canManage}
            defaultOpen
          />
        </div>
      ) : null}

      {activeTab === 'posts' ? (
        <div
          id={`${idPrefix}-panel`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-posts`}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex min-h-0 flex-1 flex-col">
            {postsError ? (
              <div className="p-4">
                <InlineError
                  title={chatCopy.errors.messagesFailed}
                  description="Nothing has been changed. Reload this conversation to try again."
                  retryHref={`/chat?channel=${channel.id}`}
                />
              </div>
            ) : posts.length === 0 ? (
              <EmptyState
                icon={<MessageSquare aria-hidden="true" className="size-5" />}
                title={chatCopy.channel.emptyTitle}
                description={chatCopy.channel.emptyDescription}
              />
            ) : (
              <MessageList
                channelId={channel.id}
                posts={posts}
                currentUserId={currentUserId}
                isManager={channel.canManage}
                members={channel.members}
                hasMore={hasMorePosts}
                loadingOlder={loadingOlder}
                onLoadOlder={onLoadOlder}
                onOpenThread={onOpenThread}
              />
            )}
          </div>

          {viewingOlder ? (
            <div className="shrink-0 border-t border-line bg-paper px-4 py-2">
              <button
                type="button"
                onClick={onBackToLatest}
                className="text-[12px] font-medium text-ink-600 underline-offset-2 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
              >
                Back to the latest posts
              </button>
            </div>
          ) : null}

          <div
            aria-live="polite"
            className="min-h-[1.125rem] shrink-0 px-4 text-[11px] text-ink-500"
          >
            {typingNames.length === 0
              ? null
              : typingNames.length === 1
                ? `${typingNames[0]} ${chatCopy.presence.typing}`
                : typingNames.length <= 3
                  ? `${typingNames.join(', ')} are typing…`
                  : chatCopy.presence.typingSeveral}
          </div>

          <div className="shrink-0 px-3 pb-3 sm:px-4">
            <Composer
              channelId={channel.id}
              channelName={title}
              members={channel.members}
              canPost={canPost}
              placeholder={chatCopy.composer.placeholder}
              disabledReason={
                archived
                  ? chatCopy.channel.archived
                  : readOnly
                    ? chatCopy.composer.readOnly
                    : null
              }
              onTyping={onTyping}
            />
          </div>
        </div>
      ) : (
        <div
          id={`${idPrefix}-panel`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-files`}
          className="min-h-0 flex-1 overflow-y-auto p-3"
        >
          <FilesTab files={files} />
        </div>
      )}
    </section>
  )
}
