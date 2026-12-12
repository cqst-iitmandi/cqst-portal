import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { canActAsOrgOffice, canManageOrg, isAuthorityDenial } from '@/lib/authority'

/**
 * Seat-aware office/chair authority.
 *
 * The problem these pin: the DB policies accept a live office/chair *seat*
 * (0045), but the server actions asked only for the legacy global role. A
 * future org office/chair holding just the seat must be able to manage TA,
 * freezes, cycles and report decisions; a normal professor must not; and the
 * platform super_admin keeps its break-glass.
 *
 * These are contract tests. The live RLS suite (`npm run test:rls`) is the real
 * proof that Postgres agrees; it needs a running Supabase instance.
 */

const actor = (overrides: Partial<Parameters<typeof canManageOrg>[0]> = {}) => ({
  isSuperAdmin: false,
  isOrgOffice: false,
  isOrgChair: false,
  ...overrides,
})

describe('authority — seat-aware office/chair', () => {
  it('lets a seat-only office run the org commands', () => {
    expect(canManageOrg(actor({ isOrgOffice: true }))).toBe(true)
    expect(canActAsOrgOffice(actor({ isOrgOffice: true }))).toBe(true)
  })

  it('lets a seat-only chair run the org commands', () => {
    expect(canManageOrg(actor({ isOrgChair: true }))).toBe(true)
    // The chair is not the office: the raise-back path stays office-only.
    expect(canActAsOrgOffice(actor({ isOrgChair: true }))).toBe(false)
  })

  it('keeps the platform super_admin break-glass', () => {
    expect(canManageOrg(actor({ isSuperAdmin: true }))).toBe(true)
    expect(canActAsOrgOffice(actor({ isSuperAdmin: true }))).toBe(true)
  })

  it('denies a normal professor, a scholar and an empty session', () => {
    expect(canManageOrg(actor())).toBe(false)
    expect(canActAsOrgOffice(actor())).toBe(false)
    expect(
      canManageOrg({ isSuperAdmin: false, isOrgOffice: false, isOrgChair: false }),
    ).toBe(false)
  })

  it('reads the flags a real session carries, not the role list', () => {
    // A session whose global `office` role is bridged to no seat in the active
    // org is denied, which is exactly what `app.is_org_office(active_org_id())`
    // answers for the same person.
    const staleOffice = {
      id: 'u-1',
      roles: ['office'],
      isOrgOffice: false,
      isOrgChair: false,
      isSuperAdmin: false,
    }
    expect(canManageOrg(staleOffice)).toBe(false)

    const seatOnlyOfficer = {
      id: 'u-2',
      roles: ['prof'],
      isOrgOffice: true,
      isOrgChair: false,
      isSuperAdmin: false,
    }
    expect(canManageOrg(seatOnlyOfficer)).toBe(true)
  })

  it('recognises the database refusal that repeats the gate', () => {
    expect(isAuthorityDenial({ code: '42501' })).toBe(true)
    expect(isAuthorityDenial({ code: '23505' })).toBe(false)
    expect(isAuthorityDenial(null)).toBe(false)
  })
})

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

/** Drop `--` comments so paren counts describe SQL, not prose. */
function stripComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      let inString = false
      for (let index = 0; index < line.length; index += 1) {
        const char = line[index]
        if (char === "'") inString = !inString
        if (!inString && char === '-' && line[index + 1] === '-') {
          return line.slice(0, index)
        }
      }
      return line
    })
    .join('\n')
}

const migration = read('../../supabase/migrations/0052_seat_aware_actions.sql')

describe('0052 — the seat-aware helper', () => {
  it('defines app.can_manage_org() from the active org seats and the platform admin', () => {
    expect(migration).toContain('create or replace function app.can_manage_org()')
    expect(migration).toContain('app.is_org_office((select id from active))')
    expect(migration).toContain('app.is_org_chair((select id from active))')
    expect(migration).toContain("app.has_role('super_admin')")
    expect(migration).toContain('select app.can_manage_org();')
  })

  it('points app.can_manage_ta() at the seat-aware helper', () => {
    const at = migration.indexOf('create or replace function app.can_manage_ta()')
    expect(at).toBeGreaterThan(-1)
    const body = migration.slice(at, at + 600)
    expect(body).toContain('select app.can_manage_org();')
    expect(body).not.toContain("app.has_any(array['office', 'chair'])")
  })

  it('exposes a PostgREST wrapper with the usual grants', () => {
    expect(migration).toContain('create or replace function public.can_manage_org()')
    expect(migration).toContain(
      'revoke all on function app.can_manage_org() from public, anon;',
    )
    expect(migration).toContain(
      'grant execute on function public.can_manage_org() to authenticated, service_role;',
    )
  })
})

