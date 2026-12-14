'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { extractMentionTokens } from '@/lib/chat/format'
import { DM_MAX_MEMBERS, dmKindFor, dmMemberKey } from '@/lib/chat/dm'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import {
  insertNotifications,
  type NotificationInsert,
} from '@/server/email/recipient-policy'
import { notifyUsersPush } from '@/server/push/send'
import { searchVisibleMessages, type ChatSearchHit } from '@/server/queries/chat'

type ChatTeamRole = 'owner' | 'member'
type ChatChannelKind = 'standard' | 'private' | 'dm' | 'group_dm'

/**
 * Chat mutations — teams, channels, DMs, posts, reactions and files.
 *
 * The shape is the same for every action, by contract (CHAT_TEAMS_REWRITE §4):
 *
 *   1. an active session (blocked, suspended and course-expired accounts stop
 *      here — the page gate and RLS would also refuse them);
 *   2. a Zod `safeParse` of the whole payload; nothing is trusted from the
 *      browser, including ids, roles and timestamps;
 *   3. an authority check derived from the session, plus the row the caller can
 *      actually see. A live office/chair **seat grants nothing here**: chat
 *      management is ownership-based (`app.can_manage_chat_channel`), so no
 *      seat can read a private conversation;
 *   4. the write through the caller's own client, so Postgres RLS is the final
 *      authority and a denied row looks like a missing one;
 *   5. a generic sentence on failure — the SQL error goes to the server log,
 *      never to the client.
 *
 * Creators are the exception to "let RLS decide": a parent row is written with
 * the user's client, but its children may be refused by a policy the old chat
 * already met (a channel has no DELETE policy at all). Those actions are
 * compensating-atomic: on a child failure the service role removes *only* the
 * parent this action just created, matched on `id` and `created_by`.
 */

type Failure = { ok: false; message: string }
type ActionResult = { ok: true } | Failure

const GENERIC_FAILURE = 'Something went wrong. Please try again.'
const UNAVAILABLE = 'That conversation is not available.'
const NOT_ALLOWED = 'You do not have permission to do that.'

/** A mute "until unmuted" has no end; this is the stored sentinel. */
const MUTE_FAR_FUTURE = '9999-12-31T23:59:59.999Z'

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENTS_PER_MESSAGE = 10
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const uuidSchema = z.string().trim().regex(UUID_RE, 'Invalid identifier.')
const memberIdsSchema = z.array(uuidSchema).max(50).default([])

const teamNameSchema = z
  .string()
  .trim()
  .min(2, 'Use at least two characters.')
  .max(120, 'Keep the name under 120 characters.')
const teamDescriptionSchema = z
  .string()
  .trim()
  .max(1000, 'Keep the description under 1000 characters.')
const topicSchema = z.string().trim().max(500, 'Keep the topic under 500 characters.')
const bodySchema = z
  .string()
  .trim()
  .min(1, 'Write a message first.')
  .max(8000, 'Keep the message under 8000 characters.')

function fail(message: string = GENERIC_FAILURE): Failure {
  return { ok: false, message }
}

function firstIssue(error: z.ZodError, fallback: string): string {
  return error.issues[0]?.message ?? fallback
}

function touchChat(): void {
  revalidatePath('/chat')
}

function logFailure(
  scope: string,
  error: { code?: string; message?: string } | null,
): void {
  console.error(
    `${scope} failed:`,
    error?.code ?? 'unknown',
    error?.message ?? 'no message',
  )
}

function uniqueIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

/**
 * The active-session gate. `blocked`/`suspended` and a course-based student
 * whose assignment ended are excluded by `hasActiveStudentAccess`, the same
 * predicate the page guard uses.
 */
async function activeSession(): Promise<SessionUser | null> {
  const session = await getSession()
  if (!session) return null
  if (session.status !== 'active') return null
  if (!session.hasActiveStudentAccess) return null
  return session
}

// ── Authority and context ───────────────────────────────────────────────────

type Db = Awaited<ReturnType<typeof createClient>>

interface ChannelContext {
  channel: {
    id: string
    orgId: string | null
    teamId: string | null
    kind: ChatChannelKind
    name: string | null
    topic: string | null
    createdBy: string | null
    archivedAt: string | null
    createdAt: string
  }
  member: {
    role: ChatTeamRole
    lastReadAt: string | null
    mutedUntil: string | null
  } | null
  team: { id: string; name: string; archivedAt: string | null } | null
  teamRole: ChatTeamRole | null
}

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

function toRole(value: string | null | undefined): ChatTeamRole {
  return value === 'owner' ? 'owner' : 'member'
}

async function teamRoleFor(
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

  if (!data) return null
  return toRole(data.role)
}

