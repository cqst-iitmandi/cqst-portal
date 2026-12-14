import 'server-only'

import { dmDisplayName, isDmKind } from '@/lib/chat/dm'
import { isChannelMuted, normaliseUnreadCount, totalUnread } from '@/lib/chat/unread'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'

/**
 * Chat read layer.
 *
 * Every read uses the caller's own client, so RLS — not this module — decides
 * what is visible: a channel they cannot see returns no row and the UI renders
 * "unavailable", never an empty transcript. Columns are named explicitly (never
 * `select('*')`), and pagination is keyset on `(created_at, id)`, never offset:
 * a message written while someone scrolls back must not shift the page.
 *
 * This module returns rows and the caller's rights; the page flattens them into
 * the client view models in `src/components/chat/types.ts`, so no client, session
 * or `Date` crosses into a Client Component.
 */

type Db = Awaited<ReturnType<typeof createClient>>

export type ChatChannelKind = 'standard' | 'private' | 'dm' | 'group_dm'
export type ChatTeamRole = 'owner' | 'member'
export type ChatImportance = 'normal' | 'high' | 'urgent'

const MESSAGE_COLUMNS =
  'id, channel_id, parent_id, sender_id, body, subject, importance, kind, reply_count, last_reply_at, edited_at, deleted_at, created_at'

const CHANNEL_COLUMNS =
  'id, org_id, team_id, kind, name, topic, created_by, created_at, archived_at, last_message_at'

const PREVIEW_LENGTH = 140
const DEFAULT_PAGE_SIZE = 30
const THREAD_PAGE_LIMIT = 200
const SIGNED_URL_SECONDS = 300

// ── Shapes ──────────────────────────────────────────────────────────────────

export interface ChatAuthor {
  id: string
  fullName: string
  avatarPath: string | null
}

export interface ChatReactionSummary {
  emoji: string
  count: number
  mine: boolean
}

export interface ChatAttachmentSummary {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
}

export interface ChatPost {
  id: string
  channelId: string
  parentId: string | null
  author: ChatAuthor
  body: string
  subject: string | null
  importance: ChatImportance
  kind: 'message' | 'system'
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
  replyCount: number
  lastReplyAt: string | null
  reactions: ChatReactionSummary[]
  attachments: ChatAttachmentSummary[]
  pinned: boolean
  mentionsMe: boolean
}

export interface ChatCursor {
  createdAt: string
  id: string
}

export interface ChatPostPage {
  posts: ChatPost[]
  hasMore: boolean
  nextCursor: ChatCursor | null
}

export interface ChatChannelHeader {
  id: string
  kind: ChatChannelKind
  name: string | null
  topic: string | null
  teamId: string | null
  teamName: string | null
  orgId: string | null
  createdBy: string | null
  archivedAt: string | null
  lastMessageAt: string | null
  createdAt: string
}

export interface ChatChannelMember {
  userId: string
  fullName: string
  avatarPath: string | null
  /** Role on this channel; `member` for a team member of a standard channel. */
  role: ChatTeamRole
  /** Role on the team that owns the channel, when it belongs to one. */
  teamRole: ChatTeamRole | null
  lastReadAt: string | null
  mutedUntil: string | null
}

export interface ChatChannelView {
  channel: ChatChannelHeader
  members: ChatChannelMember[]
  pinned: ChatPost[]
  caller: {
    role: ChatTeamRole | null
    teamRole: ChatTeamRole | null
    canManage: boolean
    canPost: boolean
    mutedUntil: string | null
    lastReadAt: string | null
  }
}

export interface ChatSidebarChannel {
  id: string
  kind: ChatChannelKind
  name: string | null
  unreadCount: number
  muted: boolean
  archivedAt: string | null
  lastMessageAt: string | null
  lastMessage: {
    preview: string
    authorName: string
    createdAt: string
  } | null
}

export interface ChatSidebarTeam {
  id: string
  name: string
  visibility: 'public' | 'private'
  role: ChatTeamRole | null
  /**
   * The caller's view of the team roster, for the channel member picker.
   * Empty when the team is private and the caller is not a member: RLS hides
   * the roster, and the picker then offers nobody.
   */
  memberIds: string[]
  channels: ChatSidebarChannel[]
}

export interface ChatSidebar {
  teams: ChatSidebarTeam[]
  directMessages: ChatSidebarChannel[]
  unreadTotal: number
}

export interface ChatThread {
  channelId: string
  root: ChatPost
  replies: ChatPost[]
  canPost: boolean
}

