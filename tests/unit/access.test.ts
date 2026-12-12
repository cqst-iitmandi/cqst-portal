import { describe, expect, it } from 'vitest'

import {
  canAccessPath,
  canDecideClaims,
  canRaiseFor,
  canSubmitClaims,
  routeRuleFor,
} from '@/lib/access'

describe('route access', () => {
  it('lets PhD, M.Tech, and postdoc scholars raise leave but not decide it', () => {
    for (const role of ['phd', 'mtech', 'postdoc'] as const) {
      expect(canAccessPath([role], '/leave')).toBe(true)
      expect(canAccessPath([role], '/leave/new')).toBe(true)
      expect(canAccessPath([role], '/approvals')).toBe(false)
    }
  })

  it('allows prof into /admin/groups while blocking /admin', () => {
    expect(canAccessPath(['prof'], '/admin/groups')).toBe(true)
    expect(canAccessPath(['prof'], '/admin')).toBe(false)
    expect(canAccessPath(['resources_manager'], '/resources')).toBe(true)
    expect(canAccessPath(['resources_manager'], '/compute')).toBe(true)
    expect(canAccessPath(['resources_manager'], '/tickets')).toBe(true)
  })

  it('keeps the chair out of the leave request form', () => {
    expect(canAccessPath(['chair'], '/leave/new')).toBe(false)
    expect(canAccessPath(['chair'], '/approvals')).toBe(true)
  })

  it('keeps super_admin out of /leave/new while allowing /approvals', () => {
    expect(canAccessPath(['super_admin'], '/leave/new')).toBe(false)
    expect(canAccessPath(['super_admin'], '/approvals')).toBe(true)
  })

  it('lets a professor raise their own leave, routed to the office and chair', () => {
    expect(canAccessPath(['prof'], '/leave/new')).toBe(true)
    expect(canAccessPath(['prof'], '/approvals')).toBe(true)
  })

  it('lets the office raise a leave request for someone else', () => {
    expect(canAccessPath(['office'], '/leave/new')).toBe(true)
    expect(canAccessPath(['office'], '/approvals')).toBe(true)
  })

  it('allows the office and chair into /admin and /admin/users/new, but not prof or scholars', () => {
    expect(canAccessPath(['office'], '/admin')).toBe(true)
    expect(canAccessPath(['office'], '/admin/users/new')).toBe(true)
    expect(canAccessPath(['chair'], '/admin/users/new')).toBe(true)
    expect(canAccessPath(['super_admin'], '/admin/users/new')).toBe(true)
    expect(canAccessPath(['prof'], '/admin')).toBe(false)
    expect(canAccessPath(['prof'], '/admin/users/new')).toBe(false)
    expect(canAccessPath(['phd'], '/admin')).toBe(false)
    expect(canAccessPath(['mtech'], '/admin')).toBe(false)
    expect(canAccessPath(['project_staff'], '/admin')).toBe(false)
  })

  it('allows proxy entry on /claims/new for office and super_admin while barring self-claims', () => {
    expect(canAccessPath(['office'], '/claims')).toBe(true)
    expect(canAccessPath(['office'], '/claims/new')).toBe(true)
    expect(canAccessPath(['super_admin'], '/claims/new')).toBe(true)
    expect(canAccessPath(['chair'], '/claims/new')).toBe(false)
    expect(canAccessPath(['phd'], '/claims/new')).toBe(true)
    expect(canAccessPath(['mtech'], '/claims/new')).toBe(true)
    expect(canAccessPath(['project_staff'], '/claims/new')).toBe(true)
    expect(canAccessPath(['prof'], '/claims/new')).toBe(true)
  })

  it('allows every signed-in role to access /mfa, /settings, and /guide', () => {
    for (const role of [
      'super_admin',
      'chair',
      'prof',
      'office',
      'phd',
      'mtech',
      'project_staff',
    ] as const) {
      expect(canAccessPath([role], '/mfa')).toBe(true)
      expect(canAccessPath([role], '/settings')).toBe(true)
      expect(canAccessPath([role], '/guide')).toBe(true)
    }
  })

  it('restricts /meetings/new, /announcements/new, /calendar/new, and /projects to academic/admin staff', () => {
    for (const staff of ['super_admin', 'chair', 'prof', 'office'] as const) {
      expect(canAccessPath([staff], '/meetings/new')).toBe(true)
      expect(canAccessPath([staff], '/announcements/new')).toBe(true)
      expect(canAccessPath([staff], '/calendar/new')).toBe(true)
      expect(canAccessPath([staff], '/projects')).toBe(true)
    }

    for (const scholar of ['phd', 'mtech', 'project_staff'] as const) {
      expect(canAccessPath([scholar], '/meetings/new')).toBe(false)
      expect(canAccessPath([scholar], '/announcements/new')).toBe(false)
      expect(canAccessPath([scholar], '/calendar/new')).toBe(false)
      expect(canAccessPath([scholar], '/projects')).toBe(false)
      expect(canAccessPath([scholar], '/meetings')).toBe(true)
      expect(canAccessPath([scholar], '/announcements')).toBe(true)
      expect(canAccessPath([scholar], '/calendar')).toBe(true)
    }
  })

  it('does not restrict an unknown route', () => {
    expect(routeRuleFor('/somewhere-else')).toBeUndefined()
    expect(canAccessPath([], '/somewhere-else')).toBe(true)
  })

  it('ignores a query string and a trailing slash', () => {
    expect(canAccessPath(['chair'], '/claims/new?draft=1')).toBe(false)
    expect(canAccessPath(['mtech'], '/claims/new/')).toBe(true)
    expect(canAccessPath(['office'], '/claims/new?on_behalf_of=123')).toBe(true)
  })

  it('takes the union when several roles are held', () => {
    expect(canAccessPath(['phd', 'office'], '/admin')).toBe(true)
    expect(canAccessPath(['mtech', 'office'], '/admin/users/new')).toBe(true)
    expect(canAccessPath(['chair', 'prof'], '/leave/new')).toBe(true)
  })
})

