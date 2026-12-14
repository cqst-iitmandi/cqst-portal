import 'server-only'

import { headers } from 'next/headers'

import { cacheKey } from '@/server/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { getRedis } from '@/lib/redis'

/**
 * Distributed rate limiting.
 *
 * Redis is the primary counter when `REDIS_URL` is set: `INCR` + `EXPIRE` is
 * atomic, shared by every instance, and costs one round trip. Without Redis the
 * existing `consume_rate_limit` RPC remains the fallback, so a local clone, CI
 * and a Redis outage all keep the same protection at the database's speed.
 *
 * A limiter must not take the site down: an unavailable backend fails open and
 * logs, exactly as the database path always has.
 */

export interface RateLimitDecision {
  allowed: boolean
  remaining: number
  /** Seconds until the current window resets; 0 when allowed. */
  retryAfterSeconds: number
}

const FAIL_OPEN: RateLimitDecision = { allowed: true, remaining: 0, retryAfterSeconds: 0 }

async function checkRedis(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitDecision | null> {
  const redis = getRedis()
  if (!redis) return null

  try {
    const redisKey = cacheKey('rl', bucket, key)
    const count = await redis.incr(redisKey)
    if (count === 1) await redis.expire(redisKey, windowSeconds)

    const ttl = count === 1 ? windowSeconds : await redis.ttl(redisKey)
    const resetIn = ttl > 0 ? ttl : windowSeconds
    const allowed = count <= limit

    return {
      allowed,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: allowed ? 0 : Math.max(1, resetIn),
    }
  } catch (error) {
    console.error(
      'redis rate limit failed:',
      error instanceof Error ? error.message : error,
    )
    return null
  }
}

async function checkDatabase(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitDecision> {
  try {
    const admin = createAdminClient()
    const { data, error } = await admin.rpc('consume_rate_limit', {
      p_bucket: bucket,
      p_key: key,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    })

    if (error) {
      console.error('rate limit unavailable:', error.message)
      return FAIL_OPEN
    }

    const allowed = Boolean(data)
    return {
      allowed,
      remaining: allowed ? 1 : 0,
      retryAfterSeconds: allowed ? 0 : windowSeconds,
    }
  } catch (error) {
    console.error('rate limit failed:', error instanceof Error ? error.message : error)
    return FAIL_OPEN
  }
}

/** Consume one slot and report the window state. */
export async function checkRateLimit(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitDecision> {
  return (
    (await checkRedis(bucket, key, limit, windowSeconds)) ??
    (await checkDatabase(bucket, key, limit, windowSeconds))
  )
}

/** Boolean form kept for the existing form and probe call sites. */
export async function enforceRateLimit(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  return (await checkRateLimit(bucket, key, limit, windowSeconds)).allowed
}

/** Best-effort client address. `x-forwarded-for` is set by the deployed proxy. */
export async function clientAddress(): Promise<string> {
  try {
    const store = await headers()
    const forwarded = store.get('x-forwarded-for')
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim()
      if (first) return first
    }
    return store.get('x-real-ip') ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