export interface ChatFileEntry {
  id: string
  messageId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  storagePath: string
  uploadedAt: string
  uploadedBy: ChatAuthor | null
  /** Short-lived signed link; null when storage refused or the object is gone. */
  url: string | null
}

export interface ChatSearchHit {
  id: string
  channelId: string
  channelName: string
  authorName: string
  /** The snippet the dialog renders (also exposed as `snippet`). */
  body: string
  snippet: string
  createdAt: string
  /** Root post id when the hit is a reply; `null` for a root post. */
  rootId: string | null
}

// ── Row shapes ──────────────────────────────────────────────────────────────

interface ChannelPick {
  id: string
  org_id: string | null
  team_id: string | null
  kind: string
  name: string | null
  topic: string | null
  created_by: string | null
  created_at: string
  archived_at: string | null
  last_message_at: string | null
}

interface MessagePick {
  id: string
  channel_id: string
  parent_id: string | null
  sender_id: string
  body: string
  subject: string | null
  importance: string
  kind: string
  reply_count: number
  last_reply_at: string | null
  edited_at: string | null
  deleted_at: string | null
  created_at: string
}

interface PersonPick {
  id: string
  full_name: string
  display_name?: string | null
}

interface AttachmentPick {
  id: string
  message_id: string
  storage_path: string
  file_name: string
  mime_type: string
  size_bytes: number
  uploaded_by: string
  created_at: string
}

// ── Narrowing and mapping ───────────────────────────────────────────────────

function toChannelKind(value: string | null | undefined): ChatChannelKind {
  if (
    value === 'private' ||
    value === 'dm' ||
    value === 'group_dm' ||
    value === 'standard'
  ) {
    return value
  }
  return 'standard'
}

function toImportance(value: string | null | undefined): ChatImportance {
  if (value === 'high' || value === 'urgent') return value
  return 'normal'
}

function toMessageKind(value: string | null | undefined): 'message' | 'system' {
  return value === 'system' ? 'system' : 'message'
}

function toRole(value: string | null | undefined): ChatTeamRole {
  return value === 'owner' ? 'owner' : 'member'
}

function personName(person: PersonPick | undefined): string {
  return person?.display_name?.trim() || person?.full_name || 'Member'
}

function previewOf(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  if (flat.length <= PREVIEW_LENGTH) return flat
  return `${flat.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…`
}

/** `(created_at, id)` keyset cursor, encoded as `created_at|id` for a URL. */
export function encodeChatCursor(cursor: ChatCursor): string {
  return `${cursor.createdAt}|${cursor.id}`
}

export function parseChatCursor(raw: unknown): ChatCursor | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  const separator = raw.indexOf('|')
  if (separator <= 0) return null

  const createdAt = raw.slice(0, separator)
  const id = raw.slice(separator + 1)
  if (!Number.isFinite(Date.parse(createdAt))) return null
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  return { createdAt, id }
}

// ── Hydration ───────────────────────────────────────────────────────────────

interface HydrateOptions {
  viewerId: string
}

interface HydrateContext {
  people: Map<string, PersonPick>
  reactions: Map<string, ChatReactionSummary[]>
  attachments: Map<string, ChatAttachmentSummary[]>
  mentioned: Set<string>
  pinned: Set<string>
}