describe('org seat route access', () => {
  // A future office/chair holds only a live `org_role_seats` row: no legacy
  // global `office`/`chair` grant. The guard resolves the seat into these flags.
  const SEAT_OFFICE = { isOrgOffice: true } as const
  const SEAT_CHAIR = { isOrgChair: true } as const

  const STAFF_SURFACES = [
    '/admin',
    '/admin/users',
    '/admin/operations',
    '/admin/audit',
    '/admin/org',
    '/admin/students',
    '/admin/groups',
    '/admin/committees',
    '/approvals',
  ] as const

  it('lets a seat-only office reach every staff surface', () => {
    for (const path of STAFF_SURFACES) {
      expect(canAccessPath([], path, SEAT_OFFICE), path).toBe(true)
    }
  })

  it('lets a seat-only chair reach every staff surface', () => {
    for (const path of STAFF_SURFACES) {
      expect(canAccessPath([], path, SEAT_CHAIR), path).toBe(true)
    }
  })

  it('keeps the platform console closed to org seats (0053)', () => {
    expect(canAccessPath([], '/admin/platform', SEAT_OFFICE)).toBe(false)
    expect(canAccessPath([], '/admin/platform', SEAT_CHAIR)).toBe(false)
    expect(canAccessPath(['super_admin'], '/admin/platform')).toBe(true)
  })

  it('carries only the access the legacy role carried', () => {
    // The office may raise leave and enter a claim on another person's behalf.
    expect(canAccessPath([], '/leave/new', SEAT_OFFICE)).toBe(true)
    expect(canAccessPath([], '/claims/new', SEAT_OFFICE)).toBe(true)
    // The chair deliberately may not: a chair seat does not widen those forms.
    expect(canAccessPath([], '/leave/new', SEAT_CHAIR)).toBe(false)
    expect(canAccessPath([], '/claims/new', SEAT_CHAIR)).toBe(false)
    expect(canAccessPath([], '/projects', SEAT_CHAIR)).toBe(true)
  })

  it('does not widen a professor or a scholar without a seat', () => {
    for (const path of ['/admin', '/admin/operations', '/admin/audit'] as const) {
      expect(canAccessPath(['prof'], path), `prof ${path}`).toBe(false)
      expect(canAccessPath(['phd'], path), `phd ${path}`).toBe(false)
      expect(canAccessPath(['phd'], '/approvals'), 'phd /approvals').toBe(false)
    }
    expect(canAccessPath(['prof'], '/admin', {})).toBe(false)
    expect(canAccessPath([], '/admin', { isOrgOffice: false, isOrgChair: false })).toBe(
      false,
    )
  })
})

describe('claims roles', () => {
  it('reserves self-submission for scholars, project staff and faculty only', () => {
    expect(canSubmitClaims(['phd'])).toBe(true)
    expect(canSubmitClaims(['mtech'])).toBe(true)
    expect(canSubmitClaims(['project_staff'])).toBe(true)
    expect(canSubmitClaims(['prof'])).toBe(true)
    expect(canSubmitClaims(['office'])).toBe(false)
    expect(canSubmitClaims(['super_admin'])).toBe(false)
    expect(canSubmitClaims(['chair'])).toBe(false)
  })

  it('reserves decisions for office, chair and super admin', () => {
    expect(canDecideClaims(['office'])).toBe(true)
    expect(canDecideClaims(['chair'])).toBe(true)
    expect(canDecideClaims(['super_admin'])).toBe(true)
    expect(canDecideClaims(['phd'])).toBe(false)
    expect(canDecideClaims(['mtech'])).toBe(false)
    expect(canDecideClaims(['project_staff'])).toBe(false)
    expect(canDecideClaims(['prof'])).toBe(false)
  })
})

describe('raising on behalf', () => {
  it('allows the office and the controller only', () => {
    expect(canRaiseFor(['office'])).toBe(true)
    expect(canRaiseFor(['super_admin'])).toBe(true)
  })

  it('does not allow a professor, a scholar or the chair to act for someone else', () => {
    expect(canRaiseFor(['prof'])).toBe(false)
    expect(canRaiseFor(['phd'])).toBe(false)
    expect(canRaiseFor(['mtech'])).toBe(false)
    expect(canRaiseFor(['project_staff'])).toBe(false)
    expect(canRaiseFor(['chair'])).toBe(false)
  })
})
