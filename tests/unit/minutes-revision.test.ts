import { describe, expect, it } from 'vitest'

import { minutesRevisionMode } from '@/components/meetings/minutes-policy'

describe('minutesRevisionMode', () => {
  it('lets the submitter fix their own pending draft in place', () => {
    expect(
      minutesRevisionMode(
        { status: 'pending_approval', submittedBy: 'u1', canManage: false },
        'u1',
      ),
    ).toBe('in-place')
  })

  it('keeps an already-approved record and writes a new version', () => {
    expect(
      minutesRevisionMode({ status: 'approved', submittedBy: 'u1', canManage: false }, 'u1'),
    ).toBe('new-version')
  })

  it('brings a rejected draft back to its author as a new version', () => {
    expect(
      minutesRevisionMode({ status: 'rejected', submittedBy: 'u1', canManage: false }, 'u1'),
    ).toBe('new-version')
  })

  it('lets the convener or staff correct someone else’s minutes as a new version', () => {
    expect(
      minutesRevisionMode(
        { status: 'pending_approval', submittedBy: 'u2', canManage: true },
        'u1',
      ),
    ).toBe('new-version')
    expect(
      minutesRevisionMode({ status: 'approved', submittedBy: 'u2', canManage: true }, 'u1'),
    ).toBe('new-version')
  })

  it('refuses an unrelated participant', () => {
    expect(
      minutesRevisionMode(
        { status: 'pending_approval', submittedBy: 'u2', canManage: false },
        'u1',
      ),
    ).toBe('forbidden')
    expect(
      minutesRevisionMode({ status: 'approved', submittedBy: 'u2', canManage: false }, 'u1'),
    ).toBe('forbidden')
  })
})
