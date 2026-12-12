/**
 * Cryptographic primitives for signed action links and evidence hashing.
 *
 * Deliberately free of `server-only`: the unit suite imports this module
 * directly, and nothing here touches the network or the filesystem. It must
 * still never reach a client bundle — the signing secret is a server secret.
 * Errors are returned, never thrown, so a caller can render a precise page.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export type TokenFailure = 'malformed' | 'bad_signature' | 'expired'

export interface ActionTokenPayload {
  /** Request reference, e.g. `CQST/LV/2026/0042`. */
  r: string
  /** Approval stage (1 = advisor, 2 = chair). */
  s: number
  /** Approver user id the link was minted for. */
  a: string
  /** The single action this link may perform. */
  d: 'approve' | 'reject' | 'return'
  /** Expiry, unix seconds. */
  e: number
  /** Single-use nonce. */
  n: string
  /** Signing-key version, for rotation without invalidating live links. */
  v?: number
}

export type TokenVerification =
  { ok: true; payload: ActionTokenPayload } | { ok: false; reason: TokenFailure }

const DECISIONS: ReadonlySet<string> = new Set(['approve', 'reject', 'return'])

/** Distinguishes "no previous hash" from "previous hash was the empty string". */
const GENESIS = 'GENESIS'

const PAYLOAD_ALPHABET = /^[A-Za-z0-9_-]+$/

function hmacBase64Url(secret: string, payloadPart: string): string {
  return createHmac('sha256', secret).update(payloadPart, 'utf8').digest('base64url')
}

function decodeBase64Url(value: string): Buffer | null {
  // Node's decoder is lenient (it ignores stray characters), so enforce the
  // alphabet explicitly: a "token" containing anything else is malformed.
  if (!PAYLOAD_ALPHABET.test(value)) return null
  try {
    return Buffer.from(value, 'base64url')
  } catch {
    return null
  }
}

function isActionTokenPayload(value: unknown): value is ActionTokenPayload {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return (
    typeof p.r === 'string' &&
    p.r.length > 0 &&
    typeof p.s === 'number' &&
    Number.isInteger(p.s) &&
    p.s >= 0 &&
    typeof p.a === 'string' &&
    p.a.length > 0 &&
    typeof p.d === 'string' &&
    DECISIONS.has(p.d) &&
    typeof p.e === 'number' &&
    Number.isFinite(p.e) &&
    typeof p.n === 'string' &&
    p.n.length > 0 &&
    (p.v === undefined || (typeof p.v === 'number' && Number.isInteger(p.v)))
  )
}

/**
 * Mint a link token: `base64url(payloadJson).base64url(HMAC-SHA256(payloadPart))`.
 *
 * The signature covers the *encoded* payload part, so a byte change anywhere
 * in the payload invalidates it without any parsing ambiguity.
 */
export function signToken(payload: ActionTokenPayload, secret: string): string {
  const payloadPart = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url')
  const signaturePart = hmacBase64Url(secret, payloadPart)
  return `${payloadPart}.${signaturePart}`
}

/**
 * Verify a link token.
 *
 * Order matters: the signature is checked before the payload is decoded or the
 * expiry is read, so an attacker learns nothing from a forged token (not even
 * whether the embedded request exists or has expired).
 */
export function verifyToken(token: string, secret: string): TokenVerification {
  if (!secret) return { ok: false, reason: 'bad_signature' }

  const parts = token.split('.')
  if (parts.length !== 2) return { ok: false, reason: 'malformed' }
  const payloadPart = parts[0]
  const signaturePart = parts[1]
  if (!payloadPart || !signaturePart) return { ok: false, reason: 'malformed' }

  const expected = hmacBase64Url(secret, payloadPart)
  if (!constantTimeEqual(expected, signaturePart)) {
    return { ok: false, reason: 'bad_signature' }
  }

  const rawPayload = decodeBase64Url(payloadPart)
  if (!rawPayload) return { ok: false, reason: 'malformed' }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawPayload.toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  if (!isActionTokenPayload(parsed)) return { ok: false, reason: 'malformed' }

  // Expiry is unix seconds; compare against the clock the server actually has.
  if (parsed.e * 1000 <= Date.now()) return { ok: false, reason: 'expired' }

  return { ok: true, payload: parsed }
}

