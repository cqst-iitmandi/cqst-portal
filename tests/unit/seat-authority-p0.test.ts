import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  accountCapabilities,
  canGrant,
  canSetStatus,
  canTransferChair,
  type AdminActorWithOrgs,
  type AdminOrgAuthority,
  type AdminTargetWithOrgs,
} from '@/components/admin/permissions'
import {
  hasChairAuthority,
  hasOfficeAuthority,
  hasRequiredAal,
  hasStrictAal2,
} from '@/lib/authority'

/**
 * P0 seat-authority contract.
 *
 * The problem these pin is the split in audit 01 C1/H2 and audit 07 C1: a live
 * office/chair **seat** is the authority in Postgres, but the admin console and
 * the action layer still trusted the legacy global role. A transferred-out
 * holder kept account/credential power while the seat-only successor was denied.
 *
 * The live RLS suite is the real proof that Postgres agrees; these pin the
 * TypeScript answer and the source shape that the actions/migration must keep.
 */

const target = (
  id: string,
  status: AdminTargetWithOrgs['status'],
  roles: AdminTargetWithOrgs['roles'],
  orgIds: readonly string[] = ['org-a'],
): AdminTargetWithOrgs => ({ id, status, roles, orgIds })

const orgAuthority = (
  orgIds: readonly string[],
  office: readonly string[],
  chair: readonly string[],
): AdminOrgAuthority => ({ orgIds, officeOrgIds: office, chairOrgIds: chair })

const seatActor = (
  id: string,
  roles: AdminActorWithOrgs['roles'],
  flags: { office: boolean; chair: boolean },
  orgs?: AdminOrgAuthority,
): AdminActorWithOrgs => ({
  id,
  roles,
  isOrgOffice: flags.office,
  isOrgChair: flags.chair,
  ...(orgs ? { orgs } : {}),
})

describe('seat authority — office and chair', () => {
  const scholar = target('u-scholar', 'active', ['mtech'])

  it('lets a seat-only office moderate status without a global office role', () => {
    const office = seatActor('u-office', ['prof'], { office: true, chair: false })
    expect(canSetStatus(office, scholar, 'blocked')).toBe(true)
    expect(accountCapabilities(office, scholar).canBlock).toBe(true)
  })

  it('keeps the office seat out of role grants (requirement §5)', () => {
    const office = seatActor('u-office', ['prof'], { office: true, chair: false })
    expect(canGrant(office, scholar, 'phd')).toBe(true)
    expect(canGrant(office, scholar, 'chair')).toBe(false)
    expect(canGrant(office, scholar, 'super_admin')).toBe(false)
  })

  it('lets a seat-only chair grant below chair and transfer the chair', () => {
    const chair = seatActor('u-chair', ['prof'], { office: false, chair: true })
    const faculty = target('u-prof', 'active', ['prof'])
    expect(canGrant(chair, scholar, 'office')).toBe(true)
    expect(canGrant(chair, scholar, 'chair')).toBe(false)
    expect(canSetStatus(chair, scholar, 'on_hold')).toBe(true)
    expect(canSetStatus(chair, scholar, 'blocked')).toBe(false)
    expect(canTransferChair(chair, faculty)).toBe(true)
  })

  it('denies a transferred-out holder even though the global role survived', () => {
    // `user_roles.office` stays for the audit trail; the session resolves
    // `isOrgOffice: false` because the live seat is someone else's.
    const stale = seatActor('u-former', ['office'], { office: false, chair: false })
    expect(canSetStatus(stale, scholar, 'blocked')).toBe(false)
    expect(canGrant(stale, scholar, 'phd')).toBe(false)
    expect(canTransferChair(stale, target('u-prof', 'active', ['prof']))).toBe(false)
  })

  it('denies a stale global role when the org seat map is empty', () => {
    const stale = {
      id: 'u-former',
      roles: ['office'] as const,
      orgs: orgAuthority(['org-a'], [], []),
    }
    expect(canSetStatus(stale, scholar, 'blocked')).toBe(false)
  })

  it('does not let a seat in one org act in another', () => {
    const office = seatActor(
      'u-office',
      ['prof'],
      { office: true, chair: false },
      orgAuthority(['org-a'], ['org-a'], []),
    )
    const elsewhere = target('u-other', 'active', ['mtech'], ['org-b'])
    expect(canSetStatus(office, elsewhere, 'blocked')).toBe(false)
  })

  it('accepts a live seat in the target org, not only the active one', () => {
    // The person is chair-seated in org-b while the console cookie is on org-a:
    // the active-org flags are false, the per-org map still carries org-b.
    const chairElsewhere = seatActor(
      'u-chair',
      ['prof'],
      { office: false, chair: false },
      orgAuthority(['org-a', 'org-b'], [], ['org-b']),
    )
    const there = target('u-scholar', 'active', ['mtech'], ['org-b'])
    expect(canSetStatus(chairElsewhere, there, 'on_hold')).toBe(true)
  })
})

