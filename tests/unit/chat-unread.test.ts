import { describe, expect, it } from 'vitest'

import { dmKindFor, dmMemberKey, sameDmMemberSet } from '@/lib/chat/dm'
import {
  countUnreadMessages,
  isChannelMuted,
  normaliseUnreadCount,
  totalUnread,
  unreadBadgeText,
} from '@/lib/chat/unread'

/**
 * Unread arithmetic and DM identity (docs/CHAT_TEAMS_REWRITE.md §1, §3).
 *
 * These are pure helpers shared by the rail, the nav badge and the query layer,
 * so they are pinned here: the total excludes muted conversations, a count can
 * never be negative, and one member set means exactly one conversation.
 */

const NOW = Date.parse('2026-12-14T09:00:00.000Z')

describe('totalUnread', () => {
  it('is zero with no channels', () => {
    expect(totalUnread([], NOW)).toBe(0)
  })

  it('is zero when every channel is read', () => {
    expect(
      totalUnread(
        [
          { count: 0, mutedUntil: null },
          { count: 0, mutedUntil: null },
        ],
        NOW,
      ),
    ).toBe(0)
  })

  it('adds one positive channel', () => {
    expect(totalUnread([{ count: 4, mutedUntil: null }], NOW)).toBe(4)
  })

  it('adds several channels, in any order', () => {
    const channels = [
      { count: 1, mutedUntil: null },
      { count: 2, mutedUntil: null },
      { count: 3, mutedUntil: null },
    ]

    expect(totalUnread(channels, NOW)).toBe(6)
    expect(totalUnread([...channels].reverse(), NOW)).toBe(6)
  })

  it('omits a channel muted until later and keeps one whose mute expired', () => {
    const channels = [
      { count: 5, mutedUntil: '2026-12-14T10:00:00.000Z' },
      { count: 2, mutedUntil: '2026-12-14T08:00:00.000Z' },
      { count: 1, mutedUntil: null },
    ]

    expect(totalUnread(channels, NOW)).toBe(3)
  })

  it('treats a muted-until exactly at now as unmuted', () => {
    expect(
      totalUnread(
        [{ count: 3, mutedUntil: '2026-12-14T09:00:00.000Z' }],
        NOW,
      ),
    ).toBe(3)
  })

  it('clamps invalid counts and caps the total', () => {
    expect(
      totalUnread(
        [
          { count: -5, mutedUntil: null },
          { count: Number.NaN, mutedUntil: null },
          { count: 2.9, mutedUntil: null },
        ],
        NOW,
      ),
    ).toBe(2)

    expect(
      totalUnread(
        [
          { count: 9_000, mutedUntil: null },
          { count: 9_000, mutedUntil: null },
        ],
        NOW,
      ),
    ).toBe(9_999)
  })

  it('does not mutate the channel list', () => {
    const channels = Object.freeze([
      Object.freeze({ count: 2, mutedUntil: null }),
    ])

    expect(totalUnread(channels, NOW)).toBe(2)
  })
})

describe('normaliseUnreadCount', () => {
  it('passes through a non-negative integer', () => {
    expect(normaliseUnreadCount(7)).toBe(7)
    expect(normaliseUnreadCount(0)).toBe(0)
  })

  it('truncates fractions and clamps the range', () => {
    expect(normaliseUnreadCount(2.9)).toBe(2)
    expect(normaliseUnreadCount(-3)).toBe(0)
    expect(normaliseUnreadCount(50_000)).toBe(9_999)
  })

  it('reads a numeric string and rejects everything else', () => {
    expect(normaliseUnreadCount('12')).toBe(12)
    expect(normaliseUnreadCount('')).toBe(0)
    expect(normaliseUnreadCount('many')).toBe(0)
    expect(normaliseUnreadCount(null)).toBe(0)
    expect(normaliseUnreadCount(undefined)).toBe(0)
  })
})

describe('unreadBadgeText', () => {
  it('is empty at zero and capped above 99', () => {
    expect(unreadBadgeText(0)).toBe('')
    expect(unreadBadgeText(-1)).toBe('')
    expect(unreadBadgeText(5)).toBe('5')
    expect(unreadBadgeText(99)).toBe('99')
    expect(unreadBadgeText(100)).toBe('99+')
  })
})

