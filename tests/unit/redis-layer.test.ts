import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const state = vi.hoisted(() => ({
  redis: null as unknown,
  rpc: vi.fn(),
}))

vi.mock('@/lib/redis', () => ({ getRedis: () => state.redis }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ rpc: state.rpc }),
}))

import { cacheKey, cacheGetJson, cacheSetJson, cachedJson } from '@/server/cache'
import { checkRateLimit } from '@/server/security/rate-limit'

interface FakeRedis {
  store: Map<string, string>
  ttls: Map<string, number>
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string, mode: string, ttl: number) => Promise<'OK'>
  del: (key: string) => Promise<number>
  incr: (key: string) => Promise<number>
  expire: (key: string, ttl: number) => Promise<number>
  ttl: (key: string) => Promise<number>
}

function fakeRedis(): FakeRedis {
  const store = new Map<string, string>()
  const ttls = new Map<string, number>()
  return {
    store,
    ttls,
    async get(key) {
      return store.get(key) ?? null
    },
    async set(key, value, _mode, ttl) {
      store.set(key, value)
      ttls.set(key, ttl)
      return 'OK'
    },
    async del(key) {
      store.delete(key)
      return 1
    },
    async incr(key) {
      const next = Number(store.get(key) ?? '0') + 1
      store.set(key, String(next))
      return next
    },
    async expire(key, ttl) {
      ttls.set(key, ttl)
      return 1
    },
    async ttl(key) {
      return ttls.get(key) ?? -1
    },
  }
}

beforeEach(() => {
  state.redis = null
  state.rpc.mockReset()
})

describe('redis cache layer', () => {
  it('namespaces every key and version', () => {
    expect(cacheKey('a', 1, null, undefined)).toBe('cqst:v1:a:1')
  })

  it('loads on a miss, stores JSON and jitters the TTL', async () => {
    const redis = fakeRedis()
    state.redis = redis
    const load = vi.fn(async () => ({ value: 7 }))

    const value = await cachedJson(cacheKey('x'), 10, load)

    expect(value).toEqual({ value: 7 })
    expect(load).toHaveBeenCalledTimes(1)
    expect(JSON.parse(redis.store.get('cqst:v1:x') ?? '')).toEqual({ value: 7 })
    const ttl = redis.ttls.get('cqst:v1:x') ?? 0
    expect(ttl).toBeGreaterThanOrEqual(10)
    expect(ttl).toBeLessThanOrEqual(11)
  })

  it('serves a hit without calling the loader', async () => {
    const redis = fakeRedis()
    state.redis = redis
    await cacheSetJson(cacheKey('hit'), { ok: true }, 30)
    const load = vi.fn(async () => ({ ok: false }))

    await expect(cachedJson(cacheKey('hit'), 30, load)).resolves.toEqual({ ok: true })
    expect(load).not.toHaveBeenCalled()
  })

  it('treats corrupt JSON as a miss and deletes it', async () => {
    const redis = fakeRedis()
    state.redis = redis
    redis.store.set('cqst:v1:bad', '{not-json')
    const load = vi.fn(async () => ({ fresh: true }))

    await expect(cachedJson(cacheKey('bad'), 5, load)).resolves.toEqual({ fresh: true })
    expect(load).toHaveBeenCalledTimes(1)
    expect(JSON.parse(redis.store.get('cqst:v1:bad') ?? '')).toEqual({ fresh: true })
  })

  it('always loads when Redis is not configured', async () => {
    state.redis = null
    const load = vi.fn(async () => 1)

    await cachedJson(cacheKey('none'), 5, load)
    await cachedJson(cacheKey('none'), 5, load)

    expect(load).toHaveBeenCalledTimes(2)
    await expect(cacheGetJson(cacheKey('none'))).resolves.toBeUndefined()
  })
})

describe('distributed rate limit', () => {
  it('counts in Redis and denies over the limit', async () => {
    const redis = fakeRedis()
    state.redis = redis

    await expect(checkRateLimit('join', 'ip', 2, 60)).resolves.toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    })
    await expect(checkRateLimit('join', 'ip', 2, 60)).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    })
    const denied = await checkRateLimit('join', 'ip', 2, 60)
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterSeconds).toBeGreaterThan(0)
    expect(redis.ttls.get('cqst:v1:rl:join:ip')).toBe(60)
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it('falls back to the Postgres limiter without Redis', async () => {
    state.redis = null
    state.rpc.mockResolvedValue({ data: true, error: null })

    await expect(checkRateLimit('mail', 'ip', 5, 60)).resolves.toMatchObject({
      allowed: true,
    })
    expect(state.rpc).toHaveBeenCalledWith('consume_rate_limit', {
      p_bucket: 'mail',
      p_key: 'ip',
      p_limit: 5,
      p_window_seconds: 60,
    })
  })

  it('fails open when the fallback RPC errors', async () => {
    state.redis = null
    state.rpc.mockResolvedValue({ data: null, error: { message: 'missing' } })

    await expect(checkRateLimit('mail', 'ip', 5, 60)).resolves.toMatchObject({
      allowed: true,
    })
  })
})
