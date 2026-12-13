import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The secret-guarded diagnostic endpoints.
 *
 * `/api/mail/probe` can send real mail and `/api/email-preview` renders a real
 * template, so both must fail closed when their own secret is missing or wrong,
 * and the probe's allow-list must never become an open relay. Providers and
 * renderers are mocked; nothing leaves the process.
 */

vi.mock('server-only', () => ({}))

const mocks = vi.hoisted(() => ({
  env: {
    mailProbeSecret: 'probe-secret' as string | undefined,
    emailPreviewSecret: 'preview-secret' as string | undefined,
  },
  send: vi.fn(),
  render: vi.fn(),
  rateLimit: vi.fn(),
  allowlist: 'allowed@example.test,trusted.example',
}))

vi.mock('@/lib/env', () => ({ env: mocks.env }))

vi.mock('@/server/email', () => ({
  getEmailProvider: () => ({ name: 'mock', send: mocks.send }),
}))

vi.mock('@/server/security/rate-limit', () => ({
  clientAddress: async () => '198.51.100.7',
  enforceRateLimit: mocks.rateLimit,
}))

vi.mock('@/emails/previews', () => ({
  emailPreviewSamples: {
    welcome: { element: 'welcome-element' },
  },
}))

vi.mock('@/server/email/render', () => ({ renderEmailNow: mocks.render }))

const probe = await import('@/app/api/mail/probe/route')
const preview = await import('@/app/api/email-preview/[template]/route')

function probeRequest(
  headers: Record<string, string> = {},
  body?: string,
): Request {
  return new Request('https://portal.test/api/mail/probe', {
    method: 'POST',
    headers,
    body,
  })
}

function previewRequest(
  template: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return preview.GET(new Request(`https://portal.test/api/email-preview/${template}`, { headers }), {
    params: Promise.resolve({ template }),
  })
}

beforeEach(() => {
  mocks.env.mailProbeSecret = 'probe-secret'
  mocks.env.emailPreviewSecret = 'preview-secret'
  mocks.send.mockReset()
  mocks.send.mockResolvedValue({ ok: true, providerId: 'msg-1' })
  mocks.render.mockReset()
  mocks.render.mockReturnValue({ html: '<html><body>preview</body></html>' })
  mocks.rateLimit.mockReset()
  mocks.rateLimit.mockResolvedValue(true)
  vi.stubEnv('MAIL_PROBE_ALLOWLIST', mocks.allowlist)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /api/mail/probe', () => {
  it('fails closed with 401 when no probe secret is configured', async () => {
    mocks.env.mailProbeSecret = undefined

    const response = await probe.POST(
      probeRequest({ 'x-probe-secret': 'anything', 'content-type': 'application/json' }, '{}'),
    )

    expect(response.status).toBe(401)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('answers 401 for a wrong secret', async () => {
    const response = await probe.POST(
      probeRequest({ 'x-probe-secret': 'wrong', 'content-type': 'application/json' }, '{}'),
    )

    expect(response.status).toBe(401)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('answers 403 and sends nothing when the allow-list is empty', async () => {
    vi.stubEnv('MAIL_PROBE_ALLOWLIST', '')

    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'someone@example.test' }),
      ),
    )

    expect(response.status).toBe(403)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('sends to an allow-listed address', async () => {
    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'allowed@example.test' }),
      ),
    )

    expect(response.status).toBe(200)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      to: [{ email: 'allowed@example.test' }],
    })
  })

  it('allows an address on an allow-listed domain', async () => {
    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'someone@trusted.example' }),
      ),
    )

    expect(response.status).toBe(200)
  })

  it('refuses a recipient outside the allow-list', async () => {
    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'stranger@elsewhere.test' }),
      ),
    )

    expect(response.status).toBe(403)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('answers 429 when the throttle denies', async () => {
    mocks.rateLimit.mockResolvedValue(false)

    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'allowed@example.test' }),
      ),
    )

    expect(response.status).toBe(429)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('answers 400 for invalid JSON and 422 for a bad recipient', async () => {
    const invalid = await probe.POST(
      probeRequest({ 'x-probe-secret': 'probe-secret' }, 'not-json'),
    )
    expect(invalid.status).toBe(400)

    const badTo = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'no-at-sign' }),
      ),
    )
    expect(badTo.status).toBe(422)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('answers 502 when the provider throws', async () => {
    mocks.send.mockRejectedValue(new Error('connection reset'))

    const response = await probe.POST(
      probeRequest(
        { 'x-probe-secret': 'probe-secret', 'content-type': 'application/json' },
        JSON.stringify({ to: 'allowed@example.test' }),
      ),
    )

    expect(response.status).toBe(502)
    expect(((await response.json()) as { ok: boolean }).ok).toBe(false)
  })
})

describe('GET /api/email-preview/[template]', () => {
  it('answers 404 when no preview secret is configured', async () => {
    mocks.env.emailPreviewSecret = undefined

    const response = await previewRequest('welcome', { 'x-preview-secret': 'anything' })

    expect(response.status).toBe(404)
    expect(mocks.render).not.toHaveBeenCalled()
  })

  it('answers 401 for a wrong secret', async () => {
    const response = await previewRequest('welcome', { 'x-preview-secret': 'wrong' })

    expect(response.status).toBe(401)
    expect(mocks.render).not.toHaveBeenCalled()
  })

  it('answers 404 for an unknown template without rendering it', async () => {
    const response = await previewRequest('../../etc/passwd', {
      'x-preview-secret': 'preview-secret',
    })

    expect(response.status).toBe(404)
    expect(mocks.render).not.toHaveBeenCalled()
  })

  it('renders a known template with no caching', async () => {
    const response = await previewRequest('welcome', {
      'x-preview-secret': 'preview-secret',
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-cqst-preview')).toBe('welcome')
    expect(await response.text()).toContain('preview')
  })
})
