import { describe, expect, it } from 'vitest'

import {
  ROLE_KEYS,
  ROLE_PERMISSIONS,
  ROLES,
  canGrantRole,
  hasAnyRole,
  hasPermission,
  hasRole,
  highestRank,
  isPrivileged,
  isRoleKey,
  permissionsOf,
  roleLabel,
} from '@/lib/rbac'

describe('ROLES & mtech parity', () => {
  it('includes mtech at rank 20 with scholar permissions matching phd', () => {
    expect(ROLE_KEYS).toContain('mtech')
    expect(ROLE_KEYS).toContain('postdoc')
    expect(ROLE_KEYS).toContain('resources_manager')
    expect(isRoleKey('mtech')).toBe(true)
    expect(isRoleKey('postdoc')).toBe(true)
    expect(isRoleKey('resources_manager')).toBe(true)
    expect(ROLES.mtech.rank).toBe(20)
    expect(ROLES.phd.rank).toBe(20)
    expect(ROLES.postdoc.rank).toBe(20)
    expect(ROLES.resources_manager.rank).toBe(45)
    expect(ROLES.project_staff.rank).toBe(20)
    expect(ROLE_PERMISSIONS.mtech).toEqual(ROLE_PERMISSIONS.phd)
    expect(hasPermission(['resources_manager'], 'resources.manage')).toBe(true)
    expect(hasPermission(['resources_manager'], 'compute.schedule')).toBe(true)
    expect(hasPermission(['office'], 'leave.return.office')).toBe(true)
    expect(hasPermission(['office'], 'leave.support.time_based')).toBe(true)
  })

  it('computes highestRank and ignores unknown role strings', () => {
    expect(highestRank(['unknown_role'])).toBe(0)
    expect(highestRank([])).toBe(0)
    expect(highestRank(['mtech'])).toBe(20)
    expect(highestRank(['mtech', 'office'])).toBe(40)
    expect(highestRank(['prof', 'chair'])).toBe(80)
    expect(highestRank(['chair', 'super_admin'])).toBe(100)
  })
})

describe('canGrantRole', () => {
  it('lets super_admin grant any role including chair and super_admin', () => {
    for (const target of ROLE_KEYS) {
      expect(canGrantRole(['super_admin'], target)).toBe(true)
    }
  })

  it('lets chair grant only roles strictly below chair', () => {
    expect(canGrantRole(['chair'], 'prof')).toBe(true)
    expect(canGrantRole(['chair'], 'office')).toBe(true)
    expect(canGrantRole(['chair'], 'phd')).toBe(true)
    expect(canGrantRole(['chair'], 'mtech')).toBe(true)
    expect(canGrantRole(['chair'], 'project_staff')).toBe(true)
    expect(canGrantRole(['chair'], 'chair')).toBe(false)
    expect(canGrantRole(['chair'], 'super_admin')).toBe(false)
  })

  it('lets office grant below-chair roles but forbids chair and super_admin', () => {
    for (const target of ROLE_KEYS) {
      const allowed = target !== 'chair' && target !== 'super_admin'
      expect(canGrantRole(['office'], target), `office -> ${target}`).toBe(allowed)
    }
  })

  it('forbids prof, phd, mtech, project_staff, and empty roles from granting any role', () => {
    for (const actor of ['prof', 'phd', 'mtech', 'project_staff'] as const) {
      for (const target of ROLE_KEYS) {
        expect(canGrantRole([actor], target)).toBe(false)
      }
    }
    expect(canGrantRole([], 'phd')).toBe(false)
    expect(canGrantRole(null, 'phd')).toBe(false)
  })
})

describe('isPrivileged & multi-role permissionsOf', () => {
  it('marks super_admin, chair, prof, and office as privileged and keeps scholars non-privileged', () => {
    expect(isPrivileged(['super_admin'])).toBe(true)
    expect(isPrivileged(['chair'])).toBe(true)
    expect(isPrivileged(['prof'])).toBe(true)
    expect(isPrivileged(['office'])).toBe(true)
    expect(isPrivileged(['resources_manager'])).toBe(false)
    expect(isPrivileged(['phd'])).toBe(false)
    expect(isPrivileged(['mtech'])).toBe(false)
    expect(isPrivileged(['project_staff'])).toBe(false)
    expect(isPrivileged([])).toBe(false)
  })

  it('unions permissions across multiple held roles without duplicates', () => {
    const union = permissionsOf(['mtech', 'office'])
    expect(union).toContain('leave.request')
    expect(union).toContain('leave.view.all')
    expect(union).toContain('reimbursements.verify')
    expect(new Set(union).size).toBe(union.length)

    expect(hasPermission(['mtech', 'office'], 'leave.request')).toBe(true)
    expect(hasPermission(['mtech', 'office'], 'roles.assign')).toBe(false)
    expect(hasRole(['mtech', 'office'], 'mtech')).toBe(true)
    expect(hasAnyRole(['mtech'], ['phd', 'mtech'])).toBe(true)
    expect(roleLabel('mtech')).toContain('M.Tech')
    expect(roleLabel('nonexistent')).toBe('nonexistent')
  })
})