describe('0052 — keeps the 0044 TA policies and trigger', () => {
  it('does not drop or rewrite the TA policies', () => {
    for (const policy of [
      'ta_incharge_insert',
      'ta_incharge_update',
      'ta_duties_insert',
      'ta_duties_update',
      'ta_duties_incharge_update',
    ]) {
      expect(migration).not.toContain(`drop policy if exists ${policy}`)
    }
    expect(migration).not.toContain('drop trigger if exists ta_duties_guard')
    expect(migration).not.toContain('create trigger ta_duties_guard')
    expect(migration).not.toContain('create or replace function app.guard_ta_duty_update')
  })

  it('adds platform break-glass as additive policies', () => {
    for (const policy of [
      'ta_incharge_super_admin_insert',
      'ta_incharge_super_admin_update',
      'ta_duties_super_admin_insert',
      'freeze_windows_super_admin_insert',
      'claim_cycles_super_admin_insert',
      'review_cycles_super_admin_insert',
    ]) {
      expect(migration, policy).toContain(`create policy ${policy}`)
    }
  })
})

describe('0052 — report decisions answer the seat question', () => {
  it('recreates the read and update policies on the seat-aware helper', () => {
    expect(migration).toContain('create policy progress_reports_read')
    expect(migration).toContain(
      'using (app.can_manage_org() or app.is_advisor_of(scholar_id))',
    )
    expect(migration).toContain(
      'with check (app.can_manage_org() or app.is_advisor_of(scholar_id))',
    )
  })

  it('keeps the committee read branch and does not touch window enforcement', () => {
    expect(migration).toContain('from public.scholar_committee_members m')
    expect(migration).not.toContain('progress_reports_window_update')
    expect(migration).not.toContain('as restrictive')
  })
})

describe('0052 — structure', () => {
  const sql = stripComments(migration)

  it('balances dollar-quoted blocks and parentheses', () => {
    expect((sql.match(/\$\$/g) ?? []).length % 2).toBe(0)
    expect((sql.match(/\$p\$/g) ?? []).length % 2).toBe(0)
    expect((sql.match(/\(/g) ?? []).length).toBe((sql.match(/\)/g) ?? []).length)
  })

  it('ends every function body with a terminated dollar quote', () => {
    const functionBodies = sql.match(/\bas \$\$[\s\S]*?\$\$;/g) ?? []
    const functionHeads = sql.match(/create or replace function /g) ?? []
    expect(functionBodies.length).toBe(functionHeads.length)
  })

  it('seeds no org and touches no mailbox or account', () => {
    expect(migration).not.toContain('insert into public.org_units')
    expect(migration).not.toContain('insert into public.roles')
    expect(migration).not.toContain('mailbox')
    expect(migration).not.toContain('auth.users')
  })
})

describe('actions use the seat-aware helper', () => {
  const ta = read('../../src/server/actions/ta.ts')
  const leave = read('../../src/server/actions/leave.ts')
  const claims = read('../../src/server/actions/claims.ts')
  const progress = read('../../src/server/actions/progress.ts')
  const orgSeat = read('../../src/server/actions/org-seat.ts')

  it('TA gates on the session seat flags and still asks the database', () => {
    expect(ta).toContain('canManageOrg(session)')
    expect(ta).toContain("supabase.rpc('can_manage_ta')")
    expect(ta).not.toContain("hasAnyRole(session.roles, ['office'")
  })

  it('leave freezes and exemptions are seat-aware', () => {
    expect(leave).toContain('canManageOrg(session)')
    expect(leave).toContain('canActAsOrgOffice(session)')
    expect(leave).not.toContain("hasAnyRole(session.roles, ['office'")
    expect(leave).not.toContain('officeFreezeActor')
  })

  it('claim cycles are seat-aware', () => {
    expect(claims).toContain('canManageOrg(session)')
    expect(claims).not.toContain('claimOfficeActor')
    expect(claims).not.toContain("hasAnyRole(session.roles, ['office'")
  })

  it('report windows and decisions are seat-aware', () => {
    expect(progress).toContain('canManageOrg(session)')
    expect(progress).not.toContain('officeCanSetWindows')
    expect(progress).not.toContain("hasAnyRole(session.roles, ['office'")
  })

  it('seat transfer asks the same question', () => {
    expect(orgSeat).toContain('canManageOrg(session)')
    expect(orgSeat).not.toContain('hasAnyRole')
  })
})
