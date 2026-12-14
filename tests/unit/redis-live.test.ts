import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const redisUrl = process.env.REDIS_URL

describe.skipIf(!redisUrl)('redis live integration', () => {
  it('consumes a shared fixed window through the real socket', async () => {
    const { checkRateLimit } = await import('@/server/security/rate-limit')
    const key = `probe-${Date.now()}`

    const first = await checkRateLimit('probe-live', key, 2, 30)
    const second = await checkRateLimit('probe-live', key, 2, 30)
    const third = await checkRateLimit('probe-live', key, 2, 30)

    expect(first).toMatchObject({ allowed: true, remaining: 1 })
    expect(second).toMatchObject({ allowed: true, remaining: 0 })
    expect(third.allowed).toBe(false)
    expect(third.retryAfterSeconds).toBeGreaterThan(0)
  })

  it('round-trips a JSON cache entry through the real socket', async () => {
    const { cacheKey, cacheSetJson, cacheGetJson } = await import('@/server/cache')

    await cacheSetJson(cacheKey('probe-live'), { ok: true, n: 2 }, 30)
    await expect(cacheGetJson(cacheKey('probe-live'))).resolves.toEqual({ ok: true, n: 2 })
  })

  afterAll(async () => {
    const { getRedis } = await import('@/lib/redis')
    const redis = getRedis()
    if (redis) await redis.quit()
  })
})
