import { beforeEach, describe, expect, it, vi } from 'vitest'

import { signUnsubscribeToken } from '@/server/email/unsubscribe-token'

/**
 * `/api/unsubscribe` at the edge.
 *
 * The signed-token module is real (it is pure), so the tests exercise genuine
 * signatures, genuine expiry and genuine tampering. Only the database write and
 * the rate limiter are mocked: this suite must never reach Supabase.
 */

vi.mock('server-only', () => ({}))

const SECRET = 'route-test-signing-secret'

const { applyMock, rateLimitMock } = vi.hoisted(() => ({
  applyMock: vi.fn(),
  rateLimitMock: vi.fn(),
}))

vi.mock('@/lib/env', () => ({
  env: { appUrl: 'https://portal.test' },
}))

vi.mock('@/server/security/rate-limit', () => ({
  clientAddress: async () => '203.0.113.5',
  enforceRateLimit: rateLimitMock,
}))

vi.mock('@/server/email/unsubscribe', async () => {
  const tokens = await import('@/server/email/unsubscribe-token')
  return {
    verifyUnsubscribeLink: (token: string) => tokens.verifyUnsubscribeToken(token, SECRET),
    applyRoutineUnsubscribe: applyMock,
  }
})

const { GET, POST } = await import('@/app/api/unsubscribe/route')

const BASE = 'https://portal.test/api/unsubscribe'

function validToken(userId = 'user-1'): string {
  const token = signUnsubscribeToken({ userId, secret: SECRET })
  if (!token) throw new Error('could not mint a test token')
  return token
}

function expiredToken(): string {
  const token = signUnsubscribeToken({
    userId: 'user-1',
    secret: SECRET,
    now: new Date('2020-01-01T00:00:00Z'),
    ttlSeconds: 60,
  })
  if (!token) throw new Error('could not mint an expired test token')
  return token
}

function get(url: string): Promise<Response> {
  return GET(new Request(url))
}

function post(
  url: string,
  options: { body?: string; contentType?: string; accept?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.contentType) headers['content-type'] = options.contentType
  if (options.accept) headers.accept = options.accept
  return POST(new Request(url, { method: 'POST', headers, body: options.body }))
}

beforeEach(() => {
  applyMock.mockReset()
  applyMock.mockResolvedValue({ ok: true, alreadyOff: false })
  rateLimitMock.mockReset()
  rateLimitMock.mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/unsubscribe', () => {
  it('describes the action and never writes', async () => {
    const response = await get(`${BASE}?t=${encodeURIComponent(validToken())}`)

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Stop routine email?')
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('answers 400 without a token and never writes', async () => {
    const response = await get(BASE)

    expect(response.status).toBe(400)
    expect(await response.text()).toContain('No unsubscribe token was supplied')
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('is neutral for a tampered and an expired token: same 400, same page', async () => {
    const tampered = await get(`${BASE}?t=not-a-real-token`)
    const expired = await get(`${BASE}?t=${encodeURIComponent(expiredToken())}`)

    // 410 would tell a caller the token was once genuine. Both cases must look
    // identical, so neither status nor body enumerates a past user.
    expect(tampered.status).toBe(400)
    expect(expired.status).toBe(400)
    expect(await tampered.text()).toBe(await expired.text())
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('never caches a token-bearing page and sends no referrer', async () => {
    const response = await get(`${BASE}?t=${encodeURIComponent(validToken())}`)

    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })
})

describe('POST /api/unsubscribe', () => {
  it('applies an RFC 8058 one-click POST with the token in the URL', async () => {
    const token = validToken('user-42')

    const response = await post(`${BASE}?t=${encodeURIComponent(token)}`, {
      contentType: 'application/x-www-form-urlencoded',
      accept: '*/*',
      body: 'List-Unsubscribe=One-Click',
    })

    expect(response.status).toBe(200)
    expect(applyMock).toHaveBeenCalledTimes(1)
    expect(applyMock).toHaveBeenCalledWith({ userId: 'user-42', source: 'one-click' })
    expect(response.headers.get('content-type')).toContain('text/plain')
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('applies a form submission from the confirmation page', async () => {
    const token = validToken('user-7')
    applyMock.mockResolvedValue({ ok: true, alreadyOff: true })

    const response = await post(BASE, {
      contentType: 'application/x-www-form-urlencoded',
      accept: 'text/html,application/xhtml+xml',
      body: `t=${encodeURIComponent(token)}`,
    })

    const html = await response.text()
    expect(response.status).toBe(200)
    expect(applyMock).toHaveBeenCalledWith({ userId: 'user-7', source: 'link' })
    expect(html).toContain('Routine email is off')
    expect(html).toContain('already off')
  })

  it('applies a JSON body from a script', async () => {
    const token = validToken('user-9')

    const response = await post(BASE, {
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({ t: token }),
    })

    expect(response.status).toBe(200)
    expect(applyMock).toHaveBeenCalledWith({ userId: 'user-9', source: 'one-click' })
  })

  it('answers 400 for an invalid token with no reason field and no write', async () => {
    const response = await post(BASE, {
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({ t: 'eyJ1IjoieCJ9.bad' }),
    })

    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(400)
    expect(body.ok).toBe(false)
    expect(body).not.toHaveProperty('reason')
    expect(applyMock).not.toHaveBeenCalled()
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('answers 400, not 410, for an expired token', async () => {
    const response = await post(`${BASE}?t=${encodeURIComponent(expiredToken())}`, {
      contentType: 'application/json',
      accept: 'application/json',
    })

    expect(response.status).toBe(400)
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('answers 400 when no token arrives at all', async () => {
    const response = await post(BASE, {
      contentType: 'application/x-www-form-urlencoded',
      accept: 'application/json',
      body: 'List-Unsubscribe=One-Click',
    })

    expect(response.status).toBe(400)
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('answers 429 without writing when the limiter denies', async () => {
    rateLimitMock.mockResolvedValue(false)

    const response = await post(`${BASE}?t=${encodeURIComponent(validToken())}`, {
      contentType: 'application/x-www-form-urlencoded',
      accept: 'application/json',
    })

    expect(response.status).toBe(429)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('answers 500 without writing when the opt-out cannot be recorded', async () => {
    applyMock.mockResolvedValue({ ok: false, alreadyOff: false })

    const response = await post(`${BASE}?t=${encodeURIComponent(validToken())}`, {
      contentType: 'application/json',
      accept: 'application/json',
    })

    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('is idempotent: a second POST for the same token still answers 200', async () => {
    const token = validToken('user-1')

    const first = await post(`${BASE}?t=${encodeURIComponent(token)}`, {
      contentType: 'application/json',
      accept: 'application/json',
    })
    const second = await post(`${BASE}?t=${encodeURIComponent(token)}`, {
      contentType: 'application/json',
      accept: 'application/json',
    })

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(applyMock).toHaveBeenCalledTimes(2)
  })
})
