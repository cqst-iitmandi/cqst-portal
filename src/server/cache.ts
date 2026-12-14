import 'server-only'

import { getRedis } from '@/lib/redis'

/**
 * Shared cache primitives.
 *
 * The application already has Next's `unstable_cache`, but that is per
 * instance: two server instances warm two copies and a cache-busting deploy
 * starts cold. Redis gives the shared layer the scale-up story needs.
 *
 * Rules:
 *   - a miss, an error or malformed JSON is a miss, never a failed request;
 *   - only JSON-serialisable values are cached;
 *   - keys are namespaced and versioned so a shape change cannot read a stale
 *     payload left by the previous deploy.
 */

const NAMESPACE = 'cqst:v1'

export function cacheKey(...parts: readonly (string | number | null | undefined)[]): string {
  return [NAMESPACE, ...parts.filter((part) => part !== null && part !== undefined).map(String)].join(
    ':',
  )
}

export async function cacheGetJson<T>(key: string): Promise<T | undefined> {
  const redis = getRedis()
  if (!redis) return undefined

  try {
    const raw = await redis.get(key)
    if (raw === null) return undefined
    return JSON.parse(raw) as T
  } catch {
    // A corrupt entry is deleted so the next call can refill it.
    try {
      await redis.del(key)
    } catch {
      // Ignore: the caller will just load from the source.
    }
    return undefined
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const redis = getRedis()
  if (!redis) return

  const ttl = Math.max(1, Math.floor(ttlSeconds))
  try {
    await redis.set(key, JSON.stringify(value), 'EX', ttl)
  } catch {
    // Cache writes are best-effort.
  }
}

export async function cacheDelete(key: string): Promise<void> {
  const redis = getRedis()
  if (!redis) return
  try {
    await redis.del(key)
  } catch {
    // Ignore.
  }
}

/**
 * Read-through cache with a per-key TTL and a small jitter, so a fleet of
 * instances warming the same key after expiry does not stampede the database.
 */
export async function cachedJson<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const hit = await cacheGetJson<T>(key)
  if (hit !== undefined) return hit

  const value = await load()
  const jitter = Math.floor(ttlSeconds * 0.1 * Math.random())
  await cacheSetJson(key, value, ttlSeconds + jitter)
  return value
}
