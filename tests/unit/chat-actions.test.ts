import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { DM_MAX_MEMBERS, dmKindFor, dmMemberKey, sameDmMemberSet } from '@/lib/chat/dm'
import { formatChatBody } from '@/lib/chat/format'
import {
  countUnreadMessages,
  isChannelMuted,
  normaliseUnreadCount,
  totalUnread,
  unreadBadgeText,
} from '@/lib/chat/unread'

/**
 * Chat source contracts and pure arithmetic (CHAT_TEAMS_REWRITE §4, §5, §8).
 *
 * The action module is checked at the source level on purpose: every action must
 * open with the active-session gate and a Zod parse, must never return SQL text,
 * and must revalidate `/chat`. Those are the rules a reviewer would otherwise
 * have to diff by eye on every future change, and a unit test cannot run a
 * Server Action against Postgres.
 */

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')

const actionsSource = read('src/server/actions/chat.ts')
const queriesSource = read('src/server/queries/chat.ts')
const viewTypesSource = read('src/components/chat/types.ts')
const chatPageSource = read('src/app/(app)/chat/page.tsx')

/** Every action named in the contract, with its parameter shape. */
const ACTIONS = [
  'createTeamAction',
  'updateTeamAction',
  'archiveTeamAction',
  'addTeamMembersAction',
  'removeTeamMemberAction',
  'setTeamMemberRoleAction',
  'leaveTeamAction',
  'createChannelAction',
  'updateChannelAction',
  'archiveChannelAction',
  'addChannelMembersAction',
  'removeChannelMemberAction',
  'leaveChannelAction',
  'muteChannelAction',
  'startDmAction',
  'sendChatMessageAction',
  'editChatMessageAction',
  'deleteChatMessageAction',
  'toggleReactionAction',
  'pinMessageAction',
  'unpinMessageAction',
  'markChannelReadAction',
  'uploadChatAttachmentAction',
  'searchChatAction',
  'reportChatMessageAction',
] as const

/**
 * The slice from one exported action to the next. Helper functions between two
 * actions are included; that only makes the "contains" assertions looser, never
 * wrong about a missing gate in the action's own opening lines.
 */
function actionBody(name: string): string {
  const start = actionsSource.indexOf(`export async function ${name}(`)
  if (start < 0) return ''
  const rest = actionsSource.slice(start + 1)
  const next = rest.indexOf('\nexport async function ')
  return next < 0 ? rest : rest.slice(0, next)
}