describe('seat authority — the pure rule', () => {
  it('prefers an explicit seat flag over the legacy role', () => {
    expect(hasOfficeAuthority({ roles: ['office'], isOrgOffice: false })).toBe(false)
    expect(hasChairAuthority({ roles: ['chair'], isOrgChair: false })).toBe(false)
    expect(hasOfficeAuthority({ roles: ['prof'], isOrgOffice: true })).toBe(true)
    expect(hasChairAuthority({ roles: ['prof'], isOrgChair: true })).toBe(true)
  })

  it('keeps the legacy role only as the no-seat bridge', () => {
    expect(hasOfficeAuthority({ roles: ['office'] })).toBe(true)
    expect(hasChairAuthority({ roles: ['chair'] })).toBe(true)
    expect(hasOfficeAuthority({ roles: ['prof'] })).toBe(false)
  })

  it('always answers true for the platform super_admin', () => {
    expect(hasOfficeAuthority({ roles: ['super_admin'], isOrgOffice: false })).toBe(true)
    expect(hasChairAuthority({ roles: ['super_admin'], isOrgChair: false })).toBe(true)
  })
})

describe('AAL2', () => {
  it('requires AAL2 only when the session needs MFA', () => {
    expect(hasRequiredAal({ mfaRequired: true, aal: 'aal2' })).toBe(true)
    expect(hasRequiredAal({ mfaRequired: true, aal: 'aal1' })).toBe(false)
    expect(hasRequiredAal({ mfaRequired: false, aal: 'aal1' })).toBe(true)
  })

  it('requires AAL2 for a privileged write whatever the flag says', () => {
    expect(hasStrictAal2({ mfaRequired: false, aal: 'aal1' })).toBe(false)
    expect(hasStrictAal2({ mfaRequired: true, aal: 'aal2' })).toBe(true)
  })
})

// ── Source contracts ────────────────────────────────────────────────────────

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const migration = read('../../supabase/migrations/0054_seat_authority.sql')
const accounts = read('../../src/server/actions/accounts.ts')
const admin = read('../../src/server/actions/admin.ts')
const platform = read('../../src/server/actions/platform.ts')
const orgSeat = read('../../src/server/actions/org-seat.ts')

/** Drop `--` comments and dollar-quoted bodies stay intact for structure checks. */
function stripLineComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      const index = line.indexOf('--')
      return index === -1 ? line : line.slice(0, index)
    })
    .join('\n')
}

