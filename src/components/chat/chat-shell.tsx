'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Menu, MessageSquare, X } from 'lucide-react'

import { EmptyState } from '@/components/ui/empty-state'
import { InlineError } from '@/components/ui/inline-error'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { cn } from '@/lib/utils'
import { markChannelReadAction } from '@/server/actions/chat'
import { ChannelSettings } from './channel-settings'
import { ChannelView } from './channel-view'
import { chatCopy } from './copy'
import { CreateChannelDialog } from './create-channel-dialog'
import { CreateTeamDialog } from './create-team-dialog'
import { DmDialog } from './dm-dialog'
import { MembersPanel } from './members-panel'
import { SearchDialog } from './search-dialog'
import { ChatSidebar, directMessageLabel } from './sidebar'
import { ThreadPane } from './thread-pane'
import { useChatRealtime } from './use-chat-realtime'
import type {
  ChatChannelView,
  ChatFileRow,
  ChatPerson,
  ChatPost,
  ChatSidebarData,
  ChatTab,
  ChatThreadView,
} from './types'

/** What the shell is about to show; every field becomes a search param. */
interface Selection {
  channel?: string | null
  thread?: string | null
  tab?: ChatTab
  /** Keyset cursor: the window ends at this timestamp. */
  before?: string | null
  /** Tie-breaker of the keyset cursor. */
  beforeId?: string | null
}

function chatHref(selection: Selection): string {
  const params = new URLSearchParams()
  if (selection.channel) params.set('channel', selection.channel)
  if (selection.thread) params.set('thread', selection.thread)
  if (selection.tab && selection.tab !== 'posts') params.set('tab', selection.tab)
  if (selection.before) params.set('before', selection.before)
  if (selection.beforeId) params.set('beforeId', selection.beforeId)
  const query = params.toString()
  return query ? `/chat?${query}` : '/chat'
}

type Panel =
  | { kind: 'create-team' }
  | { kind: 'create-channel'; teamId: string }
  | { kind: 'new-dm' }
  | { kind: 'search' }
  | { kind: 'members' }
  | { kind: 'settings' }
  | null

export interface ChatShellProps {
  currentUser: { id: string; fullName: string }
  /** Active organisation; presence is skipped when the session has none. */
  orgId: string | null
  sidebar: ChatSidebarData
  activeChannelId: string | null
  /** `null` with `channelError` set means the channel could not be opened. */
  channel: ChatChannelView | null
  channelError: 'missing' | 'failed' | null
  posts: ChatPost[]
  hasMorePosts: boolean
  /** The post window itself failed; the channel header is still valid. */
  postsError: boolean
  /** Keyset cursor for the next older page; `null` at the start of the channel. */
  olderCursor: { createdAt: string; id: string } | null
  /** The post window ends at an older cursor (`before` in the URL). */
  viewingOlder: boolean
  /** Signed channel attachments for the Files tab. */
  files: ChatFileRow[]
  /** Requested thread, whether or not its rows loaded. */
  threadId: string | null
  thread: ChatThreadView | null
  threadError: boolean
  tab: ChatTab
  /** The account itself cannot post (on hold / alumni). */
  readOnly: boolean
  canCreateTeam: boolean
  /** The directory read failed, so the people pickers are empty. */
  peopleError: boolean
}

/**
 * The three-pane workspace: rail, conversation, thread.
 *
 * Selection lives in the URL (`channel`, `thread`, `tab`, `before`), so a
 * refresh, a back button and a shared link all land on the same conversation.
 * The shell owns navigation and dialog mounting; each pane renders what the
 * server already resolved and never fetches a second copy of it.
 *
 * Responsive: the rail is a drawer below `md`, the thread is an overlay sheet
 * below `lg`, and the conversation takes the full width in between. Focus order
 * follows the DOM — rail, conversation, thread — which is also reading order.
 */
