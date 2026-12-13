import { describe, expect, it } from 'vitest'

import {
  audienceColumn,
  audienceRoleFor,
  audienceSummary,
  presetForAudienceRole,
} from '@/components/events/copy'

/**
 * A role-targeted event used to lose its role: `events.audience` only stores
 * `role`, so publishing a draft from the detail page mailed nobody. 0059 adds
 * `events.audience_role`; these helpers keep the form preset, the stored column
 * and the notification audience in one place.
 */
describe('event audience mapping', () => {
  it('maps a single-role preset to the exact role', () => {
    expect(audienceRoleFor('phd')).toBe('phd')
    expect(audienceRoleFor('prof')).toBe('prof')
    expect(audienceRoleFor('office')).toBe('office')
    expect(audienceRoleFor('project_staff')).toBe('project_staff')
  })

  it('has no exact role for a wide or public audience', () => {
    expect(audienceRoleFor('all')).toBeNull()
    expect(audienceRoleFor('public')).toBeNull()
  })

  it('stores the coarse column alongside the exact role', () => {
    expect(audienceColumn('phd')).toBe('role')
    expect(audienceColumn('all')).toBe('all')
    expect(audienceColumn('public')).toBe('public')
    expect(audienceColumn('project_staff')).toBe('project')
  })

  it('round-trips a stored role back to the form preset', () => {
    expect(presetForAudienceRole('phd')).toBe('phd')
    expect(presetForAudienceRole('project_staff')).toBe('project_staff')
    expect(presetForAudienceRole(null)).toBeNull()
  })

  it('describes the audience without claiming "everyone" for a role event', () => {
    expect(audienceSummary('all', null)).toBe('Everyone at the centre')
    expect(audienceSummary('public', null)).toContain('Public')
    expect(audienceSummary('role', 'phd')).toBe('PhD scholars')
    expect(audienceSummary('role', null)).not.toBe('Everyone at the centre')
  })
})
