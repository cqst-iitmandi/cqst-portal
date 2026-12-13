import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `GET /api/health` at the edge.
 *
 * Two properties matter: `ok` reflects only the checks a release cannot serve
 * without, and an anonymous caller learns nothing about configuration. The
 * Supabase modules and the environment are mocked; no network is involved.
 */

vi.mock('server-only', () => ({}))

const state = vi.hoisted(() => ({
  env: {
    supabaseUrl: 'https://db.test' as string | undefined,
    supabaseAnonKey: 'anon-key' as string | undefined,
    supabaseSecretKey: 'secret-key' as string | undefined,
    gmailUser: 'mailer@test' as string | undefined,
    gmailAppPassword: 'app-password' as string | undefined,
    gmailOauthClientId: undefined as string | undefined,
    gmailOauthRefreshToken: undefined as string | undefined,
    smtpHost: undefined as string | undefined,
    smtpUser: undefined as string | undefined,
    smtpPassword: undefined as string | undefined,
    signingSecret: 'signing-secret' as string | undefined,
    cronSecret: 'cron-secret' as string | undefined,
  },
  databaseError: null as { message: string } | null,
  storageError: null as { message: string } | null,
  throwOnDatabase: false,
  databaseReads: 0,
}))

vi.mock('@/lib/env', () => ({ env: state.env }))

vi.mock('@/lib/supabase/server', () => {
  const client = {
    from: () => ({
      select: () => ({
        limit: async () => {
          state.databaseReads += 1
          if (state.throwOnDatabase) throw new Error('connection refused')
          return { error: state.databaseError }
        },
      }),
    }),
    storage: {
      from: () => ({
        list: async () => ({ error: state.storageError }),
      }),
    },
  }

  return {
    createAdminClient: () => client,
    createClient: async () => client,
  }
})

const { GET } = await import('@/app/api/health/route')

function health(headers: Record<string, string> = {}): Promise<Response> {
  return GET(new Request('https://portal.test/api/health', { headers }))
}

beforeEach(() => {
  state.env.supabaseUrl = 'https://db.test'
  state.env.supabaseAnonKey = 'anon-key'
  state.env.supabaseSecretKey = 'secret-key'
  state.env.gmailUser = 'mailer@test'
  state.env.gmailAppPassword = 'app-password'
  state.env.signingSecret = 'signing-secret'
  state.env.cronSecret = 'cron-secret'
  state.databaseError = null
  state.storageError = null
  state.throwOnDatabase = false
  state.databaseReads = 0
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/health', () => {
  it('reports ok:true anonymously when the required checks pass', async () => {
    const response = await health()
    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(200)
    // Only the verdict is public: no checks map, no timestamps, no topology.
    expect(Object.keys(body)).toEqual(['ok'])
    expect(body.ok).toBe(true)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 503 when the database check fails', async () => {
    state.databaseError = { message: 'relation does not exist' }

    const response = await health()
    const body = (await response.json()) as { ok: boolean }

    expect(response.status).toBe(503)
    expect(body).toEqual({ ok: false })
  })

  it('answers 503 when a read throws instead of returning an error', async () => {
    state.throwOnDatabase = true

    const response = await health()

    expect(response.status).toBe(503)
  })

  it('answers 503 when storage is unreachable', async () => {
    state.storageError = { message: 'bucket missing' }

    const response = await health()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false })
  })

  it('stays ok when only optional integrations are missing', async () => {
    state.env.gmailUser = undefined
    state.env.gmailAppPassword = undefined
    state.env.gmailOauthClientId = undefined
    state.env.gmailOauthRefreshToken = undefined
    state.env.smtpHost = undefined
    state.env.signingSecret = undefined

    const response = await health()
    const body = (await response.json()) as { ok: boolean }

    // A deploy must not be rolled back because the mail password is absent.
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
  })

  it('is 503 and does not touch the database when unconfigured', async () => {
    state.env.supabaseUrl = undefined
    state.env.supabaseAnonKey = undefined

    const response = await health()

    expect(response.status).toBe(503)
    expect(state.databaseReads).toBe(0)
  })

  it('shows the detailed map only to the cron secret holder', async () => {
    const response = await health({ 'x-health-secret': 'cron-secret' })
    const body = (await response.json()) as {
      ok: boolean
      checks: Record<string, boolean>
      required: { ok: boolean; failed: string[] }
      optional: { ok: boolean; missing: string[] }
      at: string
    }

    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.checks).toMatchObject({ configured: true, database: true, storage: true })
    expect(body.required.failed).toEqual([])
    expect(body.optional.missing).toEqual([])
    expect(Number.isNaN(Date.parse(body.at))).toBe(false)
  })

  it('accepts the bearer form of the health secret', async () => {
    const response = await health({ authorization: 'Bearer cron-secret' })
    const body = (await response.json()) as { checks?: unknown }

    expect(response.status).toBe(200)
    expect(body.checks).toBeTypeOf('object')
  })

  it('never upgrades a wrong secret to the detailed form', async () => {
    const response = await health({ 'x-health-secret': 'wrong-secret' })
    const body = (await response.json()) as Record<string, unknown>

    expect(Object.keys(body)).toEqual(['ok'])
  })

  it('keeps the public shape when CRON_SECRET is not configured at all', async () => {
    state.env.cronSecret = undefined

    const response = await health({ 'x-health-secret': 'anything' })
    const body = (await response.json()) as Record<string, unknown>

    expect(Object.keys(body)).toEqual(['ok'])
  })

  it('never echoes the secret or an underlying error message', async () => {
    state.databaseError = { message: 'password authentication failed for user postgres' }

    const response = await health({ 'x-health-secret': 'cron-secret' })
    const text = await response.text()

    expect(text).not.toContain('cron-secret')
    expect(text).not.toContain('password authentication failed')
    expect(text).not.toContain('secret-key')
  })
})
