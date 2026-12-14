import type { Metadata } from 'next'

import { ChatShell } from '@/components/chat/chat-shell'
import type {
  ChatChannelView,
  ChatFileRow,
  ChatPerson,
  ChatPost,
  ChatSidebarChannel,
  ChatSidebarData,
  ChatTab,
  ChatThreadView,
} from '@/components/chat/types'
import { InlineError } from '@/components/ui/inline-error'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import {
  loadChannel,
  loadChannelPosts,
  loadChatFiles,
  loadChatSidebar,
  loadThread,
} from '@/server/queries/chat'

export const metadata: Metadata = { title: 'Chat' }

/** One keyset window; older pages are requested with the returned cursor. */
const POST_LIMIT = 30

/**
 * The shape a query row must have for the mapper below. Deliberately structural:
 * the read layer owns its row types, and this page only needs these fields, so
 * neither module has to import the other's interface.
 */
interface PostRow {
  id: string
  channelId: string
  parentId: string | null
  author: { id: string; fullName: string }
  body: string
  subject: string | null
  importance: 'normal' | 'high' | 'urgent'
  kind: 'message' | 'system'
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  replyCount: number
  reactions: { emoji: string; count: number; mine: boolean }[]
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number }[]
  pinned: boolean
  mentionsMe: boolean
}

/** A repeated query key is still one conversation, not an array. */
function single(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
}

/**
 * The read layer returns the post and the reader's rights as separate facts;
 * the client works on one flat object. `mine`, `canEdit` and `canDelete` are
 * decided here, once, from the session and the channel manager bit the query
 * already computed — never in the browser.
 */
function toPost(
  post: PostRow,
  viewerId: string,
  canManage: boolean,
  attachmentUrls: ReadonlyMap<string, string | null>,
): ChatPost {
  const mine = post.author.id === viewerId
  const deleted = post.deletedAt !== null
  return {
    id: post.id,
    channelId: post.channelId,
    parentId: post.parentId,
    author: { id: post.author.id, fullName: post.author.fullName },
    body: post.body,
    subject: post.subject,
    importance: post.importance,
    kind: post.kind,
    createdAt: post.createdAt,
    editedAt: post.editedAt,
    deletedAt: post.deletedAt,
    replyCount: post.replyCount,
    reactions: post.reactions,
    attachments: post.attachments.map((attachment) => ({
      ...attachment,
      url: attachmentUrls.get(attachment.id) ?? null,
    })),
    pinned: post.pinned,
    mine,
    canEdit: mine && !deleted,
    canDelete: !deleted && (mine || canManage),
    mentionsMe: post.mentionsMe,
  }
}

/**
 * Chat workspace.
 *
 * The page resolves every read the client shell needs — rail, open channel, its
 * newest post window, files, and an optional thread — with the caller's own
 * client, so RLS decides what exists. Only plain objects cross into the client:
 * no Supabase client, no session, no `Date`.
 *
 * A read that fails is rendered as an error, never as "no conversations": the
 * operator has to be able to tell an empty workspace from a broken query.
 */