export type SecretSource =
  | string
  | readonly string[]
  | Readonly<Record<number, string>>

/**
 * Verify a signed action token against a single secret, an ordered list of
 * candidate secrets (for zero-downtime rotation), or a versioned key map.
 *
 * Signature verification always runs before payload decoding or expiry checks.
 */
export function verifyTokenWithSecrets(
  token: string,
  secrets: SecretSource,
): TokenVerification {
  if (typeof secrets === 'string') {
    return verifyToken(token, secrets)
  }

  const parts = token.split('.')
  if (parts.length !== 2) return { ok: false, reason: 'malformed' }
  const payloadPart = parts[0]
  const signaturePart = parts[1]
  if (!payloadPart || !signaturePart) return { ok: false, reason: 'malformed' }

  const entries: Array<[number | undefined, string]> = Array.isArray(secrets)
    ? (secrets as readonly string[]).map((secret) => [undefined, secret])
    : Object.entries(secrets as Readonly<Record<number, string>>).map(([ver, secret]) => [
        Number(ver),
        secret,
      ])

  let matchedVersion: number | undefined
  let matchedIndex = -1
  let matched = false

  for (const [index, [ver, secret]] of entries.entries()) {
    if (!secret) continue
    const expected = hmacBase64Url(secret, payloadPart)
    if (constantTimeEqual(expected, signaturePart)) {
      matched = true
      matchedVersion = ver
      matchedIndex = index
      break
    }
  }

  if (!matched) {
    return { ok: false, reason: 'bad_signature' }
  }

  const rawPayload = decodeBase64Url(payloadPart)
  if (!rawPayload) return { ok: false, reason: 'malformed' }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawPayload.toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  if (!isActionTokenPayload(parsed)) return { ok: false, reason: 'malformed' }

  if (matchedVersion !== undefined && parsed.v !== undefined && parsed.v !== matchedVersion) {
    return { ok: false, reason: 'bad_signature' }
  }

  // Array sources are ordered current-first. A token that names a version must
  // have been signed by the current key, not by a retired one.
  if (matchedVersion === undefined && parsed.v !== undefined && matchedIndex > 0) {
    return { ok: false, reason: 'bad_signature' }
  }

  if (parsed.e * 1000 <= Date.now()) return { ok: false, reason: 'expired' }

  return { ok: true, payload: parsed }
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

/**
 * One link in an append-only evidence chain.
 *
 * `sha256(prevHash || canonicalJson(record))` makes every record depend on the
 * entire history before it: editing or removing an old row changes its hash,
 * which no longer matches the `prevHash` of the next row. Verification is
 * therefore local and needs no secret.
 */
export function hashChain(prevHash: string | null, canonical: unknown): string {
  return sha256Hex(`${prevHash ?? GENESIS}\u0000${canonicalJson(canonical)}`)
}

/**
 * Constant-time string comparison.
 *
 * Both inputs are hashed first: this hides length differences (a plain
 * `timingSafeEqual` would throw on mismatched lengths and leak them) and means
 * the comparison time does not depend on where the first differing byte is.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a, 'utf8').digest()
  const right = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(left, right)
}

/** URL-safe random token (nonce, correlation id, reply tag). */
export function randomToken(bytes = 32): string {
  const size = Number.isInteger(bytes) && bytes > 0 ? bytes : 32
  return randomBytes(size).toString('base64url')
}

/**
 * Stable, key-sorted JSON. The same logical object always produces the same
 * bytes, which is what makes hashes and signatures reproducible across
 * machines, key insertion orders and JSON round trips.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value)) ?? 'null'
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    if (value instanceof Date) return value.toISOString()
    const source = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      // `undefined` is not representable in JSON; dropping it matches the
      // behaviour of JSON.stringify and keeps optional fields inert.
      if (source[key] !== undefined) sorted[key] = canonicalize(source[key])
    }
    return sorted
  }
  return value
}