async function hydrateMessages(
  supabase: Db,
  rows: readonly MessagePick[],
  options: HydrateOptions,
): Promise<ChatPost[]> {
  if (rows.length === 0) return []

  const messageIds = [...new Set(rows.map((row) => row.id))]
  const senderIds = [...new Set(rows.map((row) => row.sender_id))]

  const [peopleResult, reactionsResult, attachmentsResult, mentionsResult, pinsResult] =
    await Promise.all([
      senderIds.length > 0
        ? supabase
            .from('directory')
            .select('id, full_name, display_name')
            .in('id', senderIds)
        : Promise.resolve({ data: [] as PersonPick[], error: null }),
      supabase
        .from('chat_reactions')
        .select('message_id, user_id, emoji')
        .in('message_id', messageIds),
      supabase
        .from('chat_attachments')
        .select('id, message_id, file_name, mime_type, size_bytes')
        .in('message_id', messageIds),
      supabase
        .from('chat_mentions')
        .select('message_id')
        .in('message_id', messageIds)
        .eq('user_id', options.viewerId),
      supabase.from('chat_pins').select('message_id').in('message_id', messageIds),
    ])

  const people = new Map<string, PersonPick>()
  for (const person of peopleResult.data ?? []) people.set(person.id, person)

  const reactionBuckets = new Map<string, Map<string, { count: number; mine: boolean }>>()
  for (const reaction of reactionsResult.data ?? []) {
    const bucket =
      reactionBuckets.get(reaction.message_id) ??
      new Map<string, { count: number; mine: boolean }>()
    const current = bucket.get(reaction.emoji) ?? { count: 0, mine: false }
    bucket.set(reaction.emoji, {
      count: current.count + 1,
      mine: current.mine || reaction.user_id === options.viewerId,
    })
    reactionBuckets.set(reaction.message_id, bucket)
  }

  const reactions = new Map<string, ChatReactionSummary[]>()
  for (const [messageId, bucket] of reactionBuckets) {
    reactions.set(
      messageId,
      [...bucket.entries()].map(([emoji, value]) => ({
        emoji,
        count: value.count,
        mine: value.mine,
      })),
    )
  }

  const attachments = new Map<string, ChatAttachmentSummary[]>()
  for (const attachment of attachmentsResult.data ?? []) {
    const list = attachments.get(attachment.message_id) ?? []
    list.push({
      id: attachment.id,
      fileName: attachment.file_name,
      mimeType: attachment.mime_type,
      sizeBytes: normaliseUnreadCount(attachment.size_bytes),
    })
    attachments.set(attachment.message_id, list)
  }

  const context: HydrateContext = {
    people,
    reactions,
    attachments,
    mentioned: new Set((mentionsResult.data ?? []).map((row) => row.message_id)),
    pinned: new Set((pinsResult.data ?? []).map((row) => row.message_id)),
  }

  return rows.map((row) => toPost(row, context))
}

function toPost(row: MessagePick, context: HydrateContext): ChatPost {
  const person = context.people.get(row.sender_id)
  return {
    id: row.id,
    channelId: row.channel_id,
    parentId: row.parent_id,
    author: {
      id: row.sender_id,
      fullName: personName(person),
      avatarPath:
        (person as (PersonPick & { avatar_path?: string | null }) | undefined)
          ?.avatar_path ?? null,
    },
    body: row.body,
    subject: row.subject,
    importance: toImportance(row.importance),
    kind: toMessageKind(row.kind),
    createdAt: row.created_at,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
    replyCount: normaliseUnreadCount(row.reply_count),
    lastReplyAt: row.last_reply_at,
    reactions: context.reactions.get(row.id) ?? [],
    attachments: context.attachments.get(row.id) ?? [],
    pinned: context.pinned.has(row.id),
    mentionsMe: context.mentioned.has(row.id),
  }
}

/** Short-lived links for attachment rows the caller can already see. */
async function signPaths(
  supabase: Db,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter((path) => path.length > 0))]
  if (unique.length === 0) return new Map()

  // The user client is tried first so the actor remains the caller when storage
  // enforces `can_view_chat_channel`; a deployment whose storage policy has not
  // landed yet falls back to the service client, and the paths are ones this
  // caller already read under RLS.
  try {
    const { data } = await supabase.storage
      .from('chat')
      .createSignedUrls(unique, SIGNED_URL_SECONDS)
    const map = new Map<string, string>()
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl) map.set(entry.path, entry.signedUrl)
    }
    if (map.size > 0) return map
  } catch {
    // Fall through to the service client.
  }

  try {
    const admin = createAdminClient()
    const { data } = await admin.storage
      .from('chat')
      .createSignedUrls(unique, SIGNED_URL_SECONDS)
    const map = new Map<string, string>()
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl) map.set(entry.path, entry.signedUrl)
    }
    return map
  } catch {
    return new Map()
  }
}

// ── Channel page ────────────────────────────────────────────────────────────

interface TeamPick {
  id: string
  name: string
  visibility: 'public' | 'private'
  archived_at: string | null
}

async function readTeam(supabase: Db, teamId: string): Promise<TeamPick | null> {
  const { data } = await supabase
    .from('chat_teams')
    .select('id, name, visibility, archived_at')
    .eq('id', teamId)
    .maybeSingle()

  if (!data) return null
  return {
    id: data.id,
    name: data.name,
    visibility: data.visibility === 'private' ? 'private' : 'public',
    archived_at: data.archived_at,
  }
}

async function teamRole(
  supabase: Db,
  teamId: string,
  userId: string,
): Promise<ChatTeamRole | null> {
  const { data } = await supabase
    .from('chat_team_members')
    .select('role')
    .eq('team_id', teamId)
    .eq('user_id', userId)
    .maybeSingle()
  return data ? toRole(data.role) : null
}

