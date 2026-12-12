import { describe, expect, it } from 'vitest'

import {
  AFFILIATIONS,
  AFFILIATION_CODE_PATTERN,
  AFFILIATION_VALUES,
  affiliationLabel,
  isAffiliationCode,
  isDefaultOrgAffiliation,
  normaliseAffiliation,
  orgMemberTypeForRole,
} from '@/lib/onboarding'

describe('onboarding affiliation — org code, not an enum', () => {
  it('offers only the seeded CQST unit', () => {
    expect(AFFILIATIONS.map((option) => option.value)).toEqual(['cqst'])
    expect(AFFILIATION_VALUES).toEqual(['cqst'])
    expect(AFFILIATIONS[0]?.label).toBe(
      'CQST — Centre for Quantum Science and Technologies',
    )
    // No school or centre row is invented by the taxonomy.
    expect(AFFILIATIONS.some((option) => option.orgCode !== 'CQST')).toBe(false)
  })

  it('normalises case and whitespace before storing', () => {
    expect(normaliseAffiliation(' CQST ')).toBe('cqst')
    expect(isAffiliationCode('CQST')).toBe(true)
    expect(isAffiliationCode('cqst')).toBe(true)
    expect(isAffiliationCode('not a code')).toBe(false)
    expect(isAffiliationCode('')).toBe(false)
    expect(AFFILIATION_CODE_PATTERN.test('cqst')).toBe(true)
  })

  it('accepts a future unit code by shape but not by default', () => {
    // The DB check is a shape, so a new org_units row needs no migration; the
    // form list stays CQST-only until that row exists.
    expect(isAffiliationCode('unit2')).toBe(true)
    expect(affiliationLabel('unit2')).toBe('UNIT2')
    expect(affiliationLabel('cqst')).toContain('CQST')
  })

  it('renders an unknown stored code honestly instead of inventing a unit', () => {
    expect(affiliationLabel('oldcode')).toBe('OLDCODE')
    expect(affiliationLabel('other')).toBe('Other')
    expect(affiliationLabel(' CQST ')).toBe(
      'CQST — Centre for Quantum Science and Technologies',
    )
  })

  it('treats only the default unit as this portal’s unit', () => {
    expect(isDefaultOrgAffiliation('cqst')).toBe(true)
    expect(isDefaultOrgAffiliation('CQST')).toBe(true)
    expect(isDefaultOrgAffiliation('unit2')).toBe(false)
    expect(isDefaultOrgAffiliation(null)).toBe(false)
  })

  it('maps an approved role to the org membership vocabulary', () => {
    expect(orgMemberTypeForRole('prof')).toBe('faculty')
    expect(orgMemberTypeForRole('chair')).toBe('faculty')
    expect(orgMemberTypeForRole('office')).toBe('staff')
    expect(orgMemberTypeForRole('resources_manager')).toBe('staff')
    expect(orgMemberTypeForRole('project_staff')).toBe('project_staff')
    expect(orgMemberTypeForRole('intern')).toBe('intern')
    expect(orgMemberTypeForRole('phd')).toBe('scholar')
    expect(orgMemberTypeForRole('unknown')).toBe('scholar')
  })
})
