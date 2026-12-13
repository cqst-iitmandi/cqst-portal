import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { hasChairAuthority, hasOfficeAuthority } from '@/lib/authority'
import {
  CHAIR_TRANSFER_DENIAL,
  OFFICE_TRANSFER_DENIAL,
  mayTransferSeat,
  seatTransferDenial,
  transferableSeats,
  type SeatTransferActor,
} from '@/server/services/org-seat'

/**
 * M1, multi-org RLS audit: `public.transfer_chair()` still admitted a live
 * *office* seat, so the office could install a chair. The chair seat is the
 * chair's to move; the office keeps the office seat through
 * `transfer_org_seat(..., 'office', ...)`.
 *
 * These pin the authority matrix and the source shape that the migration, the
 * action and the form must keep. The rolled-back live run in the wave report is
 * the proof that Postgres agrees; these are the TypeScript and contract half.
 */

const actor = (
  flags: Partial<SeatTransferActor> & Pick<SeatTransferActor, 'isSuperAdmin'>,
): SeatTransferActor => ({
  isOrgOffice: false,
  isOrgChair: false,
  ...flags,
})

const superAdmin = actor({ isSuperAdmin: true })
const chair = actor({ isSuperAdmin: false, isOrgChair: true })
const office = actor({ isSuperAdmin: false, isOrgOffice: true })
const nobody = actor({ isSuperAdmin: false })

describe('seat transfer authority — the matrix (0071)', () => {
  it('lets the chair move the chair and the office seat', () => {
    expect(mayTransferSeat(chair, 'chair')).toBe(true)
    expect(mayTransferSeat(chair, 'office')).toBe(true)
    expect(transferableSeats(chair)).toEqual(['office', 'chair'])
  })

  it('denies the office seat the chair transfer (M1)', () => {
    expect(mayTransferSeat(office, 'chair')).toBe(false)
    expect(mayTransferSeat(office, 'office')).toBe(true)
    // The office never sees a chair control it cannot use.
    expect(transferableSeats(office)).toEqual(['office'])
  })

  it('lets the platform super_admin move either seat without a seat of its own', () => {
    expect(mayTransferSeat(superAdmin, 'chair')).toBe(true)
    expect(mayTransferSeat(superAdmin, 'office')).toBe(true)
    expect(transferableSeats(superAdmin)).toEqual(['office', 'chair'])
  })

  it('gives a member with no seat nothing to move', () => {
    expect(mayTransferSeat(nobody, 'chair')).toBe(false)
    expect(mayTransferSeat(nobody, 'office')).toBe(false)
    expect(transferableSeats(nobody)).toEqual([])
  })

  it('does not let an office in one org carry into another org', () => {
    // The flags are per org, resolved from `session.orgs`; an office seat in
    // org-a arrives at the transfer for org-b as all-false, which is exactly a
    // member with no seat there.
    const officeElsewhere = actor({ isSuperAdmin: false })
    expect(mayTransferSeat(officeElsewhere, 'office')).toBe(false)
    expect(transferableSeats(officeElsewhere)).toEqual([])
  })

  it('reads the live seat, not the surviving legacy role', () => {
    // A transferred-out holder keeps `user_roles.office` for the audit trail;
    // `hasOfficeAuthority` resolves the live seat first, so the stale role can
    // no longer move either seat.
    const staleFacts = { roles: ['office'], isOrgOffice: false, isOrgChair: false }
    const stale: SeatTransferActor = {
      isSuperAdmin: false,
      isOrgOffice: hasOfficeAuthority(staleFacts),
      isOrgChair: hasChairAuthority(staleFacts),
    }
    expect(stale.isOrgOffice).toBe(false)
    expect(stale.isOrgChair).toBe(false)
    expect(mayTransferSeat(stale, 'office')).toBe(false)
    expect(mayTransferSeat(stale, 'chair')).toBe(false)
  })

  it('still honours the legacy chair role where the org has no seat', () => {
    // The no-seat bridge answers true, so a fresh org can install its first chair.
    expect(hasChairAuthority({ roles: ['chair'] })).toBe(true)
    const bridge = actor({
      isSuperAdmin: false,
      isOrgChair: hasChairAuthority({ roles: ['chair'] }),
    })
    expect(mayTransferSeat(bridge, 'chair')).toBe(true)
  })
})

