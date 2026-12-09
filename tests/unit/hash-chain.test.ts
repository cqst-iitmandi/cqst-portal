import { describe, expect, it } from 'vitest'

import { nextChainHash, verifyChain, type ChainRecord } from '../../src/lib/hash-chain'

const ENTITIES: Array<Record<string, unknown>> = [
  {
    kind: 'leave.decision',
    actor: 'advisor-1',
    decision: 'approve',
    at: '2026-12-09T05:00:00Z',
  },
  {
    kind: 'leave.decision',
    actor: 'chair-1',
    decision: 'approve',
    at: '2026-12-09T06:10:00Z',
  },
  {
    kind: 'email.receipt',
    actor: 'system',
    receipt: 'EML-2026-000123',
    at: '2026-12-09T06:11:00Z',
  },
]

function buildChain(entities: Array<Record<string, unknown>>): ChainRecord[] {
  const records: ChainRecord[] = []
  let previous: string | null = null
  for (const entity of entities) {
    const hash = nextChainHash(previous, entity)
    records.push({ prevHash: previous, hash })
    previous = hash
  }
  return records
}

describe('nextChainHash', () => {
  it('is deterministic for the same predecessor and entity', () => {
    expect(nextChainHash(null, ENTITIES[0] ?? {})).toBe(
      nextChainHash(null, ENTITIES[0] ?? {}),
    )
  })

  it('changes when the entity changes', () => {
    const original = nextChainHash(null, { amount: 3 })
    expect(nextChainHash(null, { amount: 4 })).not.toBe(original)
  })

  it('changes when the predecessor changes', () => {
    const entity = { amount: 3 }
    expect(nextChainHash(null, entity)).not.toBe(nextChainHash('abc', entity))
  })
})

describe('verifyChain', () => {
  it('accepts an empty chain and a well-formed chain', () => {
    expect(verifyChain([])).toEqual({ ok: true })

    const chain = buildChain(ENTITIES)
    expect(chain).toHaveLength(3)
    expect(verifyChain(chain)).toEqual({ ok: true })
  })

  it('detects a tampered middle record', () => {
    const chain = buildChain(ENTITIES)
    const middle = chain[1]
    if (!middle) throw new Error('chain fixture is missing its middle record')

    // Rewriting the middle hash leaves the following prevHash pointing at the
    // old value: linkage breaks at the record after the edit.
    const flipped = middle.hash.startsWith('0')
      ? `1${middle.hash.slice(1)}`
      : `0${middle.hash.slice(1)}`
    const tampered = [...chain]
    tampered[1] = { ...middle, hash: flipped }
    expect(verifyChain(tampered)).toEqual({ ok: false, brokenAt: 2 })
  })

  it('detects a rewritten predecessor link', () => {
    const chain = buildChain(ENTITIES)
    const middle = chain[1]
    if (!middle) throw new Error('chain fixture is missing its middle record')

    const tampered = [...chain]
    tampered[1] = { ...middle, prevHash: 'deadbeef' }
    expect(verifyChain(tampered)).toEqual({ ok: false, brokenAt: 1 })
  })

  it('requires the first record to start at the genesis point', () => {
    const chain = buildChain(ENTITIES)
    const first = chain[0]
    if (!first) throw new Error('chain fixture is empty')

    expect(verifyChain([{ ...first, prevHash: 'not-null' }])).toEqual({
      ok: false,
      brokenAt: 0,
    })
  })

  it('detects an edited entity even when the chain structure is intact', () => {
    const chain = buildChain(ENTITIES)
    const original = ENTITIES[1] ?? {}
    const second = chain[1]
    if (!second) throw new Error('chain fixture is missing its middle record')

    // Structure still links, but recomputing from the edited entity produces
    // a different hash — the property the evidence verifier relies on.
    const recomputed = nextChainHash(chain[0]?.hash ?? null, {
      ...original,
      decision: 'reject',
    })
    expect(verifyChain(chain)).toEqual({ ok: true })
    expect(recomputed).not.toBe(second.hash)
  })
})
