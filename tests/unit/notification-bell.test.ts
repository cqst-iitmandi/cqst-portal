import { describe, expect, it } from 'vitest'

import {
  UNREAD_COUNT_PATH,
  UNREAD_POLL_ACTIVE_MS,
  UNREAD_POLL_IDLE_MS,
  nextUnreadPollDelayMs,
  readUnreadCountPayload,
  requestMatchesEtag,
  unreadCountEtag,
} from '@/lib/notification-bell'

/**
 * The bell's contract (audit 08 §15): a conditional GET, a per-person ETag, and
 * a poll that backs off and stops while the tab is hidden (the visibility guard
 * lives in the component; the schedule it consumes is asserted here).
 */

describe('nextUnreadPollDelayMs', () => {
  it('polls once a minute while something is waiting', () => {
    expect(nextUnreadPollDelayMs(1)).toBe(UNREAD_POLL_ACTIVE_MS)
    expect(nextUnreadPollDelayMs(42)).toBe(UNREAD_POLL_ACTIVE_MS)
  })

  it('backs off to five minutes at zero', () => {
    expect(nextUnreadPollDelayMs(0)).toBe(UNREAD_POLL_IDLE_MS)
    expect(UNREAD_POLL_IDLE_MS).toBeGreaterThan(UNREAD_POLL_ACTIVE_MS)
  })

  it('treats an unknown count as active and a negative count as empty', () => {
    expect(nextUnreadPollDelayMs(null)).toBe(UNREAD_POLL_ACTIVE_MS)
    expect(nextUnreadPollDelayMs(-3)).toBe(UNREAD_POLL_IDLE_MS)
    expect(nextUnreadPollDelayMs(Number.NaN)).toBe(UNREAD_POLL_ACTIVE_MS)
  })
})

describe('readUnreadCountPayload', () => {
  it('reads the count from a successful body', () => {
    expect(readUnreadCountPayload({ ok: true, count: 7 })).toBe(7)
    expect(readUnreadCountPayload({ ok: true, count: 0 })).toBe(0)
  })

  it('truncates a fractional count instead of rendering it', () => {
    expect(readUnreadCountPayload({ ok: true, count: 3.9 })).toBe(3)
  })

  it('refuses an error envelope, a missing count and a negative count', () => {
    expect(readUnreadCountPayload({ ok: false, error: 'Unauthorized.' })).toBeNull()
    expect(readUnreadCountPayload({ ok: true })).toBeNull()
    expect(readUnreadCountPayload({ ok: true, count: -1 })).toBeNull()
    expect(readUnreadCountPayload({ ok: true, count: '5' })).toBeNull()
    expect(readUnreadCountPayload({ count: 5 })).toBeNull()
  })

  it('refuses anything that is not an object', () => {
    expect(readUnreadCountPayload(null)).toBeNull()
    expect(readUnreadCountPayload(undefined)).toBeNull()
    expect(readUnreadCountPayload('{"ok":true,"count":2}')).toBeNull()
    expect(readUnreadCountPayload([2])).toBeNull()
  })
})

describe('unreadCountEtag', () => {
  const alice = '11111111-1111-4111-8111-111111111111'
  const bob = '22222222-2222-4222-8222-222222222222'

  it('changes when the count changes', () => {
    expect(unreadCountEtag(alice, 3)).not.toBe(unreadCountEtag(alice, 4))
  })

  it('is stable for the same person and count', () => {
    expect(unreadCountEtag(alice, 3)).toBe(unreadCountEtag(alice, 3))
  })

  it('never lets two people share a tag at the same count', () => {
    // A shared cache that ignored `Vary: Cookie` must still see two different
    // validators, or one person's 304 would validate the other's body.
    expect(unreadCountEtag(alice, 0)).not.toBe(unreadCountEtag(bob, 0))
  })

  it('is a weak entity tag, as RFC 9110 allows for a derived count', () => {
    expect(unreadCountEtag(alice, 2)).toMatch(/^W\/"[^"]+"$/)
  })

  it('treats a negative or non-finite count as zero', () => {
    expect(unreadCountEtag(alice, -1)).toBe(unreadCountEtag(alice, 0))
    expect(unreadCountEtag(alice, Number.NaN)).toBe(unreadCountEtag(alice, 0))
  })
})

describe('requestMatchesEtag', () => {
  const etag = unreadCountEtag('user-1', 4)

  it('matches the tag it issued', () => {
    expect(requestMatchesEtag(etag, etag)).toBe(true)
  })

  it('compares weakly, so a client may echo the opaque tag without the prefix', () => {
    expect(requestMatchesEtag(etag.replace(/^W\//, ''), etag)).toBe(true)
    expect(requestMatchesEtag(etag, etag.replace(/^W\//, ''))).toBe(true)
  })

  it('matches inside a list', () => {
    expect(requestMatchesEtag(`"other", ${etag}`, etag)).toBe(true)
  })

  it('accepts the * wildcard', () => {
    expect(requestMatchesEtag('*', etag)).toBe(true)
  })

  it('does not match a stale tag or a missing header', () => {
    expect(requestMatchesEtag(unreadCountEtag('user-1', 5), etag)).toBe(false)
    expect(requestMatchesEtag(null, etag)).toBe(false)
    expect(requestMatchesEtag('', etag)).toBe(false)
  })
})

describe('UNREAD_COUNT_PATH', () => {
  it('is a same-origin GET path, not a Server Action endpoint', () => {
    expect(UNREAD_COUNT_PATH).toBe('/api/notifications/count')
    expect(UNREAD_COUNT_PATH.startsWith('/api/')).toBe(true)
  })
})