describe('0054 — seat authority helpers', () => {
  it('makes the grant/invite/leave/claim helpers seat-aware', () => {
    expect(migration).toContain(
      'create or replace function app.can_grant_role(p_role text)',
    )
    expect(migration).toContain('app.is_org_chair(app.active_org_id())')
    expect(migration).toContain(
      'create or replace function app.can_invite_role(p_role text)',
    )
    expect(migration).toContain('app.is_org_office(app.active_org_id())')
    expect(migration).toContain(
      'create or replace function app.can_approve_leave(p_request uuid)',
    )
    expect(migration).toContain('app.is_org_office(v_org)')
    expect(migration).toContain('app.is_org_chair(v_org)')
    expect(migration).toContain(
      'create or replace function app.can_view_leave(p_request uuid)',
    )
    expect(migration).toContain('app.is_org_office(r.org_id)')
    expect(migration).toContain('app.is_org_office(old.org_id)')
    expect(migration).toContain('app.is_org_chair(old.org_id)')
  })

  it('keeps the request-org membership gate on the leave reader', () => {
    expect(migration).toContain('and app.is_org_member(r.org_id)')
    expect(migration).not.toContain('using (true)')
  })

  it('moves the CQST legacy marker only, and only with the seat', () => {
    expect(migration).toContain('create or replace function app.sync_legacy_seat_marker(')
    expect(migration).toContain('if p_org is distinct from app.default_org_id() then')
    expect(migration).toContain("where ur.role_key = 'office'")
    expect(migration).toContain('and ur.user_id <> p_holder')
    expect(migration).toContain(
      "perform app.sync_legacy_seat_marker(v_org, 'chair', p_target, v_uid, v_outgoing);",
    )
    expect(migration).toContain(
      'perform app.sync_legacy_seat_marker(p_org, p_role, p_holder, v_uid, v_outgoing);',
    )
  })

  it('accepts an org-less super-admin audit row', () => {
    expect(migration).toContain(
      'drop policy if exists audit_log_insert on public.audit_log',
    )
    expect(migration).toContain('audit_log.org_id is null')
    expect(migration).toContain("app.has_role('super_admin')")
  })

  it('gates platform reads behind an audited, time-bounded break-glass grant', () => {
    expect(migration).toContain(
      'create or replace function app.platform_break_glass_active()',
    )
    expect(migration).toContain(
      'create or replace function public.request_platform_break_glass(',
    )
    expect(migration).toContain("a.action = 'platform.break_glass.start'")
    expect(migration).toContain('as restrictive')
    expect(migration).toContain('public.leave_requests')
    expect(migration).toContain('public.claims')
  })

  it('balances dollar quotes and parentheses', () => {
    const sql = stripLineComments(migration)
    expect((sql.match(/\$\$/g) ?? []).length % 2).toBe(0)
    expect((sql.match(/\(/g) ?? []).length).toBe((sql.match(/\)/g) ?? []).length)
    expect((sql.match(/create or replace function /g) ?? []).length).toBeGreaterThan(0)
    expect((sql.match(/\bas \$\$[\s\S]*?\$\$;/g) ?? []).length).toBe(
      (sql.match(/create or replace function /g) ?? []).length,
    )
  })

  it('seeds no org and creates no account, password or mailbox', () => {
    expect(migration).not.toContain('insert into public.org_units')
    expect(migration).not.toContain('insert into public.roles')
    expect(migration).not.toContain('auth.admin')
    expect(migration).not.toContain('auth.users')
    expect(migration).not.toContain('office_email')
    expect(migration).not.toContain('chair_email')
  })
})

describe('actions — seat authority, membership and AAL2', () => {
  it('gates every account action on the live seat, not ADMIN_ROLES', () => {
    expect(accounts).toContain('canManageOrg(session)')
    expect(accounts).not.toContain('ADMIN_ROLES')
    expect(accounts).not.toContain('session.roles.some((role) => ADMIN_ROLES')
  })

  it('records the org membership and the profile home org', () => {
    expect(accounts).toContain("from('org_memberships')")
    expect(accounts).toContain('org_id: orgId')
    expect(accounts).toContain('member_type: orgMemberTypeForRole(role)')
    expect(accounts).toContain('is_primary: true')
  })

  it('requires AAL2 to move a seat', () => {
    expect(orgSeat).toContain('hasStrictAal2(session)')
    expect(orgSeat).toContain('AAL2_DENIAL')
  })

  it('writes the platform audit row as an org-less row through write_audit', () => {
    expect(platform).toContain('writePlatformAudit')
    expect(platform).toContain('writeAuditRow(')
    expect(platform).toContain('orgId: null')
    expect(platform).not.toContain(".from('audit_log')")
    expect(platform).toContain("action: 'platform.flag.update'")
    expect(platform).toContain("action: 'platform.changelog.publish'")
    // The platform role no longer carries a second AAL implementation.
    expect(platform).not.toContain('getAuthenticatorAssuranceLevel')
  })

  it('runs the changelog fan-out only after the audit row is written', () => {
    const audit = platform.indexOf("action: 'platform.changelog.publish'")
    const notify = platform.indexOf('await notifyChangelogPublished(')
    expect(audit).toBeGreaterThan(-1)
    expect(notify).toBeGreaterThan(audit)
  })

  it('uses the ban flag instead of the wrong signOut(userId) API', () => {
    expect(admin).toContain('ban_duration')
    expect(admin).not.toContain('auth.admin.signOut(')
  })

  it('uses compare-and-set when it writes a status', () => {
    // 0066 moved the lifecycle write into `set_account_status()`, which applies
    // the guard and the audit row in one transaction; the compare-and-set is
    // the expected status it refuses to overwrite.
    expect(admin).toContain('set_account_status')
    expect(admin).toContain('p_expected_status: target.status')
  })

  it('revokes only global grants and reports scoped ones left in place', () => {
    expect(admin).toContain('filter((row) => isEmptyScope(row.scope))')
    expect(admin).toContain('scoped grant')
  })
})
