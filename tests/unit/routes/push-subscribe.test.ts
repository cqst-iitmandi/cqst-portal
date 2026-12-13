import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `/api/push/subscribe` at the edge.
 *
 * This is the one public route that writes with the service role, so the test
 * pins the authority order: the session and an active profile are checked
 * before any privileged write, and the owner is always the session user — never
 * a value from the request body.
 */

vi.mock('server-only', () => ({}))

type Write = {
  op: 'insert' | 'update'
  payload: Record<string, unknown>
  filters: Array<[string, unknown]>
}

type DeleteChain = {
  eq(column: string, value: unknown): DeleteChain
  then(resolve: (value: { error: null }) => unknown): Promise<unknown>
}

const mocks = vi.hoisted(() => ({
  user: { id: 'session-user' } as { id: string } | null,
  profileStatus: 'active' as string | null,
  existing: null as { id: number; user_id: string; last_seen_at: string } | null,
  writes: [] as Write[],
  lookups: [] as Array<[string, unknown]>,
  deleteFilters: [] as Array<[string, unknown]>,
}))

vi.mock('@/lib/supabase/server', () => {
  const userClient = {
    auth: {
      getUser: async () => ({ data: { user: mocks.user }, error: null }),
    },
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: mocks.profileStatus === null ? null : { status: mocks.profileStatus },
                error: null,
              }),
            }),
          }),
        }
      }

      const buildDeleteChain = (): DeleteChain => {
        const chain: DeleteChain = {
          eq(column, value) {
            mocks.deleteFilters.push([column, value])
            return chain
          },
          then(resolve) {
            return Promise.resolve({ error: null }).then(resolve)
          },
        }
        return chain
      }

      return { delete: () => buildDeleteChain() }
    },
  }

  const adminClient = {
    from: (_table: string) => ({
      select: () => ({
        eq: (column: string, value: unknown) => {
          mocks.lookups.push([column, value])
          return { maybeSingle: async () => ({ data: mocks.existing, error: null }) }
        },
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: (column: string, value: unknown) => {
          mocks.writes.push({ op: 'update', payload, filters: [[column, value]] })
          return Promise.resolve({ error: null })
        },
      }),
      insert: async (payload: Record<string, unknown>) => {
        mocks.writes.push({ op: 'insert', payload, filters: [] })
        return { error: null }
      },
    }),
  }

  return {
    createClient: async () => userClient,
    createAdminClient: () => adminClient,
  }
})

const { POST, DELETE } = await import('@/app/api/push/subscribe/route')

const URL = 'https://portal.test/api/push/subscribe'
const SUBSCRIPTION = {
  endpoint: 'https://push.example.test/subscription/abc',
  keys: { p256dh: 'a'.repeat(40), auth: 'b'.repeat(16) },
}

function post(body: unknown): Promise<Response> {
  return POST(
    new Request(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
}

function remove(body: unknown): Promise<Response> {
  return DELETE(
    new Request(URL, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  mocks.user = { id: 'session-user' }
  mocks.profileStatus = 'active'
  mocks.existing = null
  mocks.writes = []
  mocks.lookups = []
  mocks.deleteFilters = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('POST /api/push/subscribe', () => {
  it('answers 401 anonymously and performs no privileged write', async () => {
    mocks.user = null

    const response = await post(SUBSCRIPTION)

    expect(response.status).toBe(401)
    expect(mocks.writes).toHaveLength(0)
  })

  it('answers 403 for a non-active account', async () => {
    mocks.profileStatus = 'blocked'

    const response = await post(SUBSCRIPTION)

    expect(response.status).toBe(403)
    expect(mocks.writes).toHaveLength(0)
  })

  it('answers 400 for invalid JSON', async () => {
    const response = await post('not-json')

    expect(response.status).toBe(400)
    expect(mocks.writes).toHaveLength(0)
  })

  it('answers 422 for a malformed subscription', async () => {
    const response = await post({ endpoint: 'not-a-url', keys: { p256dh: 'x', auth: 'y' } })

    expect(response.status).toBe(422)
    expect(mocks.writes).toHaveLength(0)
  })

  it('refuses to move a live device owned by another account', async () => {
    mocks.existing = {
      id: 10,
      user_id: 'another-user',
      last_seen_at: new Date().toISOString(),
    }

    const response = await post(SUBSCRIPTION)

    expect(response.status).toBe(409)
    expect(mocks.writes).toHaveLength(0)
  })

  it('takes over an abandoned device row', async () => {
    mocks.existing = {
      id: 11,
      user_id: 'another-user',
      last_seen_at: '2020-01-01T00:00:00.000Z',
    }

    const response = await post(SUBSCRIPTION)

    expect(response.status).toBe(200)
    expect(mocks.writes).toHaveLength(1)
    expect(mocks.writes[0]?.op).toBe('update')
  })

  it('inserts with the session user even if the body names someone else', async () => {
    const response = await post({ ...SUBSCRIPTION, user_id: 'attacker-chosen' })

    expect(response.status).toBe(200)
    expect(mocks.writes).toHaveLength(1)
    const write = mocks.writes[0]
    expect(write?.op).toBe('insert')
    expect(write?.payload.user_id).toBe('session-user')
    expect(write?.payload.user_id).not.toBe('attacker-chosen')
    expect(write?.payload.endpoint).toBe(SUBSCRIPTION.endpoint)
  })
})

describe('DELETE /api/push/subscribe', () => {
  it('answers 401 anonymously', async () => {
    mocks.user = null

    const response = await remove({ endpoint: SUBSCRIPTION.endpoint })

    expect(response.status).toBe(401)
    expect(mocks.deleteFilters).toHaveLength(0)
  })

  it('answers 403 for a non-active account', async () => {
    mocks.profileStatus = 'suspended'

    const response = await remove({ endpoint: SUBSCRIPTION.endpoint })

    expect(response.status).toBe(403)
    expect(mocks.deleteFilters).toHaveLength(0)
  })

  it('deletes only this user’s row for that endpoint', async () => {
    const response = await remove({ endpoint: SUBSCRIPTION.endpoint })

    expect(response.status).toBe(200)
    expect(mocks.deleteFilters).toEqual([
      ['user_id', 'session-user'],
      ['endpoint', SUBSCRIPTION.endpoint],
    ])
  })
})
