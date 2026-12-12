import { describe, expect, it } from 'vitest'

import {
  canonicalJson,
  constantTimeEqual,
  hashChain,
  randomToken,
  sha256Hex,
  signToken,
  verifyToken,
  verifyTokenWithSecrets,
  type ActionTokenPayload,
} from '../../src/lib/crypto'

const SECRET = 'unit-test-signing-secret-0123456789abcdef'
const NOW_SECONDS = Math.floor(Date.now() / 1000)

function samplePayload(overrides: Partial<ActionTokenPayload> = {}): ActionTokenPayload {
  return {
    r: 'CQST/LV/2026/0042',
    s: 1,
    a: 'user-advisor-1',
    d: 'approve',
    e: NOW_SECONDS + 3600,
    n: 'nonce-1',
    v: 1,
    ...overrides,
  }
}

describe('signToken / verifyToken', () => {
  it('round-trips a valid payload', () => {
    const payload = samplePayload()
    const token = signToken(payload, SECRET)

    expect(token.split('.')).toHaveLength(2)
    expect(verifyToken(token, SECRET)).toEqual({ ok: true, payload })
  })

  it('rejects a signature produced with a different secret', () => {
    const token = signToken(samplePayload(), SECRET)

    expect(verifyToken(token, 'another-secret')).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  it('rejects a payload swapped after signing', () => {
    const token = signToken(samplePayload(), SECRET)
    const signature = token.split('.')[1] ?? ''
    const forgedPayload = Buffer.from(
      JSON.stringify(samplePayload({ d: 'reject' })),
      'utf8',
    ).toString('base64url')

    expect(verifyToken(`${forgedPayload}.${signature}`, SECRET)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
  })

  it('rejects a tampered signature', () => {
    const token = signToken(samplePayload(), SECRET)
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`

    expect(verifyToken(tampered, SECRET)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects an expired token even when the signature is valid', () => {
    const token = signToken(samplePayload({ e: NOW_SECONDS - 60 }), SECRET)

    expect(verifyToken(token, SECRET)).toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects malformed input without throwing', () => {
    const malformed = [
      '',
      'not-a-token',
      'a.b.c',
      '.',
      'abc.',
      `.${signToken(samplePayload(), SECRET).split('.')[1] ?? ''}`,
    ]

    for (const token of malformed) {
      expect(verifyToken(token, SECRET)).toEqual({ ok: false, reason: 'malformed' })
    }

    // Non-alphabet characters still cannot produce a matching signature, so
    // they surface as a signature failure rather than a parse error.
    expect(verifyToken('!!!.???', SECRET)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects a correctly signed payload with an invalid shape', () => {
    const badDecision = {
      ...samplePayload(),
      d: 'delete',
    } as unknown as ActionTokenPayload

    expect(verifyToken(signToken(badDecision, SECRET), SECRET)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('rejects a correctly signed payload with a missing field', () => {
    const incomplete: Record<string, unknown> = { ...samplePayload() }
    delete incomplete.n

    expect(
      verifyToken(signToken(incomplete as unknown as ActionTokenPayload, SECRET), SECRET),
    ).toEqual({ ok: false, reason: 'malformed' })
  })
})

describe('canonicalJson', () => {
  it('sorts keys so insertion order cannot change the hash', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
    expect(canonicalJson({ a: 2, b: 1 })).toBe(canonicalJson({ b: 1, a: 2 }))
  })

  it('sorts nested objects and preserves array order', () => {
    expect(canonicalJson({ z: [{ b: 1, a: 2 }], a: null })).toBe(
      '{"a":null,"z":[{"a":2,"b":1}]}',
    )
  })

  it('drops undefined fields, matching JSON.stringify', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
  })
})

describe('sha256Hex', () => {
  it('matches the FIPS 180-4 vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('hashes buffers identically to their utf8 string', () => {
    expect(sha256Hex(Buffer.from('cqst', 'utf8'))).toBe(sha256Hex('cqst'))
  })
})

describe('constantTimeEqual', () => {
  it('is true only for identical strings', () => {
    expect(constantTimeEqual('Bearer abc', 'Bearer abc')).toBe(true)
    expect(constantTimeEqual('Bearer abc', 'Bearer abd')).toBe(false)
    expect(constantTimeEqual('short', 'a much longer value')).toBe(false)
    expect(constantTimeEqual('', '')).toBe(true)
  })
})

describe('hashChain', () => {
  it('depends on both the previous hash and the record', () => {
    const first = hashChain(null, { id: 1 })
    expect(first).toHaveLength(64)
    expect(hashChain(null, { id: 1 })).toBe(first)
    expect(hashChain(first, { id: 1 })).not.toBe(first)
    expect(hashChain(null, { id: 2 })).not.toBe(first)
  })

  it('treats null and the empty string as different predecessors', () => {
    expect(hashChain(null, { id: 1 })).not.toBe(hashChain('', { id: 1 }))
  })
})

describe('randomToken', () => {
  it('returns url-safe, non-repeating values', () => {
    const first = randomToken()
    const second = randomToken()

    expect(first).not.toBe(second)
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(first).toHaveLength(43)
    expect(randomToken(16)).toHaveLength(22)
  })
})

describe('verifyTokenWithSecrets version pinning', () => {
  const CURRENT = 'current-key-0123456789abcdef'
  const PREVIOUS = 'previous-key-0123456789abcdef'

  it('accepts a token signed by the previous key without a version claim', () => {
    const token = signToken(samplePayload({ v: undefined }), PREVIOUS)
    const result = verifyTokenWithSecrets(token, [CURRENT, PREVIOUS])
    expect(result.ok).toBe(true)
  })

  it('rejects a versioned token signed by the previous key', () => {
    // A token that names a version must have been signed by the current key;
    // otherwise a retired key could keep minting current-looking links.
    const token = signToken(samplePayload({ v: 1 }), PREVIOUS)
    const result = verifyTokenWithSecrets(token, [CURRENT, PREVIOUS])
    expect(result.ok).toBe(false)
  })

  it('accepts a versioned token signed by the current key', () => {
    const token = signToken(samplePayload({ v: 1 }), CURRENT)
    const result = verifyTokenWithSecrets(token, [CURRENT, PREVIOUS])
    expect(result.ok).toBe(true)
  })
})
