import { describe, expect, it } from 'vitest'

import {
  accountCapabilities,
  canGrant,
  canRevoke,
  canSetStatus,
  canTransferChair,
  hasAccountActions,
} from '@/components/admin/permissions'
import type { AdminActorShape, AdminTargetShape } from '@/components/admin/types'
import { ROLE_KEYS } from '@/lib/rbac'

const actor = (id: string, ...roles: AdminActorShape['roles'][number][]): AdminActorShape => ({
  id,
  roles,
})

const target = (
  id: string,
  status: AdminTargetShape['status'],
  ...roles: AdminTargetShape['roles'][number][]
): AdminTargetShape => ({
  id,
  status,
  roles,
})

describe('admin permissions — role grants & revokes', () => {
  it('blocks self-grant and self-revoke for every actor including super_admin', () => {
    const sa = actor('u-sa', 'super_admin')
    const selfTarget = target('u-sa', 'active', 'super_admin')
    for (const role of ROLE_KEYS) {
      expect(canGrant(sa, selfTarget, role)).toBe(false)
      expect(canRevoke(sa, selfTarget, role)).toBe(false)
    }
  })

  it('lets super_admin grant/revoke all roles except transfer-only chair', () => {
    const sa = actor('u-sa', 'super_admin')
    const user = target('u-mtech', 'active', 'mtech')

    expect(canGrant(sa, user, 'chair')).toBe(false)
    expect(canRevoke(sa, user, 'chair')).toBe(false)
    for (const role of ['super_admin', 'prof', 'office', 'phd', 'mtech', 'project_staff'] as const) {
      expect(canGrant(sa, user, role)).toBe(true)
      expect(canRevoke(sa, user, role)).toBe(true)
    }
  })

  it('lets chair grant/revoke strictly below chair on non-super_admin targets', () => {
    const ch = actor('u-chair', 'chair')
    const user = target('u-phd', 'active', 'phd', 'mtech')
    const saTarget = target('u-sa', 'active', 'super_admin')

    for (const role of ['prof', 'office', 'phd', 'mtech', 'project_staff'] as const) {
      expect(canGrant(ch, user, role)).toBe(true)
      expect(canRevoke(ch, user, role)).toBe(true)
      expect(canGrant(ch, saTarget, role)).toBe(false)
    }

    expect(canGrant(ch, user, 'chair')).toBe(false)
    expect(canGrant(ch, user, 'super_admin')).toBe(false)
  })

  it('denies office and prof from granting or revoking any role', () => {
    const off = actor('u-off', 'office')
    const pr = actor('u-prof', 'prof')
    const scholar = target('u-mtech', 'active', 'mtech')

    for (const role of ROLE_KEYS) {
      expect(canGrant(off, scholar, role)).toBe(false)
      expect(canRevoke(off, scholar, role)).toBe(false)
      expect(canGrant(pr, scholar, role)).toBe(false)
      expect(canRevoke(pr, scholar, role)).toBe(false)
    }
  })
})

describe('admin permissions — status moderation & chair transfer', () => {
  it('allows office to moderate statuses below super_admin, including chair', () => {
    const off = actor('u-off', 'office')
    const ch = target('u-chair', 'active', 'chair')
    const sa = target('u-sa', 'active', 'super_admin')

    expect(canSetStatus(off, ch, 'on_hold')).toBe(true)
    expect(canSetStatus(off, ch, 'blocked')).toBe(true)
    expect(canSetStatus(off, sa, 'blocked')).toBe(false)
    expect(canSetStatus(off, target('u-off', 'active', 'office'), 'blocked')).toBe(false)
  })

  it('restricts chair to holding active accounts and releasing on_hold accounts (never blocking)', () => {
    const ch = actor('u-chair', 'chair')
    const activeScholar = target('u-1', 'active', 'mtech')
    const heldScholar = target('u-2', 'on_hold', 'mtech')
    const blockedScholar = target('u-3', 'blocked', 'mtech')
    const saTarget = target('u-sa', 'active', 'super_admin')

    expect(canSetStatus(ch, activeScholar, 'on_hold')).toBe(true)
    expect(canSetStatus(ch, activeScholar, 'blocked')).toBe(false)
    expect(canSetStatus(ch, heldScholar, 'active')).toBe(true)
    expect(canSetStatus(ch, blockedScholar, 'active')).toBe(false)
    expect(canSetStatus(ch, saTarget, 'on_hold')).toBe(false)
  })

  it('allows only office and super_admin to transfer chair to an active non-chair/non-admin user', () => {
    const off = actor('u-off', 'office')
    const sa = actor('u-sa', 'super_admin')
    const ch = actor('u-chair', 'chair')
    const pr = actor('u-prof', 'prof')

    const activeProf = target('u-p1', 'active', 'prof')
    const heldProf = target('u-p2', 'on_hold', 'prof')
    const currentChair = target('u-c1', 'active', 'chair')
    const saTarget = target('u-sa2', 'active', 'super_admin')

    expect(canTransferChair(off, activeProf)).toBe(true)
    expect(canTransferChair(sa, activeProf)).toBe(true)
    expect(canTransferChair(off, target('u-off', 'active', 'office'))).toBe(false)
    expect(canTransferChair(off, heldProf)).toBe(false)
    expect(canTransferChair(off, currentChair)).toBe(false)
    expect(canTransferChair(off, saTarget)).toBe(false)
    expect(canTransferChair(ch, activeProf)).toBe(false)
    expect(canTransferChair(pr, activeProf)).toBe(false)
  })

  it('computes accountCapabilities accurately for office and prof', () => {
    const offCaps = accountCapabilities(actor('u-off', 'office'), target('u-p1', 'active', 'prof'))
    expect(offCaps.grantableRoles).toEqual([])
    expect(offCaps.revocableRoles).toEqual([])
    expect(offCaps.canBlock).toBe(true)
    expect(offCaps.canTransferChair).toBe(true)
    expect(hasAccountActions(offCaps)).toBe(true)

    const profCaps = accountCapabilities(actor('u-p0', 'prof'), target('u-p1', 'active', 'mtech'))
    expect(hasAccountActions(profCaps)).toBe(false)
  })
})
