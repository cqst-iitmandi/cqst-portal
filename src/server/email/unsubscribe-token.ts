/**
 * Signed one-click unsubscribe tokens (RFC 8058).
 *
 * The token is `base64url(canonicalJson(payload))` + `.` +
 * `base64url(HMAC-SHA256(signing key, payload part))`. It carries only the
 * person's id and an expiry, so a mail client can act without a session and the
 * portal learns nothing from a GET prefetch.
 *
 * This module is deliberately free of `server-only`, `env` and the database so
 * the unit suite can exercise signing and verification directly. It must never
 * reach a client bundle: the signing secret is a server secret.
 */
import { createHmac } from 'node:crypto'

import { canonicalJson, constantTimeEqual } from '@/lib/crypto'

export interface UnsubscribeTokenPayload {
  /** User id whose routine mail the token may switch off. */
  u: string
  /** Expiry, unix seconds. */
  e: number
  /** Signing-key version, for rotation without invalidating live links. */
  v?: number
}

export type UnsubscribeTokenFailure = 'malformed' | 'bad_signature' | 'expired'

export type UnsubscribeTokenVerification =
  | { ok: true; payload: UnsubscribeTokenPayload }
  | { ok: false; reason: UnsubscribeTokenFailure }

/** A year: unsubscribe links live in old mailboxes and must keep working. */
export const UNSUBSCRIBE_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60

const TOKEN_ALPHABET = /^[A-Za-z0-9_-]+$/

function hmacBase64Url(secret: string, payloadPart: string): string {
  return createHmac('sha256', secret).update(payloadPart, 'utf8').digest('base64url')
}

function decodeBase64Url(value: string): Buffer | null {
  if (!TOKEN_ALPHABET.test(value)) return null
  try {
    return Buffer.from(value, 'base64url')
  } catch {
    return null
  }
}

function isPayload(value: unknown): value is UnsubscribeTokenPayload {
  if (typeof value !== 'object' || value === null) return false
  const payload = value as Record<string, unknown>
  return (
    typeof payload.u === 'string' &&
    payload.u.length > 0 &&
    typeof payload.e === 'number' &&
    Number.isFinite(payload.e) &&
    (payload.v === undefined ||
      (typeof payload.v === 'number' && Number.isInteger(payload.v)))
  )
}

/**
 * Mint a token. Returns `null` when no signing key is configured: without a
 * key there is no header, and the footer falls back to the authenticated
 * settings page (fail closed rather than emit a token nobody can trust).
 */
export function signUnsubscribeToken(input: {
  userId: string
  secret: string | undefined | null
  now?: Date
  ttlSeconds?: number
  version?: number
}): string | null {
  const userId = input.userId.trim()
  if (!userId || !input.secret) return null

  const now = input.now ?? new Date()
  const ttl = Math.max(60, input.ttlSeconds ?? UNSUBSCRIBE_TOKEN_TTL_SECONDS)
  const payload: UnsubscribeTokenPayload = {
    u: userId,
    e: Math.floor(now.getTime() / 1000) + Math.floor(ttl),
    ...(input.version === undefined ? {} : { v: input.version }),
  }

  const payloadPart = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url')
  return `${payloadPart}.${hmacBase64Url(input.secret, payloadPart)}`
}

/**
 * Verify a token against one key or an ordered list (current first, previous
 * second). The signature is checked before the payload is decoded, so a forged
 * token reveals nothing — not even whether the person exists.
 */
export function verifyUnsubscribeToken(
  token: string,
  secrets: string | readonly string[],
  now: Date = new Date(),
): UnsubscribeTokenVerification {
  const parts = token.trim().split('.')
  if (parts.length !== 2) return { ok: false, reason: 'malformed' }
  const payloadPart = parts[0]
  const signaturePart = parts[1]
  if (!payloadPart || !signaturePart) return { ok: false, reason: 'malformed' }

  const candidates = typeof secrets === 'string' ? [secrets] : secrets
  let matchedIndex = -1
  for (const [index, secret] of candidates.entries()) {
    if (!secret) continue
    if (constantTimeEqual(hmacBase64Url(secret, payloadPart), signaturePart)) {
      matchedIndex = index
      break
    }
  }

  if (matchedIndex === -1) return { ok: false, reason: 'bad_signature' }

  const rawPayload = decodeBase64Url(payloadPart)
  if (!rawPayload) return { ok: false, reason: 'malformed' }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawPayload.toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  if (!isPayload(parsed)) return { ok: false, reason: 'malformed' }

  // A token that names a key version must have been signed by the current key;
  // a retired key can only verify tokens that predate versioning.
  if (parsed.v !== undefined && matchedIndex > 0) {
    return { ok: false, reason: 'bad_signature' }
  }

  if (parsed.e * 1000 <= now.getTime()) return { ok: false, reason: 'expired' }

  return { ok: true, payload: parsed }
}

/**
 * `List-Unsubscribe` and `List-Unsubscribe-Post` for a routine message
 * (RFC 2369 + RFC 8058). An invalid or relative URL yields no headers, so a
 * misconfigured deployment cannot advertise a link that does nothing.
 */
export function listUnsubscribeHeaders(
  url: string | null | undefined,
): Record<string, string> {
  // A header value is bracketed; `<`/`>` are not legal in a URL, so the value
  // is rejected rather than escaped (escaping would produce a broken target).
  if (!url || !/^https?:\/\/[^\s<>]+$/i.test(url)) return {}
  return {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}