describe('server action surface', () => {
  it('is a server module', () => {
    expect(actionsSource.startsWith("'use server'")).toBe(true)
  })

  it('exports every action in the contract with a parameter', () => {
    for (const name of ACTIONS) {
      expect(actionsSource, name).toContain(`export async function ${name}(`)
    }
  })

  it('has no WhatsApp or legacy channel_type reference left', () => {
    expect(actionsSource).not.toMatch(/whatsapp/i)
    expect(actionsSource).not.toMatch(/channel_type/i)
    expect(queriesSource).not.toMatch(/whatsapp/i)
    expect(queriesSource).not.toMatch(/channel_type/i)
  })

  it('gates every action on an active session and a Zod parse', () => {
    for (const name of ACTIONS) {
      const body = actionBody(name)
      expect(body, `${name}: active session`).toContain('activeSession()')
      expect(body, `${name}: safeParse`).toContain('safeParse(')
    }
  })

  it('revalidates the chat route after every action', () => {
    for (const name of ACTIONS) {
      expect(actionBody(name), `${name}: revalidate`).toContain('touchChat()')
    }
  })

  it('derives authority from the session and the visible row, never the browser', () => {
    expect(actionsSource).toContain('canManageChannel(')
    expect(actionsSource).toContain('canManageTeam(')
    expect(actionsSource).toContain('session.isSuperAdmin')
    // Office/chair seats are not chat moderators (contract §3): no seat helper
    // may appear in the chat module.
    expect(actionsSource).not.toContain('isOrgOffice')
    expect(actionsSource).not.toContain('isOrgChair')
  })

  it('returns a generic sentence, never SQL text', () => {
    expect(actionsSource).toContain('const GENERIC_FAILURE')
    expect(actionsSource).not.toMatch(/fail\(\s*error\??\.message/)
    expect(actionsSource).not.toMatch(/return\s*\{[^}]*message:\s*error/)
  })

  it('logs the database code server-side', () => {
    expect(actionsSource).toContain('function logFailure(')
    expect(actionsSource).toContain('error?.code')
  })
})

describe('action specifics', () => {
  it('creates a team and its General channel together, with a compensating rollback', () => {
    const body = actionBody('createTeamAction')
    expect(body).toContain("name: 'General'")
    expect(body).toContain('deleteTeamForRollback(')
    expect(body).toContain('chat_team_members')
    // The channel creator trigger owns the owner row; a second insert would
    // collide on (channel_id, user_id).
    expect(body).not.toContain("from('chat_channel_members')")
  })

  it('creates a channel whose creator row comes from the trigger, with rollback', () => {
    const body = actionBody('createChannelAction')
    expect(body).toContain('deleteChannelForRollback(')
    expect(body).not.toContain("role: 'owner'")
    expect(body).toContain("role: 'member'")
  })

  it('confines the rollback service role to the row it just created', () => {
    expect(actionsSource).toContain(".eq('id', teamId)")
    expect(actionsSource).toContain(".eq('created_by', creatorId)")
  })

  it('reuses a DM by its exact member set and bounds the size', () => {
    const body = actionBody('startDmAction')
    expect(body).toContain('findDmChannel(')
    expect(body).toContain('dmMemberKey(')
    expect(body).toContain('DM_MAX_MEMBERS')
    expect(body).toContain('findDmChannel(supabase, session.id, memberIds)')
    expect(body).toContain('if (others.length === 0)')
  })

  it('checks the reply parent is a root in the same channel', () => {
    const body = actionBody('sendChatMessageAction')
    expect(body).toContain('parent.channel_id !== context.channel.id')
    expect(body).toContain('parent.parent_id !== null')
    expect(body).toContain('chat_mentions')
    expect(body).toContain('notifyMessageRecipients(')
  })

  it('never puts a message body in a notification', () => {
    expect(actionsSource).toMatch(/body:\s*null,/)
    expect(actionsSource).toContain('event_key: `chat.activity:')
  })

  it('checks post permission before writing an attachment', () => {
    const body = actionBody('uploadChatAttachmentAction')
    const permission = body.indexOf('canPostInChannel(context)')
    const write = body.indexOf('.upload(storagePath')
    expect(permission).toBeGreaterThanOrEqual(0)
    expect(write).toBeGreaterThan(permission)
    expect(body).toContain('MAX_ATTACHMENT_BYTES')
    expect(body).toContain('ALLOWED_MIME')
    expect(body).toContain('sniffMime(')
    expect(body).toContain('removeStoredObjects(')
    expect(actionsSource).toContain(
      '`chat/${context.channel.id}/${randomUUID()}-${fileName}`',
    )
  })

  it('soft-deletes, stamps edits and toggles idempotently', () => {
    expect(actionBody('deleteChatMessageAction')).toContain('deleted_at')
    expect(actionBody('editChatMessageAction')).toContain('edited_at')
    const reaction = actionBody('toggleReactionAction')
    expect(reaction).toContain('active: true')
    expect(reaction).toContain('active: false')
    expect(reaction).toContain("'23505'")
    expect(actionBody('pinMessageAction')).toContain('ignoreDuplicates: true')
    expect(actionBody('markChannelReadAction')).toContain('last_read_at')
    expect(actionBody('muteChannelAction')).toContain('muted_until')
  })

  it('searches with escaped wildcards through the RLS-scoped query', () => {
    const body = actionBody('searchChatAction')
    expect(body).toContain('searchVisibleMessages(')
    expect(queriesSource).toContain('function likePattern(')
    expect(queriesSource).toContain('quotedFilterValue(')
    expect(queriesSource).toContain('.limit(200)')
  })
})

describe('query layer', () => {
  it('exports the read helpers the page needs, with no N+1 transcript load', () => {
    for (const name of [
      'loadChatSidebar',
      'loadChannel',
      'loadChannelPosts',
      'loadThread',
      'loadChatFiles',
    ]) {
      expect(queriesSource, name).toContain(`export async function ${name}(`)
    }
    expect(queriesSource).toContain('searchVisibleMessages')
    // Keyset, not offset.
    expect(queriesSource).toContain('created_at.lt.')
    expect(queriesSource).not.toContain('.range(')
  })

  it('names its columns instead of selecting everything', () => {
    expect(queriesSource).not.toContain(".select('*')")
  })

  it('exposes the visible team roster for the private-channel picker', () => {
    // The rail's team row carries the ids the channel dialog may offer, so the
    // picker never has to widen a private team to the org directory.
    expect(viewTypesSource).toContain('memberIds: string[]')
    expect(queriesSource).toContain('memberIds: string[]')
    expect(queriesSource).toContain('memberIds: teamRoster.get(team.id) ?? []')
    expect(chatPageSource).toContain('memberIds: team.memberIds')
  })

  it('loads the roster in one grouped read, not a query per member', () => {
    expect(queriesSource).toContain('async function loadTeamRoster(')
    // Team ids and candidate ids go through bounded `in.(...)` batches...
    expect(queriesSource).toContain(".from('chat_team_members')")
    expect(queriesSource).toContain(".in('team_id', batch)")
    // ...and the candidate list is the active-profile directory projection.
    expect(queriesSource).toContain(".from('directory')")
    expect(queriesSource).toContain('function chunkIds(')
  })
})

describe('formatting', () => {
  it('returns typed segments and never HTML', () => {
    const segments = formatChatBody('**hi** <script>alert(1)</script> `x` @guide')
    expect(segments.some((segment) => segment.type === 'bold')).toBe(true)
    expect(segments.some((segment) => segment.type === 'code')).toBe(true)
    expect(segments.some((segment) => segment.type === 'mention')).toBe(true)
    // A tag-shaped body is text: no segment can carry markup, and the only
    // link form is an explicit http(s) href.
    const allowed = new Set([
      'text',
      'bold',
      'italic',
      'code',
      'mention',
      'link',
      'break',
    ])
    expect(segments.every((segment) => allowed.has(segment.type))).toBe(true)
    expect(segments.some((segment) => segment.type === 'link')).toBe(false)
  })
})

describe('DM identity', () => {
  it('builds a deterministic key from a sorted member set', () => {
    expect(dmMemberKey(['b', 'a'])).toBe('a|b')
    expect(dmMemberKey(['b', 'a', 'a'])).toBe('a|b')
    expect(sameDmMemberSet(['b', 'a'], ['a', 'b'])).toBe(true)
    expect(sameDmMemberSet(['a'], ['a', 'b'])).toBe(false)
  })

  it('classifies a conversation by its size', () => {
    expect(dmKindFor(2)).toBe('dm')
    expect(dmKindFor(3)).toBe('group_dm')
    expect(dmKindFor(DM_MAX_MEMBERS)).toBe('group_dm')
  })
})

describe('unread arithmetic', () => {
  const self = 'user-self'
  const other = 'user-other'
  const readAt = '2026-12-14T08:00:00.000Z'

  it('counts only visible messages after the read mark', () => {
    expect(
      countUnreadMessages(
        [
          { senderId: other, createdAt: '2026-12-14T07:59:59.000Z' },
          { senderId: other, createdAt: readAt },
          { senderId: other, createdAt: '2026-12-14T08:00:01.000Z' },
          { senderId: self, createdAt: '2026-12-14T08:00:02.000Z' },
          { senderId: other, createdAt: '2026-12-14T08:00:03.000Z', deletedAt: readAt },
        ],
        { selfId: self, lastReadAt: readAt },
      ),
    ).toBe(1)
  })

  it('counts everything when nothing has been read', () => {
    expect(
      countUnreadMessages([{ senderId: other, createdAt: readAt }], {
        selfId: self,
        lastReadAt: null,
      }),
    ).toBe(1)
  })

  it('hides a muted channel from the total without mutating the records', () => {
    const now = Date.parse('2026-12-14T09:00:00.000Z')
    const muted = { count: 4, mutedUntil: '2026-12-14T10:00:00.000Z' }
    const open = { count: 2, mutedUntil: null }

    expect(isChannelMuted(muted.mutedUntil, now)).toBe(true)
    expect(totalUnread([muted, open], now)).toBe(2)
    expect(muted.count).toBe(4)
  })

  it('clamps counts and badge text', () => {
    expect(normaliseUnreadCount(-1)).toBe(0)
    expect(normaliseUnreadCount('7')).toBe(7)
    expect(normaliseUnreadCount(Number.NaN)).toBe(0)
    expect(unreadBadgeText(0)).toBe('')
    expect(unreadBadgeText(100)).toBe('99+')
  })
})