/**
 * The channel header, members, pinned posts and the caller's standing.
 * `null` means RLS did not show the channel; the page treats that exactly like
 * "not found" and reveals nothing.
 */
export async function loadChannel(channelId: string): Promise<ChatChannelView | null> {
  const session = await getSession()
  if (!session) return null

  const supabase = await createClient()
  const { data: channelRow, error } = await supabase
    .from('chat_channels')
    .select(CHANNEL_COLUMNS)
    .eq('id', channelId)
    .maybeSingle()

  if (error || !channelRow) return null
  const channel = channelRow as ChannelPick
  const kind = toChannelKind(channel.kind)

  const [team, callerRole, membershipResult] = await Promise.all([
    channel.team_id ? readTeam(supabase, channel.team_id) : Promise.resolve(null),
    channel.team_id
      ? teamRole(supabase, channel.team_id, session.id)
      : Promise.resolve(null),
    supabase
      .from('chat_channel_members')
      .select('user_id, role, last_read_at, muted_until')
      .eq('channel_id', channel.id),
  ])

  const memberships = membershipResult.data ?? []
  const callerMembership = memberships.find((row) => row.user_id === session.id) ?? null

  // A standard channel is visible to its whole team even when a person has no
  // channel row yet, so the member list starts from the team.
  const teamMembers = channel.team_id
    ? ((
        await supabase
          .from('chat_team_members')
          .select('user_id, role')
          .eq('team_id', channel.team_id)
      ).data ?? [])
    : []

  const roleByUser = new Map<string, ChatTeamRole>()
  const teamRoleByUser = new Map<string, ChatTeamRole>()
  const mutedByUser = new Map<string, string | null>()
  const readByUser = new Map<string, string | null>()
  for (const row of memberships) {
    roleByUser.set(row.user_id, toRole(row.role))
    mutedByUser.set(row.user_id, row.muted_until)
    readByUser.set(row.user_id, row.last_read_at)
  }
  for (const row of teamMembers) {
    teamRoleByUser.set(row.user_id, toRole(row.role))
    if (!roleByUser.has(row.user_id)) roleByUser.set(row.user_id, toRole(row.role))
  }

  const memberIds = [...roleByUser.keys()]
  const peopleResult =
    memberIds.length > 0
      ? await supabase
          .from('directory')
          .select('id, full_name, display_name')
          .in('id', memberIds)
      : { data: [] as PersonPick[], error: null }

  const people = new Map((peopleResult.data ?? []).map((row) => [row.id, row]))
  const members: ChatChannelMember[] = memberIds
    .map((userId) => ({
      userId,
      fullName: personName(people.get(userId)),
      avatarPath:
        (people.get(userId) as (PersonPick & { avatar_path?: string | null }) | undefined)
          ?.avatar_path ?? null,
      role: roleByUser.get(userId) ?? 'member',
      teamRole: teamRoleByUser.get(userId) ?? null,
      lastReadAt: readByUser.get(userId) ?? null,
      mutedUntil: mutedByUser.get(userId) ?? null,
    }))
    .sort((left, right) => left.fullName.localeCompare(right.fullName))

  const canManage =
    callerMembership?.role === 'owner' || callerRole === 'owner' || session.isSuperAdmin

  return {
    channel: {
      id: channel.id,
      kind,
      name: channel.name,
      topic: channel.topic,
      teamId: channel.team_id,
      teamName: team?.name ?? null,
      orgId: channel.org_id,
      createdBy: channel.created_by,
      archivedAt: channel.archived_at,
      lastMessageAt: channel.last_message_at,
      createdAt: channel.created_at,
    },
    members,
    pinned: await loadPinnedPosts(supabase, channel.id, { viewerId: session.id }),
    caller: {
      role: callerMembership ? toRole(callerMembership.role) : null,
      teamRole: callerRole,
      canManage,
      canPost: channel.archived_at === null && (team?.archived_at ?? null) === null,
      mutedUntil: callerMembership?.muted_until ?? null,
      lastReadAt: callerMembership?.last_read_at ?? null,
    },
  }
}