export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{
    channel?: string | string[]
    thread?: string | string[]
    tab?: string | string[]
    before?: string | string[]
    beforeId?: string | string[]
  }>
}) {
  const session = await requirePageAccess('/chat')
  const params = await searchParams

  const requestedChannelId = single(params.channel) ?? null
  const requestedThreadId = single(params.thread) ?? null
  const before = single(params.before) ?? null
  const beforeId = single(params.beforeId) ?? null
  const cursor = before && beforeId ? { createdAt: before, id: beforeId } : null
  const tab: ChatTab = single(params.tab) === 'files' ? 'files' : 'posts'

  const supabase = await createClient()

  // The rail and the people directory are independent reads: a missing
  // directory must not hide the conversations that did load.
  const [sidebarResult, directoryResult] = await Promise.allSettled([
    loadChatSidebar(session),
    supabase
      .from('directory')
      .select('id, full_name')
      .order('full_name', { ascending: true })
      .limit(400),
  ])

  if (sidebarResult.status === 'rejected') {
    return (
      <div>
        <h1 className="sr-only">Chat</h1>
        <InlineError
          title="Chat could not be loaded"
          description="The workspace did not come back from the database. Nothing has been changed; try again."
          retryHref="/chat"
        />
      </div>
    )
  }

  const directory = directoryResult.status === 'fulfilled' ? directoryResult.value : null
  const peopleError = directory === null || directory.error !== null
  const directoryRows = peopleError ? [] : (directory?.data ?? [])
  const nameById = new Map(directoryRows.map((person) => [person.id, person.full_name]))

  const loadedSidebar = sidebarResult.value

  // A direct message is named by its people, not by a stored channel name, so
  // the participants are read once for the DM rows in the rail. RLS only exposes
  // the member list of a channel the caller can already see.
  const dmIds = loadedSidebar.directMessages.map((channel) => channel.id)
  const dmMembers =
    dmIds.length === 0
      ? []
      : ((
          await supabase
            .from('chat_channel_members')
            .select('channel_id, user_id')
            .in('channel_id', dmIds)
            .limit(400)
        ).data ?? [])

  const dmPeopleByChannel = new Map<string, ChatPerson[]>()
  for (const row of dmMembers) {
    if (row.user_id === session.id) continue
    const people = dmPeopleByChannel.get(row.channel_id) ?? []
    people.push({ id: row.user_id, fullName: nameById.get(row.user_id) ?? 'Member' })
    dmPeopleByChannel.set(row.channel_id, people)
  }

  const toSidebarChannel = (
    channel: (typeof loadedSidebar.directMessages)[number],
    people: ChatPerson[],
  ): ChatSidebarChannel => ({
    id: channel.id,
    kind: channel.kind,
    name: channel.name,
    people,
    unreadCount: channel.unreadCount,
    muted: channel.muted,
    archived: channel.archivedAt !== null,
    lastMessageAt: channel.lastMessageAt,
    lastMessagePreview: channel.lastMessage?.preview ?? null,
  })

  const sidebar: ChatSidebarData = {
    teams: loadedSidebar.teams.map((team) => ({
      id: team.id,
      name: team.name,
      visibility: team.visibility,
      role: team.role,
      joined: team.role !== null,
      memberIds: team.memberIds,
      channels: team.channels.map((channel) => toSidebarChannel(channel, [])),
    })),
    directMessages: loadedSidebar.directMessages.map((channel) =>
      toSidebarChannel(channel, dmPeopleByChannel.get(channel.id) ?? []),
    ),
    unreadTotal: loadedSidebar.unreadTotal,
    directory: directoryRows.map((person) => ({
      id: person.id,
      fullName: person.full_name,
    })),
  }

  const unreadById = new Map(
    [...sidebar.teams.flatMap((team) => team.channels), ...sidebar.directMessages].map(
      (channel) => [channel.id, channel.unreadCount],
    ),
  )

  const fallbackChannelId =
    sidebar.teams.flatMap((team) => team.channels)[0]?.id ??
    sidebar.directMessages[0]?.id ??
    null
  const activeChannelId = requestedChannelId ?? fallbackChannelId

  let channel: ChatChannelView | null = null
  let channelError: 'missing' | 'failed' | null = null
  let posts: ChatPost[] = []
  let hasMorePosts = false
  let olderCursor: { createdAt: string; id: string } | null = null
  let postsError = false
  let thread: ChatThreadView | null = null
  let threadError = false
  let files: ChatFileRow[] = []

  if (activeChannelId) {
    try {
      const loaded = await loadChannel(activeChannelId)
      if (!loaded) {
        channelError = 'missing'
      } else {
        const canManage = loaded.caller.canManage

        const [fileRows, postPage] = await Promise.all([
          loadChatFiles(activeChannelId).catch(() => []),
          loadChannelPosts(activeChannelId, {
            limit: POST_LIMIT,
            before: cursor,
          }).catch(() => null),
        ])

        const attachmentUrls = new Map(fileRows.map((file) => [file.id, file.url]))

        files = fileRows.map((file) => ({
          id: file.id,
          messageId: file.messageId,
          fileName: file.fileName,
          sizeBytes: file.sizeBytes,
          url: file.url,
          createdAt: file.uploadedAt,
          authorName: file.uploadedBy?.fullName ?? 'Member',
        }))

        channel = {
          id: loaded.channel.id,
          kind: loaded.channel.kind,
          name: loaded.channel.name,
          topic: loaded.channel.topic,
          teamId: loaded.channel.teamId,
          teamName: loaded.channel.teamName,
          archivedAt: loaded.channel.archivedAt,
          memberCount: loaded.members.length,
          members: loaded.members.map((member) => ({
            id: member.userId,
            fullName: member.fullName,
            role: member.role,
          })),
          people: loaded.members.map((member) => ({
            id: member.userId,
            fullName: member.fullName,
          })),
          pinned: loaded.pinned.map((post) =>
            toPost(post, session.id, canManage, attachmentUrls),
          ),
          canPost: loaded.caller.canPost,
          canManage,
          isMember:
            loaded.caller.role !== null ||
            loaded.members.some((member) => member.userId === session.id),
          muted: loaded.caller.mutedUntil !== null,
          mutedUntil: loaded.caller.mutedUntil,
          unreadCount: unreadById.get(loaded.channel.id) ?? 0,
        }

        if (postPage) {
          posts = postPage.posts.map((post) =>
            toPost(post, session.id, canManage, attachmentUrls),
          )
          hasMorePosts = postPage.hasMore
          olderCursor = postPage.nextCursor
        } else {
          postsError = true
        }

        if (requestedThreadId) {
          try {
            const loadedThread = await loadThread(requestedThreadId)
            if (loadedThread && loadedThread.channelId === channel.id) {
              thread = {
                channelId: channel.id,
                root: toPost(loadedThread.root, session.id, canManage, attachmentUrls),
                replies: loadedThread.replies.map((post) =>
                  toPost(post, session.id, canManage, attachmentUrls),
                ),
                canPost: loadedThread.canPost,
              }
            } else {
              threadError = true
            }
          } catch {
            threadError = true
          }
        }
      }
    } catch {
      channelError = 'failed'
    }
  }

  // A course-based account can read chat but not write; the channel itself may
  // also be archived. Both are read-only in the composer, never a hidden pane.
  const readOnly = session.status !== 'active'

  return (
    <div>
      <h1 className="sr-only">Chat</h1>
      <ChatShell
        currentUser={{ id: session.id, fullName: session.fullName }}
        orgId={session.orgId}
        sidebar={sidebar}
        activeChannelId={activeChannelId}
        channel={channel}
        channelError={channelError}
        posts={posts}
        hasMorePosts={hasMorePosts}
        postsError={postsError}
        olderCursor={olderCursor}
        viewingOlder={cursor !== null}
        files={files}
        threadId={requestedThreadId}
        thread={thread}
        threadError={threadError}
        tab={tab}
        readOnly={readOnly}
        canCreateTeam={!readOnly && session.orgId !== null}
        peopleError={peopleError}
      />
    </div>
  )
}
