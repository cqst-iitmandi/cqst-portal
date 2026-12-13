import type { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { unreadCountEtag } from '@/lib/notification-bell'

/**
 * `GET /api/notifications/count` at the edge.
 *
 * The Supabase module is mocked so the handler runs with no network and no dev
 * server: what is asserted is the wire contract (status, headers, ETag, 304)
 * and the shape of the query the handler issues.
 */

vi.mock('server-only', () => ({}))

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  count: 0,
  error: null as { message: string } | null,
  throwOnGetUser: false,
  throwOnCreateClient: false,
  filters: [] as Array<[string, unknown]>,
  columns: '',
}))

vi.mock('@/lib/supabase/server', () => {
  const query = {
    select: (columns: string) => {
      state.columns = columns
      return query
    },
    eq: (column: string, value: unknown) => {
      state.filters.push([column, value])
      return query
    },
    is: (column: string, value: unknown) => {
      state.filters.push([column, value])
      return Promise.resolve({ count: state.count, error: state.error })
    },
  }

  return {
    createClient: async () => {
      if (state.throwOnCreateClient) throw new Error('supabase is not configured')
      return {
        auth: {
          getUser: async () => {
            if (state.throwOnGetUser) throw new Error('auth endpoint is down')
            return { data: { user: state.user }, error: null }
          },
        },
        from: () => query,
      }
    },
  }
})

const { GET } = await import('@/app/api/notifications/count/route')

const URL = 'https://portal.test/api/notifications/count'

function request(headers: Record<string, string> = {}): NextRequest {
  return new Request(URL, { headers }) as unknown as NextRequest
}

beforeEach(() => {
  state.user = { id: '11111111-1111-4111-8111-111111111111' }
  state.count = 3
  state.error = null
  state.throwOnGetUser = false
  state.throwOnCreateClient = false
  state.filters = []
  state.columns = ''
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/notifications/count', () => {
  it('answers 401 with no body for an anonymous caller', async () => {
    state.user = null

    const response = await GET(request())

    expect(response.status).toBe(401)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('counts only this user’s unread rows', async () => {
    const response = await GET(request())
    const body = (await response.json()) as { ok: boolean; count: number }

    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, count: 3 })

    // Visibility is the database's job (RLS), but the handler must still pin
    // the predicate to the session user: the count may never come from another
    // person's rows even if a policy is later loosened.
    expect(state.filters).toContainEqual(['user_id', state.user?.id])
    expect(state.filters).toContainEqual(['read_at', null])
    expect(state.columns).toBe('id')
  })

  it('sends a weak, per-person ETag that follows the count', async () => {
    const response = await GET(request())
    const etag = response.headers.get('etag')

    expect(etag).toBe(unreadCountEtag(state.user?.id ?? '', 3))
    expect(etag).toMatch(/^W\/"n[0-9a-f]{8}-3"$/)

    state.count = 4
    const next = await GET(request())
    expect(next.headers.get('etag')).not.toBe(etag)
  })

  it('marks the body private, revalidatable and cookie-varied', async () => {
    const response = await GET(request())
    const cacheControl = response.headers.get('cache-control') ?? ''

    expect(cacheControl).toContain('private')
    expect(cacheControl).toContain('no-cache')
    expect(cacheControl).not.toContain('no-store')
    expect(response.headers.get('vary')).toBe('Cookie')
  })

  it('answers 304 with no body when If-None-Match names the current tag', async () => {
    const etag = unreadCountEtag(state.user?.id ?? '', state.count)

    const response = await GET(request({ 'if-none-match': etag }))

    expect(response.status).toBe(304)
    expect(await response.text()).toBe('')
    expect(response.headers.get('etag')).toBe(etag)
    expect(response.headers.get('vary')).toBe('Cookie')
  })

  it('accepts a strong form of the same tag and a tag list', async () => {
    const etag = unreadCountEtag(state.user?.id ?? '', state.count)
    const unquoted = etag.replace(/^W\//, '')

    const strong = await GET(request({ 'if-none-match': unquoted }))
    expect(strong.status).toBe(304)

    const listed = await GET(request({ 'if-none-match': `W/"n00000000-9", ${etag}` }))
    expect(listed.status).toBe(304)
  })

  it('still answers 200 when the tag names an older count', async () => {
    const stale = unreadCountEtag(state.user?.id ?? '', 2)

    const response = await GET(request({ 'if-none-match': stale }))
    const body = (await response.json()) as { count: number }

    expect(response.status).toBe(200)
    expect(body.count).toBe(3)
  })

  it('answers 503, never 0, when the read fails', async () => {
    state.error = { message: 'permission denied' }

    const response = await GET(request())

    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 503 when the session read throws', async () => {
    state.throwOnGetUser = true

    const response = await GET(request())

    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
  })

  it('answers 503 when the Supabase client cannot be built', async () => {
    state.throwOnCreateClient = true

    const response = await GET(request())

    expect(response.status).toBe(503)
  })

  it('treats a null count as zero without inventing an ETag mismatch', async () => {
    state.count = 0
    state.error = null

    const response = await GET(request())
    const body = (await response.json()) as { count: number }

    expect(body.count).toBe(0)
    expect(response.headers.get('etag')).toBe(unreadCountEtag(state.user?.id ?? '', 0))
  })
})