async function loadPinnedPosts(
  supabase: Db,
  channelId: string,
  options: HydrateOptions,
): Promise<ChatPost[]> {
  const { data: pins } = await supabase
    .from('chat_pins')
    .select('message_id')
    .eq('channel_id', channelId)
    .order('created_at', { ascending: false })
    .limit(50)

  const ids = (pins ?? []).map((row) => row.message_id)
  if (ids.length === 0) return []

  const { data: rows } = await supabase
    .from('chat_messages')
    .select(MESSAGE_COLUMNS)
    .in('id', ids)

  const posts = await hydrateMessages(supabase, (rows ?? []) as MessagePick[], options)
  const order = new Map(ids.map((id, index) => [id, index]))
  return posts.sort(
    (left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0),
  )
}

// ── Posts and threads ───────────────────────────────────────────────────────

export interface LoadPostsOptions {
  /** `(created_at, id)` of the oldest post already on screen. */
  before?: ChatCursor | string | null
  limit?: number
}

/**
 * The newest window of root posts for the channel, oldest-first so the list can
 * render top to bottom and only scroll to the bottom on first paint. Replies
 * live in `loadThread`; they are not part of this page.
 */
export async function loadChannelPosts(
  channelId: string,
  options: LoadPostsOptions = {},
): Promise<ChatPostPage> {
  const session = await getSession()
  if (!session) return { posts: [], hasMore: false, nextCursor: null }

  const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE_SIZE, 1), 100)
  const cursor =
    typeof options.before === 'string'
      ? parseChatCursor(options.before)
      : (options.before ?? null)

  const supabase = await createClient()
  let query = supabase
    .from('chat_messages')
    .select(MESSAGE_COLUMNS)
    .eq('channel_id', channelId)
    .is('parent_id', null)

  if (cursor) {
    query = query.or(
      `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`,
    )
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit + 1)

  if (error || !data) return { posts: [], hasMore: false, nextCursor: null }

  const hasMore = data.length > limit
  const windowRows = (data as MessagePick[]).slice(0, limit)
  const oldest = windowRows[windowRows.length - 1]
  const posts = await hydrateMessages(supabase, [...windowRows].reverse(), {
    viewerId: session.id,
  })

  return {
    posts,
    hasMore,
    nextCursor:
      hasMore && oldest ? { createdAt: oldest.created_at, id: oldest.id } : null,
  }
}

/** The root post and its replies, oldest reply first. */
export async function loadThread(rootId: string): Promise<ChatThread | null> {
  const session = await getSession()
  if (!session) return null

  const supabase = await createClient()
  const { data: rootRow, error } = await supabase
    .from('chat_messages')
    .select(MESSAGE_COLUMNS)
    .eq('id', rootId)
    .maybeSingle()

  if (error || !rootRow) return null
  const root = rootRow as MessagePick
  // A thread opens from a root post; a reply is not a thread.
  if (root.parent_id !== null) return null

  const { data: replyRows } = await supabase
    .from('chat_messages')
    .select(MESSAGE_COLUMNS)
    .eq('parent_id', root.id)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(THREAD_PAGE_LIMIT)

  const [rootPost] = await hydrateMessages(supabase, [root], { viewerId: session.id })
  if (!rootPost) return null

  const replies = await hydrateMessages(supabase, (replyRows ?? []) as MessagePick[], {
    viewerId: session.id,
  })
  const canPost = await channelCanPost(supabase, root.channel_id)

  return { channelId: root.channel_id, root: rootPost, replies, canPost }
}

async function channelCanPost(supabase: Db, channelId: string): Promise<boolean> {
  const { data: channel } = await supabase
    .from('chat_channels')
    .select('team_id, archived_at')
    .eq('id', channelId)
    .maybeSingle()

  if (!channel || channel.archived_at !== null) return false
  if (!channel.team_id) return true

  const { data: team } = await supabase
    .from('chat_teams')
    .select('archived_at')
    .eq('id', channel.team_id)
    .maybeSingle()

  return (team?.archived_at ?? null) === null
}

// ── Files ───────────────────────────────────────────────────────────────────

/**
 * Attachments on the channel's messages, newest first, each with a signed link.
 *
 * The attachment rows are read with the caller's client, so only files on a
 * message they can see are candidates; signing those exact paths cannot expose
 * a foreign object because the bucket stays private.
 */