async function loadChannelContext(
  supabase: Db,
  channelId: string,
  session: SessionUser,
): Promise<ChannelContext | null> {
  const { data: channel, error } = await supabase
    .from('chat_channels')
    .select('id, org_id, team_id, kind, name, topic, created_by, archived_at, created_at')
    .eq('id', channelId)
    .maybeSingle()

  if (error) {
    logFailure('chat channel read', error)
    return null
  }
  if (!channel) return null

  const [memberResult, teamResult] = await Promise.all([
    supabase
      .from('chat_channel_members')
      .select('role, last_read_at, muted_until')
      .eq('channel_id', channelId)
      .eq('user_id', session.id)
      .maybeSingle(),
    channel.team_id
      ? supabase
          .from('chat_teams')
          .select('id, name, archived_at')
          .eq('id', channel.team_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])

  const teamRole = channel.team_id
    ? await teamRoleFor(supabase, channel.team_id, session.id)
    : null

  return {
    channel: {
      id: channel.id,
      orgId: channel.org_id,
      teamId: channel.team_id,
      kind: toChannelKind(channel.kind),
      name: channel.name,
      topic: channel.topic,
      createdBy: channel.created_by,
      archivedAt: channel.archived_at,
      createdAt: channel.created_at,
    },
    member: memberResult.data
      ? {
          role: toRole(memberResult.data.role),
          lastReadAt: memberResult.data.last_read_at,
          mutedUntil: memberResult.data.muted_until,
        }
      : null,
    team: teamResult.data
      ? {
          id: teamResult.data.id,
          name: teamResult.data.name,
          archivedAt: teamResult.data.archived_at,
        }
      : null,
    teamRole,
  }
}

function canManageChannel(context: ChannelContext, session: SessionUser): boolean {
  return (
    context.member?.role === 'owner' ||
    context.teamRole === 'owner' ||
    session.isSuperAdmin
  )
}

function canPostInChannel(context: ChannelContext): boolean {
  return (
    context.channel.archivedAt === null && (context.team?.archivedAt ?? null) === null
  )
}

interface TeamContext {
  id: string
  orgId: string | null
  createdBy: string | null
  visibility: 'public' | 'private'
  archivedAt: string | null
  role: ChatTeamRole | null
}

async function loadTeamContext(
  supabase: Db,
  teamId: string,
  session: SessionUser,
): Promise<TeamContext | null> {
  const { data, error } = await supabase
    .from('chat_teams')
    .select('id, org_id, created_by, visibility, archived_at')
    .eq('id', teamId)
    .maybeSingle()

  if (error) {
    logFailure('chat team read', error)
    return null
  }
  if (!data) return null

  return {
    id: data.id,
    orgId: data.org_id,
    createdBy: data.created_by,
    visibility: data.visibility === 'private' ? 'private' : 'public',
    archivedAt: data.archived_at,
    role: await teamRoleFor(supabase, teamId, session.id),
  }
}

function canManageTeam(context: TeamContext, session: SessionUser): boolean {
  return context.role === 'owner' || session.isSuperAdmin
}

/**
 * Ids among `userIds` that are active in `orgId`. Read with the service client
 * because `org_memberships` is not readable across people; only ids leave this
 * function, so the fan-out cannot leak a row.
 */
async function activeOrgMemberIds(
  orgId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()

  try {
    const admin = createAdminClient()
    const { data, error } = await admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .in('user_id', [...userIds])

    if (error) {
      logFailure('chat org membership read', error)
      return new Set()
    }
    return new Set((data ?? []).map((row) => row.user_id))
  } catch (error) {
    logFailure(
      'chat org membership read',
      error instanceof Error ? { message: error.message } : null,
    )
    return new Set()
  }
}

async function teamMemberIds(teamId: string): Promise<Set<string>> {
  const supabase = await createClient()
  const { data } = await supabase
    .from('chat_team_members')
    .select('user_id')
    .eq('team_id', teamId)
  return new Set((data ?? []).map((row) => row.user_id))
}

async function countTeamOwners(teamId: string): Promise<number> {
  const supabase = await createClient()
  const { count } = await supabase
    .from('chat_team_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('team_id', teamId)
    .eq('role', 'owner')
  return count ?? 0
}

async function countChannelOwners(channelId: string): Promise<number> {
  const supabase = await createClient()
  const { count } = await supabase
    .from('chat_channel_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('channel_id', channelId)
    .eq('role', 'owner')
  return count ?? 0
}

// ── Compensating rollback ───────────────────────────────────────────────────

/**
 * Removes a team this action created moments ago. `chat_teams` has no DELETE
 * policy (archiving is the user-facing operation), so a user-scoped delete
 * would silently match zero rows; the service role is confined to the exact
 * pair this request inserted. Members and channels go with it by cascade.
 */
async function deleteTeamForRollback(
  teamId: string,
  creatorId: string,
): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('chat_teams')
      .delete()
      .eq('id', teamId)
      .eq('created_by', creatorId)
    if (error) {
      logFailure('chat team rollback', error)
      return false
    }
    return true
  } catch (error) {
    logFailure(
      'chat team rollback',
      error instanceof Error ? { message: error.message } : null,
    )
    return false
  }
}

async function deleteChannelForRollback(
  channelId: string,
  creatorId: string,
): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('chat_channels')
      .delete()
      .eq('id', channelId)
      .eq('created_by', creatorId)
    if (error) {
      logFailure('chat channel rollback', error)
      return false
    }
    return true
  } catch (error) {
    logFailure(
      'chat channel rollback',
      error instanceof Error ? { message: error.message } : null,
    )
    return false
  }
}

const ROLLBACK_FAILED =
  'The conversation was created, but its setup could not be completed and the row could not be rolled back. Ask a super admin to remove it, then try again.'

// ── Teams ───────────────────────────────────────────────────────────────────

const createTeamSchema = z.object({
  name: teamNameSchema,
  description: teamDescriptionSchema.optional(),
  visibility: z.enum(['public', 'private']),
  memberIds: memberIdsSchema,
})

