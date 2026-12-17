import { describe, expect, it } from 'vitest'

import {
  accountCapabilities,
  canGrant,
  canRevoke,
  canSetStatus,
  canTransferChair,
  hasAccountActions,
  type AdminActorWithOrgs,
  type AdminTargetWithOrgs,
  type AdminOrgAuthority,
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

const orgTarget = (
  shape: AdminTargetShape,
  orgIds: readonly string[],
): AdminTargetWithOrgs => ({ ...shape, orgIds })

const withOrgs = (shape: AdminActorShape, orgs: AdminOrgAuthority): AdminActorWithOrgs => ({
  ...shape,
  orgs,
})

const orgAuthority = (
  orgIds: readonly string[],
  office: readonly string[],
  chair: readonly string[],
): AdminOrgAuthority => ({
  orgIds,
  officeOrgIds: office,
  chairOrgIds: chair,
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

  it('lets office manage below-chair roles and denies prof', () => {
    const off = actor('u-off', 'office')
    const pr = actor('u-prof', 'prof')
    const scholar = target('u-mtech', 'active', 'mtech')

    for (const role of ROLE_KEYS) {
      const allowed = role !== 'chair' && role !== 'super_admin'
      expect(canGrant(off, scholar, role), `office -> ${role}`).toBe(allowed)
      expect(canRevoke(off, scholar, role), `office revoke ${role}`).toBe(allowed)
      expect(canGrant(pr, scholar, role), `prof -> ${role}`).toBe(false)
      expect(canRevoke(pr, scholar, role), `prof revoke ${role}`).toBe(false)
    }
  })
})

describe('admin permissions — status moderation & chair transfer', () => {
  it('lets office moderate non-chair accounts but never the chair or a super admin', () => {
    const off = actor('u-off', 'office')
    const scholar = target('u-scholar', 'active', 'mtech')
    const ch = target('u-chair', 'active', 'chair')
    const seatChair: AdminTargetShape = {
      ...target('u-seat-chair', 'active'),
      isChairHolder: true,
    }
    const sa = target('u-sa', 'active', 'super_admin')

    expect(canSetStatus(off, scholar, 'on_hold')).toBe(true)
    expect(canSetStatus(off, scholar, 'blocked')).toBe(true)
    expect(canSetStatus(off, scholar, 'alumni')).toBe(true)
    expect(canSetStatus(off, scholar, 'suspended')).toBe(false)

    expect(canSetStatus(off, ch, 'on_hold')).toBe(false)
    expect(canSetStatus(off, ch, 'blocked')).toBe(false)
    expect(canSetStatus(off, seatChair, 'blocked')).toBe(false)
    expect(canSetStatus(off, sa, 'blocked')).toBe(false)
    expect(canSetStatus(off, target('u-off', 'active', 'office'), 'blocked')).toBe(false)
  })

  it('treats alumni as terminal and only graduates an active account', () => {
    const sa = actor('u-sa', 'super_admin')
    const active = target('u-1', 'active', 'phd')
    const held = target('u-2', 'on_hold', 'phd')
    const alumni = target('u-3', 'alumni', 'phd')

    expect(canSetStatus(sa, alumni, 'active')).toBe(false)
    expect(canSetStatus(sa, alumni, 'on_hold')).toBe(false)
    expect(canSetStatus(sa, held, 'alumni')).toBe(false)
    expect(canSetStatus(sa, active, 'alumni')).toBe(true)
    expect(canGrant(sa, alumni, 'prof')).toBe(false)
  })

  it('restricts chair to holding active accounts and releasing on_hold accounts (never blocking)', () => {
    const ch = actor('u-chair', 'chair')
    const activeScholar = target('u-1', 'active', 'mtech')
    const heldScholar = target('u-2', 'on_hold', 'mtech')
    const blockedScholar = target('u-3', 'blocked', 'mtech')
    const saTarget = target('u-sa', 'active', 'super_admin')

    expect(canSetStatus(ch, activeScholar, 'on_hold')).toBe(true)
    expect(canSetStatus(ch, activeScholar, 'blocked')).toBe(false)
    expect(canSetStatus(ch, activeScholar, 'alumni')).toBe(false)
    expect(canSetStatus(ch, heldScholar, 'active')).toBe(true)
    expect(canSetStatus(ch, blockedScholar, 'active')).toBe(false)
    expect(canSetStatus(ch, saTarget, 'on_hold')).toBe(false)
  })

  it('allows only a chair or super_admin to transfer the chair seat (0071)', () => {
    const off = actor('u-off', 'office')
    const sa = actor('u-sa', 'super_admin')
    const ch = actor('u-chair', 'chair')
    const pr = actor('u-prof', 'prof')

    const activeProf = target('u-p1', 'active', 'prof')
    const heldProf = target('u-p2', 'on_hold', 'prof')
    const currentChair = target('u-c1', 'active', 'chair')
    const saTarget = target('u-sa2', 'active', 'super_admin')

    // The office may not install a chair above its own authority; the chair
    // may hand the seat over, and the platform admin may act anywhere.
    expect(canTransferChair(off, activeProf)).toBe(false)
    expect(canTransferChair(sa, activeProf)).toBe(true)
    expect(canTransferChair(off, target('u-off', 'active', 'office'))).toBe(false)
    expect(canTransferChair(off, heldProf)).toBe(false)
    expect(canTransferChair(off, currentChair)).toBe(false)
    expect(canTransferChair(off, saTarget)).toBe(false)
    expect(canTransferChair(ch, activeProf)).toBe(true)
    expect(canTransferChair(pr, activeProf)).toBe(false)
  })

  it('computes accountCapabilities accurately for office and prof', () => {
    const offCaps = accountCapabilities(actor('u-off', 'office'), target('u-p1', 'active', 'prof'))
    expect(offCaps.grantableRoles).toContain('prof')
    expect(offCaps.grantableRoles).not.toContain('chair')
    expect(offCaps.revocableRoles).toContain('prof')
    expect(offCaps.canBlock).toBe(true)
    expect(offCaps.canSuspend).toBe(false)
    expect(offCaps.canAlumni).toBe(true)
    expect(offCaps.canTransferChair).toBe(false)
    expect(hasAccountActions(offCaps)).toBe(true)

    const saCaps = accountCapabilities(actor('u-sa', 'super_admin'), target('u-p1', 'active', 'prof'))
    expect(saCaps.canSuspend).toBe(true)
    expect(saCaps.canAlumni).toBe(true)

    const profCaps = accountCapabilities(actor('u-p0', 'prof'), target('u-p1', 'active', 'mtech'))
    expect(hasAccountActions(profCaps)).toBe(false)
  })
})

describe('admin permissions — org scope', () => {
  const orgA = 'org-a'
  const orgB = 'org-b'

  it('does not let office act across organisations', () => {
    const off = withOrgs(actor('u-off', 'office'), orgAuthority([orgA], [orgA], []))
    const scholarHere = orgTarget(target('u-1', 'active', 'mtech'), [orgA])
    const scholarThere = orgTarget(target('u-2', 'active', 'mtech'), [orgB])
    const unplaced = orgTarget(target('u-3', 'active', 'mtech'), [])

    expect(canSetStatus(off, scholarHere, 'blocked')).toBe(true)
    expect(canSetStatus(off, scholarThere, 'blocked')).toBe(false)
    expect(canSetStatus(off, unplaced, 'blocked')).toBe(false)
  })

  it('does not let a chair grant roles outside its org', () => {
    const ch = withOrgs(actor('u-chair', 'chair'), orgAuthority([orgA], [], [orgA]))
    const here = orgTarget(target('u-1', 'active', 'phd'), [orgA])
    const there = orgTarget(target('u-1', 'active', 'phd'), [orgB])

    expect(canGrant(ch, here, 'prof')).toBe(true)
    expect(canGrant(ch, there, 'prof')).toBe(false)
    expect(canRevoke(ch, there, 'phd')).toBe(false)
  })

  it('requires an office/chair seat in the target org to transfer the chair', () => {
    const officeHere = withOrgs(actor('u-off', 'office'), orgAuthority([orgA], [orgA], []))
    const memberOnly = withOrgs(actor('u-prof', 'prof'), orgAuthority([orgA], [], []))
    const chairHere = withOrgs(actor('u-chair', 'chair'), orgAuthority([orgA], [], [orgA]))
    const prof = orgTarget(target('u-p1', 'active', 'prof'), [orgA])
    const profElsewhere = orgTarget(target('u-p2', 'active', 'prof'), [orgB])

    expect(canTransferChair(officeHere, prof)).toBe(false)
    expect(canTransferChair(officeHere, profElsewhere)).toBe(false)
    expect(canTransferChair(memberOnly, prof)).toBe(false)
    // The chair of the org may hand the seat over; a chair role with no seat in
    // that org may not.
    expect(canTransferChair(chairHere, prof)).toBe(true)
    const chairNoSeat = withOrgs(actor('u-chair', 'chair'), orgAuthority([orgA], [], []))
    expect(canTransferChair(chairNoSeat, prof)).toBe(false)
  })

  it('keeps the platform super_admin outside the org plane', () => {
    const sa = withOrgs(actor('u-sa', 'super_admin'), orgAuthority([], [], []))
    const elsewhere = orgTarget(target('u-1', 'active', 'mtech'), [orgB])

    expect(canSetStatus(sa, elsewhere, 'blocked')).toBe(true)
    expect(canGrant(sa, elsewhere, 'prof')).toBe(true)
    expect(canTransferChair(sa, orgTarget(target('u-p', 'active', 'prof'), [orgB]))).toBe(true)
  })

  it('falls back to the single-org rules when org context is unavailable', () => {
    const off = actor('u-off', 'office')
    const prof = target('u-p1', 'active', 'prof')

    expect(canSetStatus(off, prof, 'on_hold')).toBe(true)
    expect(canTransferChair(off, prof)).toBe(false)
    expect(accountCapabilities(off, prof).canTransferChair).toBe(false)
    expect(canTransferChair(actor('u-chair', 'chair'), prof)).toBe(true)
  })
})
