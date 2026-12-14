import 'server-only'

import Redis from 'ioredis'

import { env } from './env'

/**
 * Optional Redis.
 *
 * Redis is a scalability layer, not a dependency: every caller must behave
 * correctly when it is absent (a fresh clone, CI, a local dev box without the
 * container). The client is created lazily from `REDIS_URL`; a missing URL
 * disables it, and a connection failure makes commands reject quickly so the
 * caller falls back to Postgres or a direct read.
 *
 * `enableOfflineQueue` is off on purpose: queueing a command while the socket
 * is down turns a fast fallback into a timeout, which is the opposite of what a
 * cache should do.
 */

let client: Redis | null | undefined
let lastErrorAt = 0
let disabledUntil = 0

function report(error: Error): void {
  // A dead cache must not flood the logs or make every request wait on a
  // socket. Disable the layer for 30 s and let the fallbacks run.
  disabledUntil = Date.now() + 30_000
  const now = Date.now()
  if (now - lastErrorAt < 60_000) return
  lastErrorAt = now
  console.error('redis unavailable:', error.message)
}

export function redisUrl(): string | undefined {
  return env.redisUrl
}

export function getRedis(): Redis | null {
  if (client !== undefined && Date.now() >= disabledUntil) return client
  if (Date.now() < disabledUntil) return null

  const url = redisUrl()
  if (!url) {
    client = null
    return null
  }

  try {
    const instance = new Redis(url, {
      lazyConnect: true,
      // Queue the first command until the lazy socket connects; `commandTimeout`
      // bounds the wait, so a dead Redis still falls back quickly instead of
      // failing every first request after boot.
      enableOfflineQueue: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 800,
      commandTimeout: 600,
      retryStrategy: (attempt) => Math.min(attempt * 250, 2_000),
    })
    instance.on('error', report)
    client = instance
  } catch (error) {
    report(error instanceof Error ? error : new Error('redis client could not be created'))
    client = null
  }

  return client
}

/** True only when a URL is configured; does not open a socket. */
export function isRedisConfigured(): boolean {
  return Boolean(redisUrl())
}

/** Test hook: forget the memoised client (never used in app code). */
export function resetRedisForTests(): void {
  client = undefined
}