export function ChatShell({
  currentUser,
  orgId,
  sidebar,
  activeChannelId,
  channel,
  channelError,
  posts,
  hasMorePosts,
  postsError,
  olderCursor,
  viewingOlder,
  files,
  threadId,
  thread,
  threadError,
  tab,
  readOnly,
  canCreateTeam,
  peopleError,
}: ChatShellProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [panel, setPanel] = useState<Panel>(null)
  const [railOpen, setRailOpen] = useState(false)
  const railRef = useRef<HTMLDivElement>(null)
  useFocusTrap(railRef, railOpen)

  const navigate = useCallback(
    (selection: Selection) => {
      startTransition(() => {
        router.push(chatHref(selection), { scroll: false })
      })
      setRailOpen(false)
    },
    [router, startTransition],
  )

  const selectChannel = useCallback(
    (channelId: string) => navigate({ channel: channelId, tab }),
    [navigate, tab],
  )
  const openThread = useCallback(
    (rootId: string) => navigate({ channel: activeChannelId, thread: rootId, tab }),
    [navigate, activeChannelId, tab],
  )
  const closeThread = useCallback(
    () => navigate({ channel: activeChannelId, tab }),
    [navigate, activeChannelId, tab],
  )
  const changeTab = useCallback(
    (next: ChatTab) =>
      navigate({ channel: activeChannelId, thread: threadId, tab: next }),
    [navigate, activeChannelId, threadId],
  )
  const loadOlder = useCallback(() => {
    if (!olderCursor) return
    navigate({
      channel: activeChannelId,
      tab,
      before: olderCursor.createdAt,
      beforeId: olderCursor.id,
    })
  }, [navigate, activeChannelId, tab, olderCursor])
  const backToLatest = useCallback(
    () => navigate({ channel: activeChannelId, tab }),
    [navigate, activeChannelId, tab],
  )

  // Presence and typing, plus a debounced refresh on every row change so the
  // server stays the one place that decides what is visible.
  const realtime = useChatRealtime({
    orgId: orgId ?? '',
    channelId: channel?.id ?? null,
    userId: currentUser.id,
    name: currentUser.fullName,
  })

  const channelUnread = channel?.unreadCount ?? 0
  const readChannelId = channel?.id ?? null
  const markedRead = useRef(new Set<string>())
  useEffect(() => {
    if (!readChannelId || channelUnread === 0 || markedRead.current.has(readChannelId)) {
      return
    }
    markedRead.current.add(readChannelId)
    void markChannelReadAction({ channelId: readChannelId }).catch(() => {
      // A failed mark-read is not worth an error: the badge survives and the
      // next visit tries again.
    })
  }, [readChannelId, channelUnread])

  // The drawer is modal below `md`: lock the page and let Escape close it.
  useEffect(() => {
    if (!railOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setRailOpen(false)
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [railOpen])

  const nameById = useMemo(() => {
    const names = new Map<string, string>()
    for (const team of sidebar.teams) {
      for (const item of team.channels) {
        for (const person of item.people) names.set(person.id, person.fullName)
      }
    }
    for (const item of sidebar.directMessages) {
      for (const person of item.people) names.set(person.id, person.fullName)
    }
    if (channel) {
      for (const member of channel.members) names.set(member.id, member.fullName)
    }
    return names
  }, [sidebar, channel])

  const typingNames = useMemo(
    () =>
      [...realtime.typingUserIds]
        .map((id) => nameById.get(id))
        .filter((name): name is string => name !== undefined),
    [realtime.typingUserIds, nameById],
  )

  /** Channels the search dialog can scope to, named the way the rail names them. */
  const searchChannels = useMemo(() => {
    const rows: Array<{ id: string; name: string }> = []
    for (const team of sidebar.teams) {
      for (const item of team.channels) {
        rows.push({ id: item.id, name: item.name ?? team.name })
      }
    }
    for (const item of sidebar.directMessages) {
      rows.push({ id: item.id, name: directMessageLabel(item, currentUser.id) })
    }
    return rows
  }, [sidebar, currentUser.id])

  const activeTeam = channel?.teamId
    ? sidebar.teams.find((team) => team.id === channel.teamId)
    : undefined
  const isTeamOwner = activeTeam?.role === 'owner'

  // Team rosters are ids in the rail; the pickers need full directory rows.
  const peopleById = useMemo(
    () => new Map(sidebar.directory.map((person) => [person.id, person])),
    [sidebar.directory],
  )
  function peopleForTeam(team: { memberIds: readonly string[] } | null | undefined): ChatPerson[] {
    if (!team) return []
    return team.memberIds
      .map((id) => peopleById.get(id))
      .filter((person): person is ChatPerson => person !== undefined)
  }

  const createChannelTeam =
    panel?.kind === 'create-channel'
      ? (sidebar.teams.find((team) => team.id === panel.teamId) ?? null)
      : null

  const renderSidebar = (onClose?: () => void) => (
    <ChatSidebar
      data={sidebar}
      activeChannelId={activeChannelId}
      onlineUserIds={realtime.onlineUserIds}
      currentUserId={currentUser.id}
      canCreateTeam={canCreateTeam}
      peopleError={peopleError}
      onSelectChannel={selectChannel}
      onCreateTeam={() => setPanel({ kind: 'create-team' })}
      onCreateChannel={(teamId) => setPanel({ kind: 'create-channel', teamId })}
      onNewChat={() => setPanel({ kind: 'new-dm' })}
      onSearch={() => setPanel({ kind: 'search' })}
      onClose={onClose}
    />
  )

  return (
    <>
      <div
        className={cn(
          'relative flex h-[calc(100dvh-8rem)] min-h-[30rem] overflow-hidden rounded-sm border border-line bg-surface',
          'lg:h-[calc(100dvh-9rem)]',
        )}
      >
        {pending ? (
          <span
            role="status"
            className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-gold"
          >
            <span className="sr-only">Loading conversation</span>
          </span>
        ) : null}

        <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-paper md:flex">
          {renderSidebar()}
        </aside>

        {channel && !channelError ? (
          <ChannelView
            channel={channel}
            posts={posts}
            hasMorePosts={hasMorePosts}
            postsError={postsError}
            loadingOlder={pending}
            files={files}
            viewingOlder={viewingOlder}
            activeTab={tab}
            threadId={threadId}
            typingNames={typingNames}
            onTyping={() => realtime.setTyping(channel.id)}
            currentUserId={currentUser.id}
            readOnly={readOnly}
            onTabChange={changeTab}
            onOpenThread={openThread}
            onCloseThread={closeThread}
            onLoadOlder={loadOlder}
            onBackToLatest={backToLatest}
            onOpenSearch={() => setPanel({ kind: 'search' })}
            onOpenSettings={() => setPanel({ kind: 'settings' })}
            onOpenMembers={() => setPanel({ kind: 'members' })}
            onOpenRail={() => setRailOpen(true)}
          />
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="shrink-0 border-b border-line px-3 py-3 md:hidden">
              <button
                type="button"
                onClick={() => setRailOpen(true)}
                aria-label="Open conversations"
                className="flex size-8 items-center justify-center rounded-xs text-ink-500 hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
              >
                <Menu aria-hidden="true" strokeWidth={1.75} className="size-5" />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              {channelError ? (
                <InlineError
                  className="w-full max-w-md"
                  title={
                    channelError === 'missing'
                      ? chatCopy.errors.notFound
                      : chatCopy.errors.loadFailed
                  }
                  description={
                    channelError === 'missing'
                      ? 'It may have been archived, or you may no longer be a member. Choose another conversation in the rail.'
                      : 'The conversation did not come back from the database. Nothing has been changed.'
                  }
                  retryHref={
                    activeChannelId ? `/chat?channel=${activeChannelId}` : '/chat'
                  }
                />
              ) : (
                <EmptyState
                  icon={<MessageSquare aria-hidden="true" className="size-5" />}
                  title="No conversation open"
                  description="Pick a channel or a direct message, or start a new one from the rail."
                />
              )}
            </div>
          </div>
        )}

        {threadId ? (
          <>
            {/* Mobile sheet backdrop: not a control in the accessibility tree;
                Escape, the pane's close button and the header toggle close it. */}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={closeThread}
              className="absolute inset-0 z-20 h-full w-full cursor-default bg-ink-900/40 lg:hidden"
            />
            <div className="absolute inset-y-0 right-0 z-30 flex w-[min(26rem,92vw)] flex-col border-l border-line bg-surface shadow-modal lg:static lg:z-auto lg:w-[22rem] lg:shrink-0 lg:shadow-none">
              {thread && !threadError ? (
                <ThreadPane
                  thread={thread}
                  currentUserId={currentUser.id}
                  readOnly={readOnly}
                  isManager={channel?.canManage ?? false}
                  members={channel?.members ?? []}
                  onTyping={() => {
                    if (channel?.id) realtime.setTyping(channel.id)
                  }}
                  onClose={closeThread}
                />
              ) : (
                <div className="flex h-full flex-col">
                  <div className="flex shrink-0 items-center justify-between border-b border-line px-3 py-2">
                    <p className="text-[12px] font-semibold tracking-wide text-ink-400 uppercase">
                      {chatCopy.thread.title}
                    </p>
                    <button
                      type="button"
                      onClick={closeThread}
                      aria-label={chatCopy.thread.close}
                      className="flex size-8 items-center justify-center rounded-xs text-ink-400 hover:bg-ink-50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
                    >
                      <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
                    </button>
                  </div>
                  <div className="p-3">
                    <InlineError
                      title="That thread could not be loaded"
                      description="The replies did not come back from the database. The channel is intact."
                      retryHref={
                        activeChannelId ? `/chat?channel=${activeChannelId}` : '/chat'
                      }
                    />
                  </div>
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>

      {railOpen ? (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => setRailOpen(false)}
            className="absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
          />
          <div
            ref={railRef}
            id="chat-rail"
            role="dialog"
            aria-modal="true"
            aria-label="Conversations"
            className="absolute inset-y-0 left-0 flex w-[min(19rem,88vw)] flex-col border-r border-line bg-paper"
          >
            <div className="flex shrink-0 items-center justify-end border-b border-line px-2 py-2">
              <button
                type="button"
                onClick={() => setRailOpen(false)}
                aria-label="Close conversations"
                className="flex size-8 items-center justify-center rounded-xs text-ink-400 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              {renderSidebar(() => setRailOpen(false))}
            </div>
          </div>
        </div>
      ) : null}

      {panel?.kind === 'create-team' ? (
        <CreateTeamDialog people={sidebar.directory} onClose={() => setPanel(null)} />
      ) : null}

      <SearchDialog
        open={panel?.kind === 'search'}
        onClose={() => setPanel(null)}
        channels={searchChannels}
        initialChannelId={activeChannelId}
      />

      {panel?.kind === 'new-dm' ? (
        <DmDialog
          people={sidebar.directory.map((person) => ({
            id: person.id,
            full_name: person.fullName,
          }))}
          currentUserId={currentUser.id}
          onClose={() => setPanel(null)}
          onCreated={(channelId) => {
            setPanel(null)
            navigate({ channel: channelId, tab })
          }}
        />
      ) : null}

      {panel?.kind === 'create-channel' && createChannelTeam ? (
        <CreateChannelDialog
          teamId={createChannelTeam.id}
          teamName={createChannelTeam.name}
          people={peopleForTeam(createChannelTeam)}
          onClose={() => setPanel(null)}
        />
      ) : null}

      {panel?.kind === 'members' && channel ? (
        <MembersPanel
          channel={channel}
          directory={sidebar.directory}
          teamMembers={peopleForTeam(activeTeam)}
          viewerId={currentUser.id}
          isTeamOwner={isTeamOwner}
          onClose={() => setPanel(null)}
        />
      ) : null}

      {panel?.kind === 'settings' && channel ? (
        <ChannelSettings
          channel={channel}
          mutedUntil={channel.mutedUntil ?? null}
          onClose={() => setPanel(null)}
          onArchived={() => setPanel(null)}
        />
      ) : null}
    </>
  )
}