export async function createTeamAction(
  input: unknown,
): Promise<{ ok: true; teamId: string; channelId: string } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')
  if (!session.orgId) return fail('Choose an organisation before creating a team.')
  const orgId = session.orgId

  const parsed = createTeamSchema.safeParse(input)
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Check the team details and try again.'))
  }

  const supabase = await createClient()
  const memberIds = uniqueIds(parsed.data.memberIds).filter((id) => id !== session.id)

  if (memberIds.length > 0) {
    const allowed = await activeOrgMemberIds(orgId, memberIds)
    if (memberIds.some((id) => !allowed.has(id))) {
      return fail('Every member must be an active member of this organisation.')
    }
  }

  const { data: team, error: teamError } = await supabase
    .from('chat_teams')
    .insert({
      org_id: orgId,
      name: parsed.data.name,
      description: parsed.data.description?.trim() || null,
      visibility: parsed.data.visibility,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (teamError || !team) {
    logFailure('chat team insert', teamError)
    return fail('Could not create the team. Please try again.')
  }

  const rollback = async (): Promise<Failure> => {
    const rolledBack = await deleteTeamForRollback(team.id, session.id)
    return fail(
      rolledBack ? 'Could not create the team. Please try again.' : ROLLBACK_FAILED,
    )
  }

  const { error: ownerError } = await supabase.from('chat_team_members').insert({
    team_id: team.id,
    user_id: session.id,
    org_id: orgId,
    role: 'owner',
    added_by: session.id,
  })

  if (ownerError) {
    logFailure('chat team owner insert', ownerError)
    return rollback()
  }

  if (memberIds.length > 0) {
    const { error: membersError } = await supabase.from('chat_team_members').insert(
      memberIds.map((userId) => ({
        team_id: team.id,
        user_id: userId,
        org_id: orgId,
        role: 'member',
        added_by: session.id,
      })),
    )
    if (membersError) {
      logFailure('chat team member insert', membersError)
      return rollback()
    }
  }

  // Every team opens with its General channel (contract §1), owned by the
  // creator so a private team is manageable from the first render.
  const { data: channel, error: channelError } = await supabase
    .from('chat_channels')
    .insert({
      org_id: orgId,
      team_id: team.id,
      kind: 'standard',
      name: 'General',
      topic: null,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (channelError || !channel) {
    logFailure('chat team general channel insert', channelError)
    return rollback()
  }

  // The channel creator trigger enrolled the caller as owner; inserting again
  // would trip the (channel, user) primary key.
  touchChat()
  return { ok: true, teamId: team.id, channelId: channel.id }
}

const updateTeamSchema = z
  .object({
    teamId: uuidSchema,
    name: teamNameSchema.optional(),
    description: teamDescriptionSchema.optional(),
    visibility: z.enum(['public', 'private']).optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.description !== undefined ||
      value.visibility !== undefined,
    'Change at least one field.',
  )

export async function updateTeamAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = updateTeamSchema.safeParse(input)
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Check the team details and try again.'))
  }

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (!canManageTeam(context, session)) return fail(NOT_ALLOWED)

  const payload: {
    name?: string
    description?: string | null
    visibility?: 'public' | 'private'
  } = {}
  if (parsed.data.name !== undefined) payload.name = parsed.data.name
  if (parsed.data.description !== undefined) {
    payload.description = parsed.data.description.trim() || null
  }
  if (parsed.data.visibility !== undefined) payload.visibility = parsed.data.visibility

  const { data, error } = await supabase
    .from('chat_teams')
    .update(payload)
    .eq('id', context.id)
    .select('id')

  if (error) {
    logFailure('chat team update', error)
    return fail(GENERIC_FAILURE)
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

export async function archiveTeamAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ teamId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (!canManageTeam(context, session)) return fail(NOT_ALLOWED)

  if (context.archivedAt === null) {
    const { data, error } = await supabase
      .from('chat_teams')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', context.id)
      .is('archived_at', null)
      .select('id')

    if (error) {
      logFailure('chat team archive', error)
      return fail(GENERIC_FAILURE)
    }
    if (!data || data.length === 0) return fail(NOT_ALLOWED)

    // An archived team is read-only (doc §3): its channels stop accepting posts
    // as well. A channel this caller cannot manage is left for its owner.
    const { error: channelError } = await supabase
      .from('chat_channels')
      .update({ archived_at: new Date().toISOString() })
      .eq('team_id', context.id)
      .is('archived_at', null)
    if (channelError) {
      // The team itself is archived; a channel policy refusal is not fatal.
      logFailure('chat team channel archive', channelError)
    }
  }

  touchChat()
  return { ok: true }
}

const teamMembersSchema = z.object({
  teamId: uuidSchema,
  userIds: z.array(uuidSchema).min(1, 'Choose at least one person.').max(50),
})

export async function addTeamMembersAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = teamMembersSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (!canManageTeam(context, session)) return fail(NOT_ALLOWED)
  if (context.orgId === null) return fail('That team is not available.')
  const orgId = context.orgId

  const userIds = uniqueIds(parsed.data.userIds).filter((id) => id !== session.id)
  if (userIds.length === 0) return { ok: true }

  const allowed = await activeOrgMemberIds(orgId, userIds)
  if (userIds.some((id) => !allowed.has(id))) {
    return fail('Every member must be an active member of this organisation.')
  }

  const { error } = await supabase.from('chat_team_members').upsert(
    userIds.map((userId) => ({
      team_id: context.id,
      user_id: userId,
      org_id: orgId,
      role: 'member',
      added_by: session.id,
    })),
    { onConflict: 'team_id,user_id', ignoreDuplicates: true },
  )

  if (error) {
    logFailure('chat team member add', error)
    return fail('Could not add those members. Please try again.')
  }

  touchChat()
  return { ok: true }
}

const removeTeamMemberSchema = z.object({
  teamId: uuidSchema,
  userId: uuidSchema,
})

export async function removeTeamMemberAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = removeTeamMemberSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  if (parsed.data.userId === session.id) {
    return fail('Use “Leave team” to remove yourself.')
  }

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (!canManageTeam(context, session)) return fail(NOT_ALLOWED)

  const targetRole = await teamRoleFor(supabase, context.id, parsed.data.userId)
  if (targetRole === 'owner' && (await countTeamOwners(context.id)) <= 1) {
    return fail('Promote another owner before removing this one.')
  }

  const { data, error } = await supabase
    .from('chat_team_members')
    .delete()
    .eq('team_id', context.id)
    .eq('user_id', parsed.data.userId)
    .select('user_id')

  if (error) {
    logFailure('chat team member remove', error)
    return fail('Could not remove that member. Please try again.')
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  // A removed team member must not keep a private channel of the same team.
  // `can_view_chat_channel` answers for channel membership, so the channel rows
  // are cleared too; a refusal here does not undo the removal.
  const { data: teamChannels } = await supabase
    .from('chat_channels')
    .select('id')
    .eq('team_id', context.id)

  const channelIds = (teamChannels ?? []).map((row) => row.id)
  if (channelIds.length > 0) {
    const { error: channelError } = await supabase
      .from('chat_channel_members')
      .delete()
      .in('channel_id', channelIds)
      .eq('user_id', parsed.data.userId)
    if (channelError) logFailure('chat team member channel cleanup', channelError)
  }

  touchChat()
  return { ok: true }
}

const teamRoleSchema = z.object({
  teamId: uuidSchema,
  userId: uuidSchema,
  role: z.enum(['owner', 'member']),
})

export async function setTeamMemberRoleAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = teamRoleSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (!canManageTeam(context, session)) return fail(NOT_ALLOWED)

  const targetRole = await teamRoleFor(supabase, context.id, parsed.data.userId)
  if (!targetRole) return fail('That person is not a member of this team.')

  if (targetRole === 'owner' && parsed.data.role === 'member') {
    if ((await countTeamOwners(context.id)) <= 1) {
      return fail('A team needs one owner. Promote someone else first.')
    }
  }

  const { data, error } = await supabase
    .from('chat_team_members')
    .update({ role: parsed.data.role })
    .eq('team_id', context.id)
    .eq('user_id', parsed.data.userId)
    .select('user_id')

  if (error) {
    logFailure('chat team role change', error)
    return fail(GENERIC_FAILURE)
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

export async function leaveTeamAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ teamId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!context) return fail('That team is not available.')
  if (context.role === null) return { ok: true }
  if (context.role === 'owner' && (await countTeamOwners(context.id)) <= 1) {
    return fail('Promote another owner before leaving this team.')
  }

  const { error } = await supabase
    .from('chat_team_members')
    .delete()
    .eq('team_id', context.id)
    .eq('user_id', session.id)

  if (error) {
    logFailure('chat team leave', error)
    return fail('Could not leave the team. Please try again.')
  }

  const { data: teamChannels } = await supabase
    .from('chat_channels')
    .select('id')
    .eq('team_id', context.id)
  const channelIds = (teamChannels ?? []).map((row) => row.id)
  if (channelIds.length > 0) {
    const { error: channelError } = await supabase
      .from('chat_channel_members')
      .delete()
      .in('channel_id', channelIds)
      .eq('user_id', session.id)
    if (channelError) logFailure('chat team leave channel cleanup', channelError)
  }

  touchChat()
  return { ok: true }
}

// ── Channels ────────────────────────────────────────────────────────────────

const createChannelSchema = z.object({
  teamId: uuidSchema,
  name: teamNameSchema,
  topic: topicSchema.optional(),
  kind: z.enum(['standard', 'private']),
  memberIds: memberIdsSchema,
})

export async function createChannelAction(
  input: unknown,
): Promise<{ ok: true; channelId: string } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')
  if (!session.orgId) return fail('Choose an organisation before creating a channel.')

  const parsed = createChannelSchema.safeParse(input)
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Check the channel details and try again.'))
  }

  const supabase = await createClient()
  const team = await loadTeamContext(supabase, parsed.data.teamId, session)
  if (!team) return fail('That team is not available.')
  if (team.role === null) {
    return fail('Join the team before creating a channel in it.')
  }
  if (team.archivedAt !== null) return fail('That team is archived.')
  // A channel is written into the active org; a team from another tenant is
  // refused here so the insert policy is not the first thing to say no.
  if (team.orgId === null || team.orgId !== session.orgId) return fail(UNAVAILABLE)

  const orgId = team.orgId
  const memberIds = uniqueIds(parsed.data.memberIds).filter((id) => id !== session.id)

  if (memberIds.length > 0) {
    const [orgMembers, teamMembers] = await Promise.all([
      activeOrgMemberIds(orgId, memberIds),
      teamMemberIds(team.id),
    ])
    if (memberIds.some((id) => !orgMembers.has(id) || !teamMembers.has(id))) {
      return fail('Every channel member must be an active member of this team.')
    }
  }

  const { data: channel, error } = await supabase
    .from('chat_channels')
    .insert({
      org_id: orgId,
      team_id: team.id,
      kind: parsed.data.kind,
      name: parsed.data.name,
      topic: parsed.data.topic?.trim() || null,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !channel) {
    logFailure('chat channel insert', error)
    return fail('Could not create the channel. Please try again.')
  }

  const rollback = async (): Promise<Failure> => {
    const rolledBack = await deleteChannelForRollback(channel.id, session.id)
    return fail(
      rolledBack ? 'Could not create the channel. Please try again.' : ROLLBACK_FAILED,
    )
  }

  // The creator trigger already added the caller as owner; only other members
  // are inserted here.

  if (memberIds.length > 0) {
    const { error: memberError } = await supabase.from('chat_channel_members').insert(
      memberIds.map((userId) => ({
        channel_id: channel.id,
        user_id: userId,
        org_id: orgId,
        role: 'member',
        added_by: session.id,
      })),
    )
    if (memberError) {
      logFailure('chat channel member insert', memberError)
      return rollback()
    }
  }

  touchChat()
  return { ok: true, channelId: channel.id }
}