describe('seat transfer refusals', () => {
  it('names the chair and the platform administrator for the chair refusal', () => {
    expect(seatTransferDenial('chair')).toBe(CHAIR_TRANSFER_DENIAL)
    expect(CHAIR_TRANSFER_DENIAL).toContain('chair seat can only be transferred')
    expect(CHAIR_TRANSFER_DENIAL).toContain('platform administrator')
    expect(CHAIR_TRANSFER_DENIAL.endsWith('.')).toBe(true)
  })

  it('keeps the office refusal distinct, and never tells the office it may move the chair', () => {
    expect(seatTransferDenial('office')).toBe(OFFICE_TRANSFER_DENIAL)
    expect(OFFICE_TRANSFER_DENIAL).not.toBe(CHAIR_TRANSFER_DENIAL)
    expect(OFFICE_TRANSFER_DENIAL).toContain('office')
  })
})

// ── Source contracts ────────────────────────────────────────────────────────

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

/** Drop `--` comments so prose about a rule cannot satisfy (or break) a check. */
function stripLineComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      const index = line.indexOf('--')
      return index === -1 ? line : line.slice(0, index)
    })
    .join('\n')
}

const migration = read('../../supabase/migrations/0071_seat_transfer_authority.sql')
const migrationSql = stripLineComments(migration)
const action = read('../../src/server/actions/org-seat.ts')
const service = read('../../src/server/services/org-seat.ts')
const form = read('../../src/components/org/seat-transfer-form.tsx')
const page = read('../../src/app/(app)/admin/org/page.tsx')
/** The 0054 body this migration replaces; used to prove nothing was dropped. */
const previous = read('../../supabase/migrations/0054_seat_authority.sql')

describe('0071 — transfer_chair authority', () => {
  it('recreates public.transfer_chair on its 0047/0054 signature', () => {
    expect(migrationSql).toContain('create or replace function public.transfer_chair(')
    expect(migrationSql).toContain('p_target uuid,')
    expect(migrationSql).toContain('p_reason text,')
    expect(migrationSql).toContain('p_org    uuid default null')
    expect(migrationSql).toContain('security definer')
    expect(migrationSql).toContain('set search_path = public, extensions, pg_temp')
  })

  it('gates the chair on the chair seat or the platform super_admin', () => {
    expect(migrationSql).toContain(
      "if not coalesce(app.has_role('super_admin') or app.is_org_chair(v_org), false) then",
    )
    // M1: the office seat must not reach the chair path at all.
    expect(migrationSql).not.toContain('app.is_org_office')
    expect(migrationSql).toContain("using errcode = '42501'")
  })

  it('refuses before the target checks and before the no-op return', () => {
    const gate = migrationSql.indexOf('app.is_org_chair(v_org)')
    const active = migrationSql.indexOf('Target account must be active')
    const member = migrationSql.indexOf('must be an active member of %')
    const prof = migrationSql.indexOf('Target must hold the professor role')
    const noop = migrationSql.indexOf('and s.holder_id = p_target')

    expect(gate).toBeGreaterThan(-1)
    expect(active).toBeGreaterThan(gate)
    expect(member).toBeGreaterThan(gate)
    expect(prof).toBeGreaterThan(gate)
    expect(noop).toBeGreaterThan(gate)
    // No target test may run before the authority gate.
    expect(migrationSql.slice(0, gate)).not.toContain('from public.profiles p')
  })

  it('keeps the target eligibility rules and the self-transfer guard', () => {
    expect(migrationSql).toContain('if p_target is null or p_target = v_uid then')
    expect(migrationSql).toContain('Cannot transfer the chair role to yourself')
    expect(migrationSql).toContain("m.status = 'active'")
    expect(migrationSql).toContain("ur.role_key = 'prof'")
    expect(migrationSql).toContain("ur.role_key in ('chair', 'super_admin')")
    expect(migrationSql).toContain('Target already holds chair or super_admin')
  })

  it('keeps the transfer atomic: seat close, insert, marker, audit in one body', () => {
    expect(migrationSql).toContain('for update')
    expect(migrationSql).toContain('update public.org_role_seats')
    expect(migrationSql).toContain('insert into public.org_role_seats')
    expect(migrationSql).toContain(
      "perform app.sync_legacy_seat_marker(v_org, 'chair', p_target, v_uid, v_outgoing);",
    )
    expect(migrationSql).toContain('insert into public.audit_log')
    expect(migrationSql).toContain("'org.seat.transfer'")
    // Professor retention for the outgoing holder lives in the marker helper.
    expect(previous).toContain("p_role = 'chair'")
    expect(previous).toContain('perform app.sync_legacy_seat_marker(v_org')
  })

  it('leaves the office path and the generic RPC alone', () => {
    expect(migrationSql).not.toContain(
      'create or replace function public.transfer_org_seat',
    )
    expect(migrationSql).not.toContain("'office'")
    expect(migrationSql).toContain(
      'grant execute on function public.transfer_chair(uuid, text, uuid)',
    )
    expect(migrationSql).toContain('to authenticated, service_role')
  })

  it('creates no org, account, password or mailbox', () => {
    expect(migrationSql).not.toContain('insert into public.org_units')
    expect(migrationSql).not.toContain('insert into public.roles')
    expect(migrationSql).not.toContain('auth.admin')
    expect(migrationSql).not.toContain('auth.users')
    expect(migrationSql).not.toContain('office_email')
    expect(migrationSql).not.toContain('chair_email')
  })

  it('balances dollar quotes and parentheses', () => {
    const sql = stripLineComments(migration)
    expect((sql.match(/\$\$/g) ?? []).length % 2).toBe(0)
    expect((sql.match(/\(/g) ?? []).length).toBe((sql.match(/\)/g) ?? []).length)
    expect((sql.match(/\bas \$\$[\s\S]*?\$\$;/g) ?? []).length).toBe(
      (sql.match(/create or replace function /g) ?? []).length,
    )
  })
})