export async function loadChatFiles(channelId: string): Promise<ChatFileEntry[]> {
  const session = await getSession()
  if (!session) return []

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('chat_attachments')
    .select(
      'id, message_id, file_name, mime_type, size_bytes, storage_path, uploaded_by, created_at, chat_messages!inner(channel_id)',
    )
    .eq('chat_messages.channel_id', channelId)
    .order('created_at', { ascending: false })
    .limit(100)

  if (error || !data) return []
  const rows = data as AttachmentPick[]

  const uploaderIds = [...new Set(rows.map((row) => row.uploaded_by))]
  const peopleResult =
    uploaderIds.length > 0
      ? await supabase
          .from('directory')
          .select('id, full_name, display_name')
          .in('id', uploaderIds)
      : { data: [] as PersonPick[], error: null }
  const people = new Map((peopleResult.data ?? []).map((row) => [row.id, row]))

  const signed = await signPaths(
    supabase,
    rows.map((row) => row.storage_path),
  )

  return rows.map((row) => ({
    id: row.id,
    messageId: row.message_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: normaliseUnreadCount(row.size_bytes),
    storagePath: row.storage_path,
    uploadedAt: row.created_at,
    uploadedBy: {
      id: row.uploaded_by,
      fullName: personName(people.get(row.uploaded_by)),
      avatarPath: null,
    },
    url: signed.get(row.storage_path) ?? null,
  }))
}

// ── Search ──────────────────────────────────────────────────────────────────

/** PostgREST `ilike` needs LIKE wildcards escaped, and the value quoted. */
function likePattern(value: string): string {
  const escaped = value.replace(/[\\%_]/g, (char) => `\\${char}`)
  // Substring search, not an equality test: the caller passes the raw query.
  return `%${escaped}%`
}

function quotedFilterValue(pattern: string): string {
  // Escaping is doubled: PostgREST unquotes `\\` to `\`, then LIKE reads it as
  // its own escape. Quotes keep a comma in the query from splitting `or(...)`.
  return `"${pattern.replace(/[\\"]/g, (char) => `\\${char}`)}"`
}

function snippetAround(body: string, query: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  const at = flat.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return previewOf(flat)

  const start = Math.max(0, at - 60)
  const end = Math.min(flat.length, at + query.length + 60)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < flat.length ? '…' : ''
  return `${prefix}${flat.slice(start, end)}${suffix}`
}

/**
 * Substring search over messages the caller can see, newest first, capped at
 * 200. The `chat_messages` select is RLS-filtered, so an invisible channel is
 * not searched even if its id is guessed.
 */
export async function searchVisibleMessages(
  query: string,
  channelId?: string | null,
): Promise<ChatSearchHit[]> {
  const trimmed = query.trim()
  if (trimmed.length < 2) return []

  const session = await getSession()
  if (!session) return []

  const supabase = await createClient()
  const filter = quotedFilterValue(likePattern(trimmed))

  let builder = supabase
    .from('chat_messages')
    .select('id, channel_id, parent_id, sender_id, subject, body, created_at')
    .is('deleted_at', null)
    .or(`subject.ilike.${filter},body.ilike.${filter}`)

  if (channelId) builder = builder.eq('channel_id', channelId)

  const { data, error } = await builder
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(200)

  if (error || !data || data.length === 0) return []

  const channelIds = [...new Set(data.map((row) => row.channel_id))]
  const senderIds = [...new Set(data.map((row) => row.sender_id))]

  const [channelsResult, peopleResult] = await Promise.all([
    supabase.from('chat_channels').select('id, name, kind').in('id', channelIds),
    supabase.from('directory').select('id, full_name, display_name').in('id', senderIds),
  ])

  const channelById = new Map((channelsResult.data ?? []).map((row) => [row.id, row]))
  const people = new Map((peopleResult.data ?? []).map((row) => [row.id, row]))
  const dmNames = await dmDisplayNames(
    supabase,
    (channelsResult.data ?? []).filter((row) => isDmKind(row.kind)).map((row) => row.id),
    session.id,
  )

  return data.map((row) => {
    const channel = channelById.get(row.channel_id)
    const snippet = snippetAround(row.body, trimmed)
    return {
      id: row.id,
      channelId: row.channel_id,
      channelName:
        channel?.name ??
        dmNames.get(row.channel_id) ??
        (channel ? 'Direct message' : 'Conversation'),
      authorName: personName(people.get(row.sender_id)),
      body: snippet,
      snippet,
      createdAt: row.created_at,
      rootId: row.parent_id,
    }
  })
}

// ── Sidebar ─────────────────────────────────────────────────────────────────

/**
 * The left rail: visible teams with their channels, then direct messages, each
 * with an unread count and the last message preview.
 *
 * Unread is one count-only request per channel: PostgREST exposes no grouped
 * unread aggregate, and downloading every unread message to count it in memory
 * is worse on a busy channel. Muted conversations skip the request because
 * their badge is zero.
 */
