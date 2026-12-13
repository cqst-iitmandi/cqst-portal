import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `/api/cron/*` at the edge.
 *
 * Both handlers are secret-guarded and must fail closed. The queue and the mail
 * adapters are mocked: a test must never send mail or touch Supabase.
 */

vi.mock('server-only', () => ({}))

const mocks = vi.hoisted(() => {
  class NotConfiguredError extends Error {
    readonly adapter: string
    constructor(adapter: string) {
      super(`the "${adapter}" adapter is not implemented`)
      this.name = 'NotConfiguredError'
      this.adapter = adapter
    }
  }

  return {
    NotConfiguredError,
    queue: vi.fn(),
    env: {
      cronSecret: 'cron-secret' as string | undefined,
      gmailUser: 'inbox@test' as string | undefined,
      gmailAppPassword: 'app-password' as string | undefined,
      emailProvider: 'gmail' as string,
      gmailInboundLabel: 'CQST',
    },
    inbound: {
      provider: null as unknown,
      error: null as unknown,
    },
  }
})

vi.mock('@/lib/env', () => ({ env: mocks.env }))

vi.mock('@/server/email', () => ({
  NotConfiguredError: mocks.NotConfiguredError,
  getInboundProvider: () => {
    if (mocks.inbound.error) throw mocks.inbound.error
    if (!mocks.inbound.provider) throw new Error('no inbound provider configured')
    return mocks.inbound.provider
  },
}))

vi.mock('@/server/email/queue', () => ({ processEmailOutbox: mocks.queue }))

const dispatch = await import('@/app/api/cron/dispatch/route')
const inbound = await import('@/app/api/cron/inbound/route')

const DISPATCH_URL = 'https://portal.test/api/cron/dispatch'
const INBOUND_URL = 'https://portal.test/api/cron/inbound'

function call(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { headers })
}

beforeEach(() => {
  mocks.env.cronSecret = 'cron-secret'
  mocks.env.gmailUser = 'inbox@test'
  mocks.env.gmailAppPassword = 'app-password'
  mocks.env.emailProvider = 'gmail'
  mocks.queue.mockReset()
  mocks.queue.mockResolvedValue({ processed: 2, sent: 2, failed: 0 })
  mocks.inbound.provider = {
    name: 'gmail-imap',
    fetchSince: async () => ({
      cursor: null,
      messages: [{ messageId: '<one@test>', subject: 'Hello' }],
    }),
  }
  mocks.inbound.error = null
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET/POST /api/cron/dispatch', () => {
  it('fails closed with 503 when CRON_SECRET is absent', async () => {
    mocks.env.cronSecret = undefined

    const response = await dispatch.GET(call(DISPATCH_URL, { authorization: 'Bearer anything' }))

    expect(response.status).toBe(503)
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.text()
    // The caller is not told which variable is missing.
    expect(text).not.toContain('CRON_SECRET')
  })

  it('answers 401 with no header and with a wrong secret', async () => {
    expect((await dispatch.GET(call(DISPATCH_URL))).status).toBe(401)
    expect(
      (await dispatch.GET(call(DISPATCH_URL, { authorization: 'Bearer wrong' }))).status,
    ).toBe(401)
    expect(mocks.queue).not.toHaveBeenCalled()
  })

  it('runs a bounded batch with the correct secret', async () => {
    const response = await dispatch.GET(
      call(DISPATCH_URL, { authorization: 'Bearer cron-secret' }),
    )

    expect(response.status).toBe(200)
    expect(mocks.queue).toHaveBeenCalledTimes(1)
    // The batch is bounded: one call cannot drain an unbounded backlog.
    expect(mocks.queue).toHaveBeenCalledWith(20)
    expect(await response.json()).toEqual({ ok: true, processed: 2, sent: 2, failed: 0 })
  })

  it('accepts a case-insensitive bearer scheme', async () => {
    const response = await dispatch.POST(
      new Request(DISPATCH_URL, {
        method: 'POST',
        headers: { authorization: 'bearer cron-secret' },
      }),
    )

    expect(response.status).toBe(200)
    expect(mocks.queue).toHaveBeenCalledTimes(1)
  })

  it('answers 503 when the mail adapter is not configured', async () => {
    mocks.queue.mockRejectedValue(new mocks.NotConfiguredError('resend'))

    const response = await dispatch.GET(
      call(DISPATCH_URL, { authorization: 'Bearer cron-secret' }),
    )

    expect(response.status).toBe(503)
    expect(((await response.json()) as { ok: boolean }).ok).toBe(false)
  })

  it('answers 500 without leaking the failure detail', async () => {
    mocks.queue.mockRejectedValue(new Error('duplicate key value violates unique constraint'))

    const response = await dispatch.GET(
      call(DISPATCH_URL, { authorization: 'Bearer cron-secret' }),
    )
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(text).not.toContain('unique constraint')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('is idempotent at the transport level: a second call re-runs the queue', async () => {
    await dispatch.GET(call(DISPATCH_URL, { authorization: 'Bearer cron-secret' }))
    await dispatch.GET(call(DISPATCH_URL, { authorization: 'Bearer cron-secret' }))

    // Idempotency lives in the lease/claim inside `processEmailOutbox`; the
    // route must not add its own state, so both calls reach it.
    expect(mocks.queue).toHaveBeenCalledTimes(2)
  })
})

describe('GET/POST /api/cron/inbound', () => {
  it('fails closed with 503 when CRON_SECRET is absent', async () => {
    mocks.env.cronSecret = undefined

    const response = await inbound.GET(call(INBOUND_URL))

    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).not.toContain('CRON_SECRET')
  })

  it('answers 401 without the secret', async () => {
    const response = await inbound.GET(call(INBOUND_URL))

    expect(response.status).toBe(401)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 503 when the inbound credentials are missing', async () => {
    mocks.env.gmailAppPassword = undefined

    const response = await inbound.GET(
      call(INBOUND_URL, { authorization: 'Bearer cron-secret' }),
    )

    expect(response.status).toBe(503)
    expect(((await response.json()) as { ok: boolean }).ok).toBe(false)
  })

  it('returns one message and stores nothing', async () => {
    const response = await inbound.GET(
      call(INBOUND_URL, { authorization: 'Bearer cron-secret' }),
    )
    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      provider: 'gmail-imap',
      messageId: '<one@test>',
      subject: 'Hello',
    })
    // No body, no attachments, no ledger id: the probe is diagnostic only.
    expect(body).not.toHaveProperty('text')
    expect(body).not.toHaveProperty('attachments')
  })

  it('answers 502 and truncates an unexpected provider failure', async () => {
    mocks.inbound.error = new Error('x'.repeat(600))

    const response = await inbound.POST(
      new Request(INBOUND_URL, {
        method: 'POST',
        headers: { authorization: 'Bearer cron-secret' },
      }),
    )
    const body = (await response.json()) as { error: string }

    expect(response.status).toBe(502)
    expect(body.error.length).toBeLessThanOrEqual(300)
  })

  it('answers 503 when the provider itself is not configured', async () => {
    mocks.inbound.error = new mocks.NotConfiguredError('smtp')

    const response = await inbound.GET(
      call(INBOUND_URL, { authorization: 'Bearer cron-secret' }),
    )
    const body = (await response.json()) as { adapter?: string; provider?: string }

    expect(response.status).toBe(503)
    expect(body.provider).toBe('smtp')
  })
})