describe('org-seat action — the same rule, the same sentence', () => {
  it('asks the shared rule before it calls the RPC', () => {
    expect(service).not.toContain("'server-only'")
    expect(action).toContain('mayTransferSeat(actor, parsed.data.role)')
    expect(action).toContain('seatTransferDenial(parsed.data.role)')
    const gate = action.indexOf('mayTransferSeat(actor, parsed.data.role)')
    const chairRpc = action.indexOf("rpc('transfer_chair'")
    expect(gate).toBeGreaterThan(-1)
    expect(chairRpc).toBeGreaterThan(gate)
  })

  it('resolves the seat facts for the org whose seat moves', () => {
    expect(action).toContain('session.orgs.find((org) => org.id === orgId)')
    expect(action).toContain('const platformAdmin = session.roles.includes')
    expect(action).toContain('isSuperAdmin: platformAdmin')
    expect(action).toContain('isOrgOffice: selectedOrg?.office ?? false')
    expect(action).toContain('isOrgChair: selectedOrg?.chair ?? false')
  })

  it('keeps the org-scoping gate so a seat cannot act in another org', () => {
    expect(action).toContain('const managedOrgs = session.orgs.filter')
    expect(action).toContain('const managesSelected =')
    expect(action).toContain('canManageOrg(session)')
  })

  it('keeps AAL2 and turns a database authority denial into the sentence', () => {
    expect(action).toContain('hasStrictAal2(session)')
    expect(action).toContain('AAL2_DENIAL')
    expect(action).toContain('isAuthorityDenial(error)')
    expect(action).toContain("seatTransferDenial('chair')")
    expect(action).toContain("seatTransferDenial('office')")
    // The action never widens the database's rule.
    expect(action).not.toContain('or true')
  })
})

describe('seat form — an office user sees no chair control', () => {
  it('builds the offered seats from transferableSeats', () => {
    expect(form).toContain('transferableSeats(seatAccess)')
    expect(form).toContain('seatAccess: SeatTransferActor')
    expect(form).toContain("seats.includes('chair')")
  })

  it('renders the option list from those seats only', () => {
    expect(form).toContain('{seats.map((seat) => (')
    expect(form).not.toContain('<option value="chair">')
    expect(form).not.toContain('<option value="office">')
  })

  it('explains the missing chair control instead of dropping it silently', () => {
    expect(form).toContain('orgCopy.chairTransferNote')
  })

  it('gets the authority facts from the page, not from a client guess', () => {
    expect(page).toContain('const seatAccess: SeatTransferActor = {')
    expect(page).toContain('isOrgOffice: orgSeat?.office ?? false')
    expect(page).toContain('isOrgChair: orgSeat?.chair ?? false')
    expect(page).toContain('seatAccess={seatAccess}')
  })
})