export async function loadChatSidebar(session: SessionUser): Promise<ChatSidebar> {
  const empty: ChatSidebar = { teams: [], directMessages: [], unreadTotal: 0 }
  if (!session.orgId) return empty

  const supabase = await createClient()

  const [teamsResult, membershipsResult, channelsResult, ownResult] = await Promise.all([
    supabase
      .from('chat_teams')
      .select('id, name, visibility, archived_at')
      .order('name', { ascending: true }),
    supabase
      .from('chat_team_members')
      .select('team_id, role, joined_at')
      .eq('user_id', session.id),
    supabase
      .from('chat_channels')
      .select(CHANNEL_COLUMNS)
      .order('created_at', { ascending: true }),
    supabase
      .from('chat_channel_members')
      .select('channel_id, last_read_at, muted_until')
      .eq('user_id', session.id),
  ])

  if (teamsResult.error || channelsResult.error) return empty

  const teamRoleById = new Map(
    (membershipsResult.data ?? []).map((row) => [row.team_id, toRole(row.role)]),
  )
  const teamJoinedAt = new Map(
    (membershipsResult.data ?? []).map((row) => [row.team_id, row.joined_at]),
  )
  const ownByChannel = new Map((ownResult.data ?? []).map((row) => [row.channel_id, row]))

  const channels = (channelsResult.data ?? []) as ChannelPick[]

  const [teamRoster, unreadByChannel, lastMessages] = await Promise.all([
    loadTeamRoster(
      supabase,
      (teamsResult.data ?? []).map((team) => team.id),
    ),
    loadUnreadCounts(
      supabase,
      channels.map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        lastReadAt: ownByChannel.get(row.id)?.last_read_at ?? null,
        mutedUntil: ownByChannel.get(row.id)?.muted_until ?? null,
        teamJoinedAt: row.team_id ? (teamJoinedAt.get(row.team_id) ?? null) : null,
      })),
      session.id,
    ),
    loadLastMessages(supabase, channels),
  ])

  const toSidebarChannel = (row: ChannelPick): ChatSidebarChannel => {
    const own = ownByChannel.get(row.id)
    const last = lastMessages.get(row.id)
    return {
      id: row.id,
      kind: toChannelKind(row.kind),
      name: row.name,
      unreadCount: unreadByChannel.get(row.id) ?? 0,
      muted: isChannelMuted(own?.muted_until),
      archivedAt: row.archived_at,
      lastMessageAt: row.last_message_at,
      lastMessage: last ?? null,
    }
  }

  const teams: ChatSidebarTeam[] = (teamsResult.data ?? []).map((team) => ({
    id: team.id,
    name: team.name,
    visibility: team.visibility === 'private' ? 'private' : 'public',
    role: teamRoleById.get(team.id) ?? null,
    memberIds: teamRoster.get(team.id) ?? [],
    channels: channels
      .filter((row) => row.team_id === team.id && !isDmKind(row.kind))
      .map(toSidebarChannel)
      .sort((left, right) => (left.name ?? '').localeCompare(right.name ?? '')),
  }))

  const directMessages = channels
    .filter((row) => isDmKind(row.kind))
    .map(toSidebarChannel)
    .sort((left, right) =>
      (right.lastMessageAt ?? '').localeCompare(left.lastMessageAt ?? ''),
    )

  return {
    teams,
    directMessages,
    unreadTotal: totalUnread(
      channels.map((row) => ({
        count: unreadByChannel.get(row.id) ?? 0,
        mutedUntil: ownByChannel.get(row.id)?.muted_until ?? null,
      })),
    ),
  }
}

/**
 * The roster each team exposes to the caller, keyed by team id.
 *
 * One grouped roster read (chunked past 100 team ids) plus one directory read
 * for the active profiles among those ids: the picker's candidate list never
 * costs a query per team member. RLS on `chat_team_members` is what makes a
 * private team the caller is not in come back empty instead of leaking its
 * roster.
 */