const updateChannelSchema = z
  .object({
    channelId: uuidSchema,
    name: teamNameSchema.optional(),
    topic: topicSchema.optional(),
  })
  .refine(
    (value) => value.name !== undefined || value.topic !== undefined,
    'Change at least one field.',
  )

export async function updateChannelAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = updateChannelSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canManageChannel(context, session)) return fail(NOT_ALLOWED)

  const payload: { name?: string; topic?: string | null } = {}
  if (parsed.data.name !== undefined) payload.name = parsed.data.name
  if (parsed.data.topic !== undefined) payload.topic = parsed.data.topic.trim() || null

  const { data, error } = await supabase
    .from('chat_channels')
    .update(payload)
    .eq('id', context.channel.id)
    .select('id')

  if (error) {
    logFailure('chat channel update', error)
    return fail(GENERIC_FAILURE)
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

export async function archiveChannelAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ channelId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canManageChannel(context, session)) return fail(NOT_ALLOWED)

  if (context.channel.archivedAt === null) {
    const { data, error } = await supabase
      .from('chat_channels')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', context.channel.id)
      .is('archived_at', null)
      .select('id')

    if (error) {
      logFailure('chat channel archive', error)
      return fail(GENERIC_FAILURE)
    }
    if (!data || data.length === 0) return fail(NOT_ALLOWED)
  }

  touchChat()
  return { ok: true }
}

const channelMembersSchema = z.object({
  channelId: uuidSchema,
  userIds: z.array(uuidSchema).min(1, 'Choose at least one person.').max(50),
})

export async function addChannelMembersAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = channelMembersSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canManageChannel(context, session)) return fail(NOT_ALLOWED)

  const userIds = uniqueIds(parsed.data.userIds).filter((id) => id !== session.id)
  if (userIds.length === 0) return { ok: true }

  if (context.channel.orgId === null) return fail(UNAVAILABLE)
  const orgId = context.channel.orgId
  const [orgMembers, teamMembers] = await Promise.all([
    activeOrgMemberIds(orgId, userIds),
    context.channel.teamId
      ? teamMemberIds(context.channel.teamId)
      : Promise.resolve(null),
  ])

  if (userIds.some((id) => !orgMembers.has(id))) {
    return fail('Every member must be an active member of this organisation.')
  }
  if (teamMembers && userIds.some((id) => !teamMembers.has(id))) {
    return fail('Every member of a team channel must belong to the team.')
  }

  const { error } = await supabase.from('chat_channel_members').upsert(
    userIds.map((userId) => ({
      channel_id: context.channel.id,
      user_id: userId,
      org_id: orgId,
      role: 'member',
      added_by: session.id,
    })),
    { onConflict: 'channel_id,user_id', ignoreDuplicates: true },
  )

  if (error) {
    logFailure('chat channel member add', error)
    return fail('Could not add those members. Please try again.')
  }

  touchChat()
  return { ok: true }
}

const removeChannelMemberSchema = z.object({
  channelId: uuidSchema,
  userId: uuidSchema,
})

export async function removeChannelMemberAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = removeChannelMemberSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  if (parsed.data.userId === session.id) {
    return fail('Use “Leave channel” to remove yourself.')
  }

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canManageChannel(context, session)) return fail(NOT_ALLOWED)

  const { data, error } = await supabase
    .from('chat_channel_members')
    .delete()
    .eq('channel_id', context.channel.id)
    .eq('user_id', parsed.data.userId)
    .select('user_id')

  if (error) {
    logFailure('chat channel member remove', error)
    return fail('Could not remove that member. Please try again.')
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

export async function leaveChannelAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ channelId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!context.member) return { ok: true }

  const soleOwner =
    context.member.role === 'owner' &&
    context.teamRole !== 'owner' &&
    !session.isSuperAdmin &&
    (await countChannelOwners(context.channel.id)) <= 1

  if (soleOwner && context.channel.kind === 'private') {
    return fail('Make another owner of this private channel before leaving.')
  }

  const { error } = await supabase
    .from('chat_channel_members')
    .delete()
    .eq('channel_id', context.channel.id)
    .eq('user_id', session.id)

  if (error) {
    logFailure('chat channel leave', error)
    return fail('Could not leave the conversation. Please try again.')
  }

  touchChat()
  return { ok: true }
}

const muteChannelSchema = z.object({
  channelId: uuidSchema,
  muted: z.boolean(),
  hours: z
    .union([z.literal(1), z.literal(8), z.literal(24), z.literal(168), z.literal(0)])
    .optional(),
})

export async function muteChannelAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = muteChannelSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)

  const mutedUntil = (() => {
    if (!parsed.data.muted) return null
    const hours = parsed.data.hours ?? 0
    if (hours === 0) return MUTE_FAR_FUTURE
    return new Date(Date.now() + hours * 3_600_000).toISOString()
  })()

  if (context.member) {
    const { data, error } = await supabase
      .from('chat_channel_members')
      .update({ muted_until: mutedUntil })
      .eq('channel_id', context.channel.id)
      .eq('user_id', session.id)
      .select('user_id')

    if (error) {
      logFailure('chat channel mute', error)
      return fail(GENERIC_FAILURE)
    }
    if (!data || data.length === 0) return fail(NOT_ALLOWED)
  } else {
    // A standard-channel member of a public team may have no row yet; the mute
    // needs one. The insert policy allows a self-join into a visible channel.
    if (context.channel.orgId === null) return fail(UNAVAILABLE)
    const { error } = await supabase.from('chat_channel_members').insert({
      channel_id: context.channel.id,
      user_id: session.id,
      org_id: context.channel.orgId,
      role: 'member',
      muted_until: mutedUntil,
      added_by: session.id,
    })
    if (error) {
      logFailure('chat channel mute insert', error)
      return fail(GENERIC_FAILURE)
    }
  }

  touchChat()
  return { ok: true }
}

// ── Direct messages ─────────────────────────────────────────────────────────

const startDmSchema = z.object({
  userIds: z
    .array(uuidSchema)
    .max(DM_MAX_MEMBERS - 1, 'A conversation holds at most 20 people.'),
})

