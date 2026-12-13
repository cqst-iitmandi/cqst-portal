import { describe, expect, it } from 'vitest'

import {
  listUnsubscribeHeaders,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from '@/server/email/unsubscribe-token'

const SECRET = 'test-signing-secret'
const OTHER = 'a-different-secret'
const NOW = new Date('2026-12-13T04:30:00Z')

describe('unsubscribe token', () => {
  it('round-trips the person and the expiry', () => {
    const token = signUnsubscribeToken({
      userId: 'user-1',
      secret: SECRET,
      now: NOW,
      ttlSeconds: 3600,
    })

    expect(token).toBeTruthy()
    const verified = verifyUnsubscribeToken(token ?? '', SECRET, NOW)
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.payload.u).toBe('user-1')
      expect(verified.payload.e).toBe(Math.floor(NOW.getTime() / 1000) + 3600)
    }
  })

  it('is stable for the same input, so a retried send reuses the link', () => {
    const first = signUnsubscribeToken({ userId: 'user-1', secret: SECRET, now: NOW })
    const second = signUnsubscribeToken({ userId: 'user-1', secret: SECRET, now: NOW })
    expect(first).toBe(second)
  })

  it('refuses to mint without a signing key', () => {
    expect(signUnsubscribeToken({ userId: 'user-1', secret: null })).toBeNull()
    expect(signUnsubscribeToken({ userId: '', secret: SECRET })).toBeNull()
  })

  it('rejects a tampered payload and a wrong key', () => {
    const token = signUnsubscribeToken({ userId: 'user-1', secret: SECRET, now: NOW })
    const [payload, signature] = (token ?? '').split('.')

    const forgedPayload = Buffer.from(
      JSON.stringify({ u: 'user-2', e: Math.floor(NOW.getTime() / 1000) + 3600 }),
      'utf8',
    ).toString('base64url')

    expect(verifyUnsubscribeToken(`${forgedPayload}.${signature}`, SECRET, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })

    expect(verifyUnsubscribeToken(`${payload}.${signature}`, OTHER, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  it('rejects a malformed token', () => {
    expect(verifyUnsubscribeToken('not-a-token', SECRET, NOW)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifyUnsubscribeToken('a.b.c', SECRET, NOW)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('expires a link after its lifetime', () => {
    const token = signUnsubscribeToken({
      userId: 'user-1',
      secret: SECRET,
      now: NOW,
      ttlSeconds: 60,
    })
    const later = new Date(NOW.getTime() + 61_000)
    expect(verifyUnsubscribeToken(token ?? '', SECRET, later)).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('accepts the previous key during rotation and honours the version', () => {
    const previous = signUnsubscribeToken({ userId: 'user-1', secret: OTHER, now: NOW })
    expect(verifyUnsubscribeToken(previous ?? '', [SECRET, OTHER], NOW).ok).toBe(true)

    const versioned = signUnsubscribeToken({
      userId: 'user-1',
      secret: OTHER,
      now: NOW,
      version: 2,
    })
    expect(verifyUnsubscribeToken(versioned ?? '', [SECRET, OTHER], NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })
})

describe('List-Unsubscribe headers', () => {
  it('emits both RFC 2369 and RFC 8058 headers for an https link', () => {
    expect(
      listUnsubscribeHeaders('https://portal.example.edu/api/unsubscribe?t=abc'),
    ).toEqual({
      'List-Unsubscribe': '<https://portal.example.edu/api/unsubscribe?t=abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    })
  })

  it('emits nothing for a missing, relative or unsafe value', () => {
    expect(listUnsubscribeHeaders(null)).toEqual({})
    expect(listUnsubscribeHeaders('')).toEqual({})
    expect(listUnsubscribeHeaders('/api/unsubscribe?t=abc')).toEqual({})
    expect(listUnsubscribeHeaders('https://example.test/a b')).toEqual({})
    expect(listUnsubscribeHeaders('https://example.test/<script>')).toEqual({})
  })
})