async function loadTeamRoster(
  supabase: Db,
  teamIds: readonly string[],
): Promise<Map<string, string[]>> {
  const roster = new Map<string, string[]>()
  if (teamIds.length === 0) return roster

  const members: { team_id: string; user_id: string }[] = []
  for (const batch of chunkIds(teamIds)) {
    const { data } = await supabase
      .from('chat_team_members')
      .select('team_id, user_id')
      .in('team_id', batch)
    for (const row of data ?? []) members.push(row)
  }
  if (members.length === 0) return roster

  const active = new Set<string>()
  for (const batch of chunkIds([...new Set(members.map((row) => row.user_id))])) {
    // `directory` is the active-profile projection, so a suspended account is
    // not offered as a candidate even if a stale roster row survives.
    const { data } = await supabase.from('directory').select('id').in('id', batch)
    for (const row of data ?? []) active.add(row.id)
  }

  for (const row of members) {
    if (!active.has(row.user_id)) continue
    const list = roster.get(row.team_id) ?? []
    list.push(row.user_id)
    roster.set(row.team_id, list)
  }
  for (const list of roster.values()) list.sort()

  return roster
}

/** Keeps an `in.(...)` filter under the request-line limit. */
function chunkIds(ids: readonly string[], size = 100): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size))
  }
  return chunks
}

async function loadUnreadCounts(
  supabase: Db,
  channels: readonly {
    id: string
    createdAt: string
    lastReadAt: string | null
    mutedUntil: string | null
    teamJoinedAt: string | null
  }[],
  selfId: string,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()

  await Promise.all(
    channels.map(async (channel) => {
      if (isChannelMuted(channel.mutedUntil)) {
        counts.set(channel.id, 0)
        return
      }
      const since = channel.lastReadAt ?? channel.teamJoinedAt ?? channel.createdAt
      counts.set(channel.id, await unreadCountAfter(supabase, channel.id, since, selfId))
    }),
  )

  return counts
}

async function unreadCountAfter(
  supabase: Db,
  channelId: string,
  since: string | null,
  selfId: string,
): Promise<number> {
  let query = supabase
    .from('chat_messages')
    .select('id', { count: 'exact', head: true })
    .eq('channel_id', channelId)
    .neq('sender_id', selfId)
    .is('deleted_at', null)

  if (since) query = query.gt('created_at', since)

  const { count, error } = await query
  if (error) return 0
  return normaliseUnreadCount(count)
}

/** DM display names, used to label a search result in a nameless conversation. */
async function dmDisplayNames(
  supabase: Db,
  channelIds: readonly string[],
  selfId: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (channelIds.length === 0) return result

  const { data: members } = await supabase
    .from('chat_channel_members')
    .select('channel_id, user_id')
    .in('channel_id', [...channelIds])
  if (!members || members.length === 0) return result

  const userIds = [...new Set(members.map((row) => row.user_id))]
  const { data: people } = await supabase
    .from('directory')
    .select('id, full_name, display_name')
    .in('id', userIds)
  const byUser = new Map((people ?? []).map((row) => [row.id, row]))

  const byChannel = new Map<string, { id: string; fullName: string }[]>()
  for (const row of members) {
    const list = byChannel.get(row.channel_id) ?? []
    list.push({ id: row.user_id, fullName: personName(byUser.get(row.user_id)) })
    byChannel.set(row.channel_id, list)
  }

  for (const [channelId, list] of byChannel) {
    result.set(channelId, dmDisplayName(list, selfId))
  }
  return result
}

interface LastMessage {
  preview: string
  authorName: string
  createdAt: string
}

/**
 * One query for every channel's last message: rows already carry
 * `last_message_at`, so the exact `(channel_id, created_at)` pairs are the
 * filter — no per-channel request and no transcript download.
 */
async function loadLastMessages(
  supabase: Db,
  channels: readonly ChannelPick[],
): Promise<Map<string, LastMessage>> {
  const byChannel = new Map<string, string>()
  for (const channel of channels) {
    if (channel.last_message_at) byChannel.set(channel.id, channel.last_message_at)
  }
  if (byChannel.size === 0) return new Map()

  const stamps = [...new Set(byChannel.values())]
  const { data } = await supabase
    .from('chat_messages')
    .select('channel_id, sender_id, body, created_at')
    .in('channel_id', [...byChannel.keys()])
    .in('created_at', stamps)
    .is('deleted_at', null)

  if (!data || data.length === 0) return new Map()

  const senderIds = [...new Set(data.map((row) => row.sender_id))]
  const { data: people } = await supabase
    .from('directory')
    .select('id, full_name, display_name')
    .in('id', senderIds)
  const names = new Map((people ?? []).map((row) => [row.id, personName(row)]))

  const result = new Map<string, LastMessage>()
  for (const row of data) {
    if (byChannel.get(row.channel_id) !== row.created_at) continue
    result.set(row.channel_id, {
      preview: previewOf(row.body),
      authorName: names.get(row.sender_id) ?? 'Member',
      createdAt: row.created_at,
    })
  }
  return result
}