export async function startDmAction(
  input: unknown,
): Promise<{ ok: true; channelId: string; created: boolean } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')
  if (!session.orgId)
    return fail('Choose an organisation before starting a conversation.')
  const orgId = session.orgId

  const parsed = startDmSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  // "1..19 others": the caller is always one of the two to twenty people.
  const others = uniqueIds(parsed.data.userIds).filter((id) => id !== session.id)
  if (others.length === 0) return fail('Choose at least one person to talk to.')
  if (others.length + 1 > DM_MAX_MEMBERS) {
    return fail('A conversation holds at most 20 people.')
  }

  const allowed = await activeOrgMemberIds(orgId, others)
  if (others.some((id) => !allowed.has(id))) {
    return fail('Everyone in a conversation must be in this organisation.')
  }

  const supabase = await createClient()
  const memberIds = [session.id, ...others]

  // Reuse the exact member set: the key is sorted, so the same people always
  // find the same conversation, whatever order the picker sent.
  const existing = await findDmChannel(supabase, session.id, memberIds)
  if (existing) {
    touchChat()
    return { ok: true, channelId: existing, created: false }
  }

  const { data: channel, error } = await supabase
    .from('chat_channels')
    .insert({
      org_id: orgId,
      team_id: null,
      kind: dmKindFor(memberIds.length),
      name: null,
      topic: null,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !channel) {
    logFailure('chat dm insert', error)
    return fail('Could not start the conversation. Please try again.')
  }

  // The `chat_channels` creator trigger already enrolled the caller; adding them
  // again trips the (channel, user) primary key. Only the other people go here.
  const { error: memberError } = await supabase.from('chat_channel_members').insert(
    others.map((userId) => ({
      channel_id: channel.id,
      user_id: userId,
      org_id: orgId,
      role: 'member',
      added_by: session.id,
    })),
  )

  if (memberError) {
    logFailure('chat dm member insert', memberError)
    const rolledBack = await deleteChannelForRollback(channel.id, session.id)
    return fail(
      rolledBack
        ? 'Could not start the conversation. Please try again.'
        : ROLLBACK_FAILED,
    )
  }

  // Two people can press "start" in the same second. The winner is the oldest
  // channel for this member set: a second insert that now sees the first is
  // rolled back and the existing conversation is returned instead.
  const winner = await findDmChannel(supabase, session.id, memberIds)
  if (winner && winner !== channel.id) {
    const rolledBack = await deleteChannelForRollback(channel.id, session.id)
    if (!rolledBack) logFailure('chat dm duplicate rollback', null)
    touchChat()
    return { ok: true, channelId: winner, created: false }
  }

  touchChat()
  return { ok: true, channelId: channel.id, created: true }
}

/**
 * The DM whose member set is exactly `memberIds`, if one exists.
 *
 * RLS lets the caller read their own conversations' member rows; the key
 * comparison is what makes "the same people" mean the same conversation.
 */
async function findDmChannel(
  supabase: Db,
  selfId: string,
  memberIds: readonly string[],
): Promise<string | null> {
  const wanted = dmMemberKey(memberIds)

  const { data: ownRows } = await supabase
    .from('chat_channel_members')
    .select('channel_id')
    .eq('user_id', selfId)

  const channelIds = uniqueIds((ownRows ?? []).map((row) => row.channel_id))
  if (channelIds.length === 0) return null

  const { data: dmChannels } = await supabase
    .from('chat_channels')
    .select('id, created_at')
    .in('id', channelIds)
    .in('kind', ['dm', 'group_dm'])
    // Oldest first: the winner of a race is the same conversation for everyone.
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })

  const dmIds = (dmChannels ?? []).map((row) => row.id)
  if (dmIds.length === 0) return null

  const { data: memberRows } = await supabase
    .from('chat_channel_members')
    .select('channel_id, user_id')
    .in('channel_id', dmIds)

  const byChannel = new Map<string, string[]>()
  for (const row of memberRows ?? []) {
    const list = byChannel.get(row.channel_id) ?? []
    list.push(row.user_id)
    byChannel.set(row.channel_id, list)
  }

  for (const channelId of dmIds) {
    const members = byChannel.get(channelId)
    if (members && dmMemberKey(members) === wanted) return channelId
  }
  return null
}

// ── Posts ───────────────────────────────────────────────────────────────────

const sendMessageSchema = z.object({
  channelId: uuidSchema,
  body: bodySchema,
  parentId: uuidSchema.optional(),
  subject: z
    .string()
    .trim()
    .max(200, 'Keep the subject under 200 characters.')
    .optional(),
  importance: z.enum(['normal', 'high', 'urgent']).default('normal'),
  attachmentIds: z
    .array(z.string().trim().min(1).max(400))
    .max(MAX_ATTACHMENTS_PER_MESSAGE)
    .default([]),
})

export async function sendChatMessageAction(
  input: unknown,
): Promise<{ ok: true; messageId: string } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = sendMessageSchema.safeParse(input)
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Check the message and try again.'))
  }

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canPostInChannel(context)) {
    return fail('This conversation is archived and no longer accepts messages.')
  }
  if (context.channel.orgId === null) return fail(UNAVAILABLE)
  const orgId = context.channel.orgId

  // A reply points at a root post in the same channel; replies never nest.
  let parentSenderId: string | null = null
  if (parsed.data.parentId) {
    const { data: parent, error: parentError } = await supabase
      .from('chat_messages')
      .select('id, channel_id, parent_id, sender_id')
      .eq('id', parsed.data.parentId)
      .maybeSingle()

    if (parentError) logFailure('chat reply parent read', parentError)
    if (
      !parent ||
      parent.channel_id !== context.channel.id ||
      parent.parent_id !== null
    ) {
      return fail('That reply target is not available.')
    }
    parentSenderId = parent.sender_id
  }

  const { data: created, error } = await supabase
    .from('chat_messages')
    .insert({
      channel_id: context.channel.id,
      sender_id: session.id,
      org_id: orgId,
      body: parsed.data.body,
      parent_id: parsed.data.parentId ?? null,
      subject: parsed.data.subject?.trim() || null,
      importance: parsed.data.importance,
      kind: 'message',
    })
    .select('id')
    .single()

  if (error || !created) {
    logFailure('chat message insert', error)
    return fail('The message could not be sent. Please try again.')
  }

  // `reply_count`/`last_reply_at` on the root are maintained by the
  // `app.chat_message_reply_stats()` trigger (0078); the action never writes
  // the aggregate itself.

  const attachmentsLinked = await linkStagedAttachments(
    supabase,
    session.id,
    context.channel.id,
    orgId,
    created.id,
    parsed.data.attachmentIds,
  )

  if (!attachmentsLinked) {
    // The message without its files is not what the person sent. Remove the
    // row this action just wrote; storage objects stay for a retry.
    await deleteMessageForRollback(created.id, session.id)
    return fail('The attachments could not be attached, so the message was not sent.')
  }

  const audience = await channelAudience(supabase, context)

  // Mentions are resolved against the audience the message can reach, so a
  // token for someone outside the channel creates neither a row nor a notice.
  const mentionedIds =
    audience.length > 0 ? resolveMentionedMembers(parsed.data.body, audience) : []

  let storedMentionIds: string[] = []
  if (mentionedIds.length > 0) {
    const { error: mentionError } = await supabase.from('chat_mentions').insert(
      mentionedIds.map((userId) => ({
        message_id: created.id,
        user_id: userId,
        org_id: orgId,
      })),
    )
    if (mentionError) {
      logFailure('chat mention insert', mentionError)
    } else {
      storedMentionIds = mentionedIds
    }
  }

  await notifyMessageRecipients({
    context,
    sender: session,
    messageId: created.id,
    parentId: parsed.data.parentId ?? null,
    audience,
    mentionedIds: storedMentionIds,
    replyAuthorId: parentSenderId,
  })

  touchChat()
  return { ok: true, messageId: created.id }
}

