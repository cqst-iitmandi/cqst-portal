# Redis

Redis is an **optional scalability layer**, never a hard dependency. The app is
correct without it:

| Feature | With `REDIS_URL` | Without |
| --- | --- | --- |
| Calendar reference names | Shared cache, 5 min TTL | `unstable_cache` / direct read |
| MFA policy flag | Cached 30 s and invalidated on change | Read per request |
| Chat unread badge | Cached 10 s per user | One RPC per visible channel |
| Rate limits | `INCR` + `EXPIRE`, shared by every instance | Postgres `consume_rate_limit` |

Presence and typing are **not** stored in Redis: Supabase Realtime already does
the fan-out, and duplicating it would add a second source of truth.

## Configure

```
REDIS_URL=redis://127.0.0.1:6379
```

Deployed Redis should use TLS (`rediss://…`) and a password. The client is
created lazily; a missing URL disables the layer, and a connection failure makes
commands reject quickly (`enableOfflineQueue` is off) so the fallback is taken
instead of a request hanging.

Local:

```
docker run -d --name cqst-redis -p 6379:6379 redis:7-alpine
docker exec cqst-redis redis-cli ping
```

## Keys

All keys are namespaced and versioned:

```
cqst:v1:calendar-reference:<orgId|all>
cqst:v1:feature-flag:policy.mfa_required
cqst:v1:chat-unread:<userId>
cqst:v1:rl:<bucket>:<key>
```

TTLs carry up to 10% jitter so a fleet warming an expired key does not
stampede the database. A corrupt JSON entry is deleted and reloaded.

## Invalidation

- Feature flags: the platform flag action deletes the key after a successful
  write, so a toggle is effective immediately; other instances see it at once.
- Calendar reference: TTL only (rooms/groups change rarely). A rename appears
  within five minutes.
- Chat unread: TTL only (10 s), so a badge may lag a message by seconds; the
  endpoint still returns an ETag/304 on the next poll.
- Rate limits: the window is the TTL; there is nothing to invalidate.

## Operations

- Redis down: logged at most once a minute, requests continue on the fallback.
- No keys are authoritative; losing the Redis data is harmless.
- Monitor memory: all values are small JSON documents; the rate-limit keys are
  the only high-cardinality set and expire with their window.
