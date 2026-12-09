import { describe, expect, it } from 'vitest'

import {
  canAccessPath,
  canDecideClaims,
  canRaiseFor,
  canSubmitClaims,
  routeRuleFor,
} from '@/lib/access'

describe('route access', () => {
  it('lets a scholar raise leave but not decide it', () => {
    expect(canAccessPath(['phd'], '/leave')).toBe(true)
    expect(canAccessPath(['phd'], '/leave/new')).toBe(true)
    expect(canAccessPath(['phd'], '/approvals')).toBe(false)
  })

  it('keeps the chair out of the leave request form', () => {
    expect(canAccessPath(['chair'], '/leave/new')).toBe(false)
    expect(canAccessPath(['chair'], '/approvals')).toBe(true)
  })

  it('lets a professor raise their own leave, routed to the office and chair', () => {
    expect(canAccessPath(['prof'], '/leave/new')).toBe(true)
  })

  it('lets the office raise a leave request for someone else', () => {
    expect(canAccessPath(['office'], '/leave/new')).toBe(true)
  })

  it('allows the office into the administration console but not the professor', () => {
    expect(canAccessPath(['office'], '/admin')).toBe(true)
    expect(canAccessPath(['prof'], '/admin')).toBe(false)
  })

  it('applies the narrower rule to a nested path', () => {
    // Everyone may read the bills list; only claimants may open the form.
    expect(canAccessPath(['office'], '/claims')).toBe(true)
    expect(canAccessPath(['office'], '/claims/new')).toBe(false)
    expect(canAccessPath(['phd'], '/claims/new')).toBe(true)
  })

  it('gives the super admin oversight of approvals', () => {
    expect(canAccessPath(['super_admin'], '/approvals')).toBe(true)
    expect(canAccessPath(['super_admin'], '/admin')).toBe(true)
  })

  it('does not restrict an unknown route', () => {
    expect(routeRuleFor('/somewhere-else')).toBeUndefined()
    expect(canAccessPath([], '/somewhere-else')).toBe(true)
  })

  it('ignores a query string and a trailing slash', () => {
    expect(canAccessPath(['office'], '/claims/new?draft=1')).toBe(false)
    expect(canAccessPath(['phd'], '/claims/new/')).toBe(true)
  })

  it('takes the union when several roles are held', () => {
    expect(canAccessPath(['phd', 'office'], '/admin')).toBe(true)
  })
})

describe('claims roles', () => {
  it('reserves submission for scholars, project staff and faculty', () => {
    expect(canSubmitClaims(['phd'])).toBe(true)
    expect(canSubmitClaims(['project_staff'])).toBe(true)
    expect(canSubmitClaims(['prof'])).toBe(true)
    expect(canSubmitClaims(['chair'])).toBe(false)
  })

  it('reserves decisions for office, chair and super admin', () => {
    expect(canDecideClaims(['office'])).toBe(true)
    expect(canDecideClaims(['chair'])).toBe(true)
    expect(canDecideClaims(['phd'])).toBe(false)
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
    expect(canRaiseFor(['chair'])).toBe(false)
  })
})