async function deleteMessageForRollback(
  messageId: string,
  senderId: string,
): Promise<void> {
  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('chat_messages')
      .delete()
      .eq('id', messageId)
      .eq('sender_id', senderId)
    if (error) logFailure('chat message rollback', error)
  } catch (error) {
    logFailure(
      'chat message rollback',
      error instanceof Error ? { message: error.message } : null,
    )
  }
}

interface AudienceMember {
  id: string
  fullName: string
  email: string | null
}

/**
 * Everyone who can see the channel and is active in its organisation.
 *
 * Standard channels include the whole team; private channels and DMs are their
 * explicit member rows. The org filter is a service-role id read (the roster is
 * not readable person-to-person), so a stale member row in another tenant can
 * never receive a push or a notification.
 */
async function channelAudience(
  supabase: Db,
  context: ChannelContext,
): Promise<AudienceMember[]> {
  const ids = new Set<string>()

  const { data: channelRows } = await supabase
    .from('chat_channel_members')
    .select('user_id')
    .eq('channel_id', context.channel.id)
  for (const row of channelRows ?? []) ids.add(row.user_id)

  if (context.channel.kind === 'standard' && context.channel.teamId) {
    const { data: teamRows } = await supabase
      .from('chat_team_members')
      .select('user_id')
      .eq('team_id', context.channel.teamId)
    for (const row of teamRows ?? []) ids.add(row.user_id)
  }

  if (ids.size === 0) return []

  const { data: people } = await supabase
    .from('directory')
    .select('id, full_name, display_name, email')
    .in('id', [...ids])

  const details = new Map(
    (people ?? []).map((row) => [
      row.id,
      {
        fullName: row.display_name?.trim() || row.full_name || 'Member',
        email: row.email ?? null,
      },
    ]),
  )

  const inOrg = context.channel.orgId
    ? await activeOrgMemberIds(context.channel.orgId, [...ids])
    : new Set<string>()

  return [...ids]
    .filter((id) => inOrg.has(id))
    .map((id) => ({
      id,
      fullName: details.get(id)?.fullName ?? 'Member',
      email: details.get(id)?.email ?? null,
    }))
}

/**
 * Mention tokens → user ids. A member can be reached by full name, name
 * without spaces, first name or their institutional email local part, all
 * case-insensitively. Two members sharing a first name are both notified:
 * under-notifying is worse than a duplicate bell entry, and the mention stays
 * a rendered label, never an identity claim.
 */
function resolveMentionedMembers(
  body: string,
  audience: readonly AudienceMember[],
): string[] {
  const tokens = new Set(extractMentionTokens(body))
  if (tokens.size === 0) return []

  const matched = new Set<string>()
  for (const member of audience) {
    const first = member.fullName.split(/\s+/)[0] ?? ''
    const local = member.email?.split('@')[0] ?? ''
    const variants = [member.fullName, member.fullName.replace(/\s+/g, ''), first, local]

    if (
      variants.some((variant) => variant.length > 0 && tokens.has(variant.toLowerCase()))
    ) {
      matched.add(member.id)
    }
  }
  return [...matched]
}

interface NotificationInput {
  context: ChannelContext
  sender: SessionUser
  messageId: string
  parentId: string | null
  audience: readonly AudienceMember[]
  mentionedIds: readonly string[]
  replyAuthorId: string | null
}

type ChatNotificationReason = 'mention' | 'dm' | 'reply'

/**
 * In-app notification + best-effort push.
 *
 * Chat never emails: the in-app row is the record and push runs through the
 * policy engine with an event class of `never`. Nothing here carries a message
 * body, a file name or a transcript — only who and where.
 */
async function notifyMessageRecipients(input: NotificationInput): Promise<void> {
  const { context, sender, audience, mentionedIds, replyAuthorId } = input
  if (audience.length === 0) return

  const byId = new Map(audience.map((member) => [member.id, member]))
  const reasons = new Map<string, ChatNotificationReason>()

  if (context.channel.kind === 'dm' || context.channel.kind === 'group_dm') {
    for (const member of audience) {
      if (member.id !== sender.id) reasons.set(member.id, 'dm')
    }
  }
  for (const userId of mentionedIds) {
    if (userId !== sender.id) reasons.set(userId, 'mention')
  }
  if (replyAuthorId && replyAuthorId !== sender.id && byId.has(replyAuthorId)) {
    // A mention outranks the reply reason for the same person.
    if (!reasons.has(replyAuthorId) || reasons.get(replyAuthorId) === 'dm') {
      reasons.set(replyAuthorId, 'reply')
    }
  }

  if (reasons.size === 0) return

  const label = context.channel.name ? `#${context.channel.name}` : 'a direct message'
  const deepLink = input.parentId
    ? `/chat?channel=${context.channel.id}&thread=${input.parentId}`
    : `/chat?channel=${context.channel.id}`

  const rows: NotificationInsert[] = []
  for (const [userId, reason] of reasons) {
    rows.push({
      user_id: userId,
      org_id: context.channel.orgId,
      // One bell entry per message and person, whatever the reason: a retried
      // action updates nothing instead of doubling the badge.
      event_key: `chat.activity:${input.messageId}`,
      category: 'system',
      urgency: 'immediate',
      title: notificationTitle(reason, sender.fullName, label),
      body: null,
      deep_link: deepLink,
      record_type: 'chat_message',
      record_id: input.messageId,
    })
  }

  try {
    await insertNotifications(rows)
  } catch (error) {
    logFailure(
      'chat notification insert',
      error instanceof Error ? { message: error.message } : null,
    )
  }

  try {
    await notifyUsersPush(
      rows.map((row) => row.user_id),
      {
        title: `${sender.fullName} in ${label}`,
        body: 'Open Chat to read it.',
        url: deepLink,
        tag: `chat-${context.channel.id}`,
      },
      { eventKey: 'chat.activity', orgId: context.channel.orgId },
    )
  } catch {
    // Push is best-effort; the in-app row already exists.
  }
}

function notificationTitle(
  reason: ChatNotificationReason,
  senderName: string,
  label: string,
): string {
  if (reason === 'mention') return `${senderName} mentioned you in ${label}`
  if (reason === 'reply') return `${senderName} replied to your post`
  return `${senderName} sent you a message`
}

/**
 * Links objects the composer uploaded (see `uploadChatAttachmentAction`) to the
 * message that now exists.
 *
 * The object key is the only handle a draft has: it is validated to live under
 * this channel, must match the generated `<uuid>-<safe-name>` shape, and must
 * exist in the bucket under the caller's own storage read policy. Anything else
 * fails the send rather than attaching a foreign object.
 */
