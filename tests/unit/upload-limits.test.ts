import { describe, expect, it } from 'vitest'

import nextConfig from '../../next.config'

const MIB = 1024 * 1024

/**
 * Audit 08 §1: Next rejects a Server Action body over 1 MB before the action
 * runs, so the configured limit must cover the real uploads or onboarding and
 * documented leave fail with a 413 that no application code can explain.
 */
describe('Server Action upload budget', () => {
  it('covers a 2 MB photo plus a 10 MB ID document and a 10 MB leave document', () => {
    const raw = nextConfig.experimental?.serverActions?.bodySizeLimit
    expect(typeof raw).toBe('string')

    const match = /^(\d+)mb$/i.exec(String(raw))
    expect(match).not.toBeNull()

    const bytes = Number(match?.[1] ?? 0) * MIB
    // Onboarding sends both files in one multipart form, plus ~10–20 KB framing.
    expect(bytes).toBeGreaterThanOrEqual(12 * MIB + 20 * 1024)
    // Leave sends one document in the same Server Action mechanism.
    expect(bytes).toBeGreaterThan(10 * MIB)
  })
})