describe('countUnreadMessages', () => {
  const self = 'user-self'
  const other = 'user-other'
  const readAt = '2026-12-14T08:00:00.000Z'

  it('is zero with no messages', () => {
    expect(countUnreadMessages([], { selfId: self, lastReadAt: readAt })).toBe(0)
  })

  it('counts only messages after the read mark', () => {
    const messages = [
      { senderId: other, createdAt: '2026-12-14T07:00:00.000Z' },
      { senderId: other, createdAt: readAt },
      { senderId: other, createdAt: '2026-12-14T08:30:00.000Z' },
    ]

    expect(countUnreadMessages(messages, { selfId: self, lastReadAt: readAt })).toBe(1)
  })

  it('excludes the caller and soft-deleted messages', () => {
    const messages = [
      { senderId: self, createdAt: '2026-12-14T08:30:00.000Z' },
      { senderId: other, createdAt: '2026-12-14T08:31:00.000Z' },
      { senderId: other, createdAt: '2026-12-14T08:32:00.000Z', deletedAt: readAt },
    ]

    expect(countUnreadMessages(messages, { selfId: self, lastReadAt: readAt })).toBe(1)
  })

  it('counts everything visible when nothing has been read', () => {
    const messages = [
      { senderId: other, createdAt: '2026-12-01T00:00:00.000Z' },
      { senderId: other, createdAt: '2026-12-02T00:00:00.000Z' },
    ]

    expect(countUnreadMessages(messages, { selfId: self, lastReadAt: null })).toBe(2)
  })

  it('skips an unparseable timestamp instead of creating a stuck badge', () => {
    const messages = [
      { senderId: other, createdAt: 'not-a-date' },
      { senderId: other, createdAt: '2026-12-14T08:30:00.000Z' },
    ]

    expect(countUnreadMessages(messages, { selfId: self, lastReadAt: readAt })).toBe(1)
  })
})

describe('isChannelMuted', () => {
  it('is false without a mute and after it ends', () => {
    expect(isChannelMuted(null, NOW)).toBe(false)
    expect(isChannelMuted(undefined, NOW)).toBe(false)
    expect(isChannelMuted('2026-12-14T08:00:00.000Z', NOW)).toBe(false)
    expect(isChannelMuted('not-a-date', NOW)).toBe(false)
  })

  it('is true until the mute end', () => {
    expect(isChannelMuted('2026-12-14T10:00:00.000Z', NOW)).toBe(true)
  })
})

describe('DM dedupe key', () => {
  it('does not depend on the order people were picked', () => {
    expect(dmMemberKey(['user-a', 'user-b'])).toBe(dmMemberKey(['user-b', 'user-a']))
  })

  it('is stable for three or more members', () => {
    const expected = dmMemberKey(['user-a', 'user-b', 'user-c'])

    expect(dmMemberKey(['user-c', 'user-a', 'user-b'])).toBe(expected)
    expect(dmMemberKey(['user-b', 'user-c', 'user-a'])).toBe(expected)
    expect(dmMemberKey(['user-a', 'user-b', 'user-c'])).toBe(expected)
  })

  it('treats repeated ids and casing as one member set', () => {
    expect(dmMemberKey(['User-B', 'user-a', 'user-a'])).toBe(
      dmMemberKey(['user-a', 'user-b']),
    )
  })

  it('separates different member sets', () => {
    expect(dmMemberKey(['user-a', 'user-b'])).not.toBe(
      dmMemberKey(['user-a', 'user-c']),
    )
    expect(dmMemberKey(['user-a', 'user-b'])).not.toBe(
      dmMemberKey(['user-a', 'user-b', 'user-c']),
    )
  })

  it('cannot collide when ids are joined into one string', () => {
    expect(dmMemberKey(['ab', 'c'])).not.toBe(dmMemberKey(['a', 'bc']))
  })

  it('ignores blank ids', () => {
    expect(dmMemberKey(['user-a', '  ', 'user-b'])).toBe(
      dmMemberKey(['user-a', 'user-b']),
    )
  })

  it('backs the set comparison used by the action', () => {
    expect(sameDmMemberSet(['user-b', 'user-a'], ['user-a', 'user-b'])).toBe(true)
    expect(sameDmMemberSet(['user-a'], ['user-a', 'user-b'])).toBe(false)
  })

  it('classifies two people as a DM and three as a group', () => {
    expect(dmKindFor(1)).toBe('dm')
    expect(dmKindFor(2)).toBe('dm')
    expect(dmKindFor(3)).toBe('group_dm')
    expect(dmKindFor(20)).toBe('group_dm')
  })
})