async function linkStagedAttachments(
  supabase: Db,
  senderId: string,
  channelId: string,
  orgId: string,
  messageId: string,
  staged: readonly string[],
): Promise<boolean> {
  if (staged.length === 0) return true

  const prefix = `chat/${channelId}/`
  const rows: {
    message_id: string
    org_id: string
    storage_path: string
    file_name: string
    mime_type: string
    size_bytes: number
    uploaded_by: string
  }[] = []

  for (const path of staged) {
    if (!path.startsWith(prefix)) return false
    const name = path.slice(prefix.length)
    if (!/^[0-9a-f-]{36}-[A-Za-z0-9._-]{1,120}$/i.test(name)) return false

    const { data: listed } = await supabase.storage
      .from('chat')
      .list(`chat/${channelId}`, { search: name, limit: 1 })

    const entry = (listed ?? []).find((item) => item.name === name)
    if (!entry) return false

    const metadata = (entry.metadata ?? {}) as {
      mimetype?: string
      size?: number
    }

    rows.push({
      message_id: messageId,
      org_id: orgId,
      storage_path: path,
      file_name: name.replace(/^[0-9a-f-]{36}-/i, ''),
      mime_type: metadata.mimetype ?? 'application/octet-stream',
      size_bytes: typeof metadata.size === 'number' ? metadata.size : 0,
      uploaded_by: senderId,
    })
  }

  const { error } = await supabase.from('chat_attachments').insert(rows)
  if (error) {
    logFailure('chat attachment insert', error)
    return false
  }
  return true
}

const editMessageSchema = z.object({
  messageId: uuidSchema,
  body: bodySchema,
})

export async function editChatMessageAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = editMessageSchema.safeParse(input)
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Check the message and try again.'))
  }

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id, sender_id, deleted_at')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat message read', readError)
  if (!message) return fail('That message is not available.')
  if (message.sender_id !== session.id) {
    return fail('Only the author can edit a message.')
  }
  if (message.deleted_at !== null) return fail('That message was deleted.')

  const { data, error } = await supabase
    .from('chat_messages')
    .update({ body: parsed.data.body, edited_at: new Date().toISOString() })
    .eq('id', message.id)
    .eq('sender_id', session.id)
    .select('id')

  if (error) {
    logFailure('chat message edit', error)
    return fail('The message could not be edited. Please try again.')
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

export async function deleteChatMessageAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ messageId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id, channel_id, sender_id, deleted_at')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat message read', readError)
  if (!message) return fail('That message is not available.')
  if (message.deleted_at !== null) return { ok: true }

  const context = await loadChannelContext(supabase, message.channel_id, session)
  if (!context) return fail(UNAVAILABLE)

  // Authors delete their own post; a channel owner or super admin moderates.
  if (message.sender_id !== session.id && !canManageChannel(context, session)) {
    return fail(NOT_ALLOWED)
  }

  const { data, error } = await supabase
    .from('chat_messages')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', message.id)
    .is('deleted_at', null)
    .select('id')

  if (error) {
    logFailure('chat message delete', error)
    return fail('The message could not be deleted. Please try again.')
  }
  if (!data || data.length === 0) return fail(NOT_ALLOWED)

  touchChat()
  return { ok: true }
}

const reactionSchema = z.object({
  messageId: uuidSchema,
  emoji: z.string().trim().min(1, 'Choose an emoji.').max(32, 'That emoji is too long.'),
})

export async function toggleReactionAction(
  input: unknown,
): Promise<{ ok: true; active: boolean } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = reactionSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id, org_id, deleted_at')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat reaction message read', readError)
  if (!message || message.deleted_at !== null)
    return fail('That message is not available.')
  if (message.org_id === null) return fail('That message is not available.')

  const { data: existing } = await supabase
    .from('chat_reactions')
    .select('id')
    .eq('message_id', message.id)
    .eq('user_id', session.id)
    .eq('emoji', parsed.data.emoji)
    .maybeSingle()

  if (existing) {
    const { error } = await supabase.from('chat_reactions').delete().eq('id', existing.id)
    if (error) {
      logFailure('chat reaction remove', error)
      return fail('The reaction could not be removed. Please try again.')
    }
    touchChat()
    return { ok: true, active: false }
  }

  const { error } = await supabase.from('chat_reactions').insert({
    message_id: message.id,
    user_id: session.id,
    org_id: message.org_id,
    emoji: parsed.data.emoji,
  })

  if (error) {
    // A second tab may have inserted the same row; the unique key makes that a
    // no-op the person already wanted, not a failure.
    if (error.code !== '23505') {
      logFailure('chat reaction insert', error)
      return fail('The reaction could not be added. Please try again.')
    }
  }

  touchChat()
  return { ok: true, active: true }
}

const messageRefSchema = z.object({ messageId: uuidSchema })

export async function pinMessageAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = messageRefSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id, channel_id, deleted_at')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat pin message read', readError)
  if (!message || message.deleted_at !== null)
    return fail('That message is not available.')

  const context = await loadChannelContext(supabase, message.channel_id, session)
  if (!context) return fail(UNAVAILABLE)
  if (context.channel.orgId === null) return fail(UNAVAILABLE)

  const { error } = await supabase.from('chat_pins').upsert(
    {
      channel_id: context.channel.id,
      message_id: message.id,
      org_id: context.channel.orgId,
      pinned_by: session.id,
    },
    { onConflict: 'channel_id,message_id', ignoreDuplicates: true },
  )

  if (error) {
    logFailure('chat pin insert', error)
    return fail('The message could not be pinned. Please try again.')
  }

  touchChat()
  return { ok: true }
}

export async function unpinMessageAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = messageRefSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id, channel_id')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat unpin message read', readError)
  if (!message) return fail('That message is not available.')

  const { error } = await supabase
    .from('chat_pins')
    .delete()
    .eq('channel_id', message.channel_id)
    .eq('message_id', message.id)

  if (error) {
    logFailure('chat pin remove', error)
    return fail('The message could not be unpinned. Please try again.')
  }

  touchChat()
  return { ok: true }
}

export async function markChannelReadAction(input: unknown): Promise<ActionResult> {
  const schema = z.object({ channelId: uuidSchema })
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, parsed.data.channelId, session)
  if (!context) return fail(UNAVAILABLE)

  const now = new Date().toISOString()

  if (context.member) {
    const { data, error } = await supabase
      .from('chat_channel_members')
      .update({ last_read_at: now })
      .eq('channel_id', context.channel.id)
      .eq('user_id', session.id)
      .select('user_id')

    if (error) {
      logFailure('chat read mark', error)
      return fail(GENERIC_FAILURE)
    }
    if (!data || data.length === 0) return fail(NOT_ALLOWED)
  } else {
    // A standard-channel team member may never have had a row; reading the
    // channel creates their state. The self-join policy allows it.
    const { error } = await supabase.from('chat_channel_members').insert({
      channel_id: context.channel.id,
      user_id: session.id,
      role: 'member',
      last_read_at: now,
      added_by: session.id,
    })
    if (error) {
      logFailure('chat read mark insert', error)
      return fail(GENERIC_FAILURE)
    }
  }

  touchChat()
  return { ok: true }
}

// ── Attachments ─────────────────────────────────────────────────────────────

/**
 * MIME allow-list for the `chat` bucket (0079). A declared type is not
 * evidence: PDF and image uploads are sniffed from their magic bytes, and a
 * mismatch is rejected before the object is written.
 */
const ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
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
])

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
}

/** A browser may hand over an empty `type`; the extension is then the hint. */
function mimeFromName(name: string): string | null {
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  if (extension === 'jpeg') return 'image/jpeg'
  if (extension === 'zip') return 'application/zip'
  for (const [mime, known] of Object.entries(MIME_EXTENSION)) {
    if (known === extension) return mime
  }
  return null
}

