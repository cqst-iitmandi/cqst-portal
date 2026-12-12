import { describe, expect, it } from 'vitest'

import {
  canTogglePublicOnboarding,
  legacyRoleApprovalDenial,
  PUBLIC_ONBOARDING_TOGGLE_DENIAL,
} from '@/server/services/onboarding-admin-policy'

describe('public onboarding toggle (0051)', () => {
  it('allows only a platform super administrator', () => {
    expect(canTogglePublicOnboarding(['super_admin'])).toBe(true)
    expect(canTogglePublicOnboarding(['super_admin', 'office'])).toBe(true)
  })

  it('denies office and chair, including the legacy org-less bridge', () => {
    expect(canTogglePublicOnboarding(['office'])).toBe(false)
    expect(canTogglePublicOnboarding(['chair'])).toBe(false)
    expect(canTogglePublicOnboarding(['office', 'chair'])).toBe(false)
    expect(canTogglePublicOnboarding(['prof'])).toBe(false)
    expect(canTogglePublicOnboarding([])).toBe(false)
  })

  it('ignores unknown role keys', () => {
    expect(canTogglePublicOnboarding(['not_a_role'])).toBe(false)
    expect(canTogglePublicOnboarding(['not_a_role', 'super_admin'])).toBe(true)
  })

  it('returns a clear denial that names the platform administrator', () => {
    expect(PUBLIC_ONBOARDING_TOGGLE_DENIAL).toMatch(/platform administrator/i)
    expect(PUBLIC_ONBOARDING_TOGGLE_DENIAL).toMatch(/super administrator/i)
  })
})

describe('legacy-role approvals from the application queue (0049)', () => {
  it('refuses btech, msc and intern', () => {
    for (const role of ['btech', 'msc', 'intern']) {
      const message = legacyRoleApprovalDenial(role)
      expect(message).not.toBeNull()
      expect(message).toMatch(/Administration → Students/)
      expect(message).toMatch(/MTP|internship/)
    }
  })

  it('keeps the roles that do not need an MTP or internship', () => {
    for (const role of [
      'prof',
      'postdoc',
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'project_staff',
      'office',
      'chair',
      'super_admin',
      'not_a_role',
      '',
    ]) {
      expect(legacyRoleApprovalDenial(role)).toBeNull()
    }
  })
})
