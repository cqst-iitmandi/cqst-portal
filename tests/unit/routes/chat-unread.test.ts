import type { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { unreadCountEtag } from '@/lib/notification-bell'

/**
 * `GET /api/chat/unread` at the edge.
 *
 * Supabase is mocked so the handler runs with no network and no dev server:
 * what is asserted is the wire contract (status, headers, ETag, 304), the shape
 * of the reads the handler issues, and that a failure is never reported as
 * "nothing unread".
 */

vi.mock('server-only', () => ({}))

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  channels: [] as Array<{ id: string }>,
  counts: {} as Record<string, number>,
  channelsError: null as { message: string } | null,
  rpcError: null as { message: string } | null,
  throwOnGetUser: false,
  throwOnCreateClient: false,
  columns: '',
  order: '',
  limit: 0,
  tables: [] as string[],
  rpcCalls: [] as Array<{ fn: string; channel: string }>,
}))

vi.mock('@/lib/supabase/server', () => {
  const channelsQuery = {
    select: (columns: string) => {
      state.columns = columns
      return channelsQuery
    },
    order: (column: string) => {
      state.order = column
      return channelsQuery
    },
    limit: (value: number) => {
      state.limit = value
      return Promise.resolve({ data: state.channels, error: state.channelsError })
    },
  }

  const client = {
    auth: {
      getUser: async () => {
        if (state.throwOnGetUser) throw new Error('auth endpoint is down')
        return { data: { user: state.user }, error: null }
      },
    },
    from: (table: string) => {
      state.tables.push(table)
      return channelsQuery
    },
    rpc: async (fn: string, args: { p_channel: string }) => {
      state.rpcCalls.push({ fn, channel: args.p_channel })
      if (state.rpcError) return { data: null, error: state.rpcError }
      return { data: state.counts[args.p_channel] ?? 0, error: null }
    },
  }

  return {
    createClient: async () => {
      if (state.throwOnCreateClient) throw new Error('supabase is not configured')
      return client
    },
  }
})

const { GET } = await import('@/app/api/chat/unread/route')

const URL = 'https://portal.test/api/chat/unread'
const USER = '11111111-1111-4111-8111-111111111111'
const GENERAL = '22222222-2222-4222-8222-222222222222'
const PRIVATE = '33333333-3333-4333-8333-333333333333'

function request(headers: Record<string, string> = {}): NextRequest {
  return new Request(URL, { headers }) as unknown as NextRequest
}

beforeEach(() => {
  state.user = { id: USER }
  state.channels = [{ id: GENERAL }, { id: PRIVATE }]
  state.counts = { [GENERAL]: 2, [PRIVATE]: 3 }
  state.channelsError = null
  state.rpcError = null
  state.throwOnGetUser = false
  state.throwOnCreateClient = false
  state.columns = ''
  state.order = ''
  state.limit = 0
  state.tables = []
  state.rpcCalls = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('GET /api/chat/unread', () => {
  it('answers 401 with no body and no reads for an anonymous caller', async () => {
    state.user = null

    const response = await GET(request())

    expect(response.status).toBe(401)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(state.tables).toEqual([])
    expect(state.rpcCalls).toEqual([])
  })

  it('sums the unread count over the caller’s visible channels', async () => {
    const response = await GET(request())
    const body = (await response.json()) as { ok: boolean; count: number }

    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, count: 5 })

    // Visibility is RLS's job, but the handler must read the channel list on the
    // session client and ask the per-channel helper — never invent a total.
    expect(state.tables).toEqual(['chat_channels'])
    expect(state.columns).toBe('id')
    expect(state.rpcCalls).toEqual([
      { fn: 'chat_unread_count', channel: GENERAL },
      { fn: 'chat_unread_count', channel: PRIVATE },
    ])
  })

  it('bounds the channel fan-out instead of scanning every channel', async () => {
    await GET(request())

    expect(state.limit).toBe(50)
    expect(state.order).toBe('created_at')
  })

  it('answers zero when the caller can see no channels', async () => {
    state.channels = []
    state.counts = {}

    const response = await GET(request())
    const body = (await response.json()) as { count: number }

    expect(response.status).toBe(200)
    expect(body.count).toBe(0)
    expect(state.rpcCalls).toEqual([])
  })

  it('sends a weak, per-person ETag that follows the count', async () => {
    const response = await GET(request())
    const etag = response.headers.get('etag')

    expect(etag).toBe(unreadCountEtag(USER, 5))
    expect(etag).toMatch(/^W\/"n[0-9a-f]{8}-5"$/)

    state.counts = { [GENERAL]: 2, [PRIVATE]: 4 }
    const next = await GET(request())
    expect(next.headers.get('etag')).not.toBe(etag)
  })

  it('marks the body private, revalidatable and cookie-varied', async () => {
    const response = await GET(request())
    const cacheControl = response.headers.get('cache-control') ?? ''

    expect(cacheControl).toContain('private')
    expect(cacheControl).toContain('no-cache')
    expect(cacheControl).toContain('max-age=0')
    expect(cacheControl).toContain('must-revalidate')
    expect(cacheControl).not.toContain('no-store')
    expect(response.headers.get('vary')).toBe('Cookie')
  })

  it('answers 304 with no body when If-None-Match names the current tag', async () => {
    const etag = unreadCountEtag(USER, 5)

    const response = await GET(request({ 'if-none-match': etag }))

    expect(response.status).toBe(304)
    expect(await response.text()).toBe('')
    expect(response.headers.get('etag')).toBe(etag)
    expect(response.headers.get('vary')).toBe('Cookie')
    expect(response.headers.get('cache-control')).toContain('private')
  })

  it('accepts a strong form of the same tag and a tag list', async () => {
    const etag = unreadCountEtag(USER, 5)

    const strong = await GET(request({ 'if-none-match': etag.replace(/^W\//, '') }))
    expect(strong.status).toBe(304)

    const listed = await GET(request({ 'if-none-match': `W/"n00000000-9", ${etag}` }))
    expect(listed.status).toBe(304)
  })

  it('still answers 200 when the tag names an older count', async () => {
    const stale = unreadCountEtag(USER, 4)

    const response = await GET(request({ 'if-none-match': stale }))
    const body = (await response.json()) as { count: number }

    expect(response.status).toBe(200)
    expect(body.count).toBe(5)
  })

  it('answers 503, never 0, when the channel read fails', async () => {
    state.channelsError = { message: 'permission denied' }

    const response = await GET(request())

    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(state.rpcCalls).toEqual([])
  })

  it('answers 503 when a per-channel count fails', async () => {
    state.rpcError = { message: 'function app.chat_unread_count does not exist' }

    const response = await GET(request())

    expect(response.status).toBe(503)
    expect(await response.text()).toBe('')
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

  it('treats a negative channel count as zero', async () => {
    state.channels = [{ id: GENERAL }]
    state.counts = { [GENERAL]: -4 }

    const response = await GET(request())
    const body = (await response.json()) as { count: number }

    expect(body.count).toBe(0)
    expect(response.headers.get('etag')).toBe(unreadCountEtag(USER, 0))
  })
})