/** Magic-byte check: returns the sniffed family, or null for an opaque type. */
function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return 'application/pdf'
  }
  return null
}

function safeFileName(raw: string, mime: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 80)
  if (cleaned.length > 0) return cleaned
  return `file.${MIME_EXTENSION[mime] ?? 'bin'}`
}

const uploadAttachmentSchema = z.object({
  channelId: uuidSchema,
  messageId: uuidSchema.optional(),
})

/**
 * Uploads one file to `chat/<channelId>/<uuid>-<safe-name>`.
 *
 * The channel post permission is checked **before** a byte is written: an
 * archived conversation or one the caller cannot post to is refused with no
 * object left behind. When `messageId` names a message the caller wrote, the
 * attachment row is created immediately; otherwise the object is staged and
 * `sendChatMessageAction` links it to the message it creates, which is why a
 * draft has no orphan row. A row-insert failure removes the object.
 */
export async function uploadChatAttachmentAction(formData: FormData): Promise<
  | {
      ok: true
      /**
       * The attachment row's id when a message was named, otherwise the staged
       * object key. The composer hands it straight back in
       * `sendChatMessageAction({ attachmentIds })`, which accepts either.
       */
      attachmentId: string
      storagePath: string
      fileName: string
      mimeType: string
      sizeBytes: number
      staged: boolean
    }
  | Failure
> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  // The multipart payload is narrowed like any other request body: ids are
  // validated, and the file is checked by size, declared type and magic bytes.
  const rawChannelId = formData.get('channelId')
  const rawMessageId = formData.get('messageId')
  if (typeof rawChannelId !== 'string' || rawChannelId.length === 0) {
    return fail('Choose a channel first.')
  }
  const parsed = uploadAttachmentSchema.safeParse({
    channelId: rawChannelId,
    messageId:
      typeof rawMessageId === 'string' && rawMessageId.trim().length > 0
        ? rawMessageId
        : undefined,
  })
  if (!parsed.success) {
    return fail(firstIssue(parsed.error, 'Choose a channel first.'))
  }

  const { channelId, messageId } = parsed.data
  const file = formData.get('file')

  if (!(file instanceof File)) return fail('Choose a file to attach.')
  if (file.size === 0) return fail('That file is empty.')
  if (file.size > MAX_ATTACHMENT_BYTES) return fail('Attach a file of 10 MB or less.')

  const supabase = await createClient()
  const context = await loadChannelContext(supabase, channelId, session)
  if (!context) return fail(UNAVAILABLE)
  if (!canPostInChannel(context)) {
    return fail('This conversation is archived and no longer accepts files.')
  }
  if (context.channel.orgId === null) return fail(UNAVAILABLE)
  const orgId = context.channel.orgId

  const declaredMime = (file.type || mimeFromName(file.name) || '').toLowerCase()
  if (!ALLOWED_MIME.has(declaredMime)) return fail('That file type is not allowed.')

  const buffer = Buffer.from(await file.arrayBuffer())
  const sniffed = sniffMime(buffer)

  // Images and PDFs must actually be what they claim; an opaque office file has
  // no reliable magic bytes and is accepted on its declared type.
  if (declaredMime.startsWith('image/') || declaredMime === 'application/pdf') {
    if (sniffed !== declaredMime) return fail('That file does not match its type.')
  } else if (sniffed !== null && sniffed !== declaredMime) {
    return fail('That file does not match its type.')
  }

  // The message must exist, be in this channel and be the caller's own before a
  // row can reference it.
  if (messageId !== undefined) {
    const { data: message } = await supabase
      .from('chat_messages')
      .select('id, channel_id, sender_id')
      .eq('id', messageId)
      .maybeSingle()

    if (
      !message ||
      message.channel_id !== context.channel.id ||
      message.sender_id !== session.id
    ) {
      return fail('Upload a file after the message exists, or send it with a new one.')
    }
  }

  const fileName = safeFileName(file.name, declaredMime)
  const storagePath = `chat/${context.channel.id}/${randomUUID()}-${fileName}`

  const { error: uploadError } = await supabase.storage
    .from('chat')
    .upload(storagePath, buffer, { contentType: declaredMime, upsert: false })

  if (uploadError) {
    logFailure('chat attachment upload', uploadError)
    return fail('The file could not be uploaded. Please try again.')
  }

  if (messageId !== undefined) {
    const { data: attachment, error: insertError } = await supabase
      .from('chat_attachments')
      .insert({
        message_id: messageId,
        org_id: orgId,
        storage_path: storagePath,
        file_name: fileName,
        mime_type: declaredMime,
        size_bytes: buffer.byteLength,
        uploaded_by: session.id,
      })
      .select('id')
      .single()

    if (insertError || !attachment) {
      logFailure('chat attachment row insert', insertError)
      await removeStoredObjects(supabase, [storagePath])
      return fail('The file could not be attached. Please try again.')
    }

    touchChat()
    return {
      ok: true,
      attachmentId: attachment.id,
      storagePath,
      fileName,
      mimeType: declaredMime,
      sizeBytes: buffer.byteLength,
      staged: false,
    }
  }

  touchChat()
  return {
    ok: true,
    // A draft has no row yet (the table requires a message), so its handle is
    // the object key. It is opaque to the composer and validated again on send.
    attachmentId: storagePath,
    storagePath,
    fileName,
    mimeType: declaredMime,
    sizeBytes: buffer.byteLength,
    staged: true,
  }
}

async function removeStoredObjects(
  supabase: Db,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return
  const { error } = await supabase.storage.from('chat').remove([...paths])
  if (error) logFailure('chat attachment cleanup', error)
}

// ── Search and reports ──────────────────────────────────────────────────────

const searchSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, 'Type at least two characters.')
    .max(200, 'Keep the search under 200 characters.'),
  channelId: uuidSchema.optional(),
})

export async function searchChatAction(
  input: unknown,
): Promise<{ ok: true; results: ChatSearchHit[] } | Failure> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = searchSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  // The query filters `chat_messages` with the caller's client, so RLS decides
  // which channels are searched; a channel id the caller cannot see returns [].
  const results = await searchVisibleMessages(
    parsed.data.query,
    parsed.data.channelId ?? null,
  )

  touchChat()
  return { ok: true, results }
}

const reportSchema = z.object({
  messageId: uuidSchema,
  reason: z
    .string()
    .trim()
    .min(5, 'Describe the problem in at least a few words.')
    .max(1000, 'Keep the report under 1000 characters.'),
})

export async function reportChatMessageAction(input: unknown): Promise<ActionResult> {
  const session = await activeSession()
  if (!session) return fail('Active session required.')

  const parsed = reportSchema.safeParse(input)
  if (!parsed.success) return fail(firstIssue(parsed.error, GENERIC_FAILURE))

  const supabase = await createClient()
  const { data: message, error: readError } = await supabase
    .from('chat_messages')
    .select('id')
    .eq('id', parsed.data.messageId)
    .maybeSingle()

  if (readError) logFailure('chat report message read', readError)
  if (!message) return fail('That message is not available.')

  const { error } = await supabase.from('chat_reports').insert({
    message_id: message.id,
    reporter_id: session.id,
    reason: parsed.data.reason,
  })

  if (error) {
    logFailure('chat report insert', error)
    return fail('The report could not be sent. Please try again.')
  }

  touchChat()
  return { ok: true }
}
