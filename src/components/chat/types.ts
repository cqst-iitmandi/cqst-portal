/**
 * Serialisable view models for the chat workspace.
 *
 * The server page maps `src/server/queries/chat.ts` rows into these plain
 * objects before they cross into the client shell. Nothing here carries a
 * Supabase client, a Date, a Map or a signed-in session; every panel — rail,
 * channel, thread — reads the same shapes, so a change to a query lands in one
 * place instead of being re-guessed per component.
 *
 * Types only: no runtime import of this module is needed.
 */

/** `dm`/`group_dm` are direct conversations; the rest live inside a team. */
export type ChatChannelKind = 'standard' | 'private' | 'dm' | 'group_dm'

export type ChatTab = 'posts' | 'files'

export type ChatPresenceStatus = 'online' | 'away' | 'offline'

/** The compact, PII-free directory row used by every people picker. */
export interface ChatPerson {
  id: string
  fullName: string
}

export interface ChatMember extends ChatPerson {
  role: 'owner' | 'member'
}

export interface ChatReaction {
  emoji: string
  count: number
  /** True when the signed-in person is one of the reactors. */
  mine: boolean
}

export interface ChatAttachment {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  /** Time-limited signed URL; `null` when storage refused the read. */
  url: string | null
}

/** A channel row in the rail. Post counts are already scoped by RLS. */
export interface ChatSidebarChannel {
  id: string
  kind: ChatChannelKind
  /** Channel name; `null` for a direct message, whose label is its people. */
  name: string | null
  /** Participants of a `dm`/`group_dm`; empty for a team channel. */
  people: ChatPerson[]
  unreadCount: number
  muted: boolean
  archived: boolean
  lastMessageAt: string | null
  lastMessagePreview: string | null
}

export interface ChatSidebarTeam {
  id: string
  name: string
  visibility: 'public' | 'private'
  /** The caller's team role; `null` when they only read a public team. */
  role: 'owner' | 'member' | null
  joined: boolean
  /**
   * The team roster as the caller may see it, for the private-channel member
   * picker. Empty for a private team the caller is not in (RLS hides it).
   */
  memberIds: string[]
  channels: ChatSidebarChannel[]
}

export interface ChatSidebarData {
  teams: ChatSidebarTeam[]
  directMessages: ChatSidebarChannel[]
  /** Own unread rows only, summed for the workspace badge. */
  unreadTotal: number
  /** Active directory of the caller's organisation, for the pickers. */
  directory: ChatPerson[]
}

/** One post or reply. Replies never nest past their root. */
export interface ChatPost {
  id: string
  channelId: string
  parentId: string | null
  author: ChatPerson
  body: string
  subject: string | null
  importance: 'normal' | 'high' | 'urgent'
  kind: 'message' | 'system'
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  replyCount: number
  reactions: ChatReaction[]
  attachments: ChatAttachment[]
  pinned: boolean
  /** Author is the caller. */
  mine: boolean
  canEdit: boolean
  canDelete: boolean
  /** The caller mentioned in this post. */
  mentionsMe: boolean
}

/** Everything the channel header, members panel and settings need, once. */
export interface ChatChannelView {
  id: string
  kind: ChatChannelKind
  /** `null` for a direct message; the UI labels it from `people`. */
  name: string | null
  topic: string | null
  teamId: string | null
  teamName: string | null
  /** ISO timestamp when archived; those channels are read-only. */
  archivedAt: string | null
  memberCount: number
  members: ChatMember[]
  /** For a direct message: the people in it, the caller included. */
  people: ChatPerson[]
  pinned: ChatPost[]
  canPost: boolean
  canManage: boolean
  isMember: boolean
  muted: boolean
  /** `chat_channel_members.muted_until` for the caller, when known. */
  mutedUntil?: string | null
  unreadCount: number
}

export interface ChatThreadView {
  channelId: string
  root: ChatPost
  replies: ChatPost[]
  canPost: boolean
}

/** A keyset page of posts, newest window first. */
export interface ChatPostPage {
  posts: ChatPost[]
  hasMore: boolean
}

/** One attachment in the Files tab, with its signed link already resolved. */
export interface ChatFileRow {
  id: string
  messageId: string
  fileName: string
  sizeBytes: number
  url: string | null
  createdAt: string
  authorName: string
}
