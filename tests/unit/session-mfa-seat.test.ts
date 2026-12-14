import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { hasRequiredAal, hasStrictAal2, requiresMfa } from '@/lib/authority'
import type { Database, Tables, TablesInsert } from '@/types/database'

/**
 * Seat-driven MFA and the org columns the exports depend on.
 *
 * Two P0 defects are pinned here:
 *
 * - audit 01 H3/L9 — `mfaRequired` was `isPrivileged(roles)` only, so a future
 *   office/chair holding just an `org_role_seats` row could keep a password-only
 *   session while carrying operational authority in Postgres. The rule now
 *   includes the seat flags, which is what `getSession()` feeds it.
 * - audit 01 §2 + audit 07 C2 — the leave/claims/onboarding exports reached
 *   `org_id` through a string-named `.filter()` because the curated row types
 *   were missing the 0045 column. The types carry it now, so the tenant
 *   predicate is a typed `.eq()` and a rename would fail the build.
 *
 * The live RLS suite is the real proof that Postgres agrees; these pin the
 * TypeScript answer and the source shape the layer must keep.
 */

const facts = (overrides: Partial<Parameters<typeof requiresMfa>[0]> = {}) => ({
  roles: [] as string[],
  hasOrgSeat: false,
  mfaEnrolled: false,
  ...overrides,
})

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

describe('requiresMfa — seat-only staff must step up', () => {
  it('requires MFA for an unprivileged role that holds an office or chair seat', () => {
    expect(requiresMfa(facts({ roles: ['project_staff'], hasOrgSeat: true }))).toBe(true)
    expect(requiresMfa(facts({ roles: ['phd'], hasOrgSeat: true }))).toBe(true)
    expect(requiresMfa(facts({ roles: [], hasOrgSeat: true }))).toBe(true)
  })

  it('keeps the global privileged roles required', () => {
    for (const role of ['super_admin', 'chair', 'prof', 'office']) {
      expect(requiresMfa(facts({ roles: [role] })), role).toBe(true)
    }
  })

  it('does not require MFA for an ordinary scholar or intern', () => {
    expect(requiresMfa(facts({ roles: ['phd'] }))).toBe(false)
    expect(requiresMfa(facts({ roles: ['mtech', 'intern'] }))).toBe(false)
    expect(requiresMfa(facts({ roles: ['postdoc'] }))).toBe(false)
  })

  it('keeps an enrolled person required even when the platform flag is off', () => {
    expect(
      requiresMfa(facts({ roles: ['phd'], mfaEnrolled: true, policyEnabled: false })),
    ).toBe(true)
    expect(
      requiresMfa(facts({ roles: ['project_staff'], hasOrgSeat: true, mfaEnrolled: true })),
    ).toBe(true)
  })

  it('honours the platform switch for everyone who has not enrolled', () => {
    expect(
      requiresMfa(facts({ roles: ['office'], hasOrgSeat: true, policyEnabled: false })),
    ).toBe(false)
    expect(requiresMfa(facts({ roles: ['office'], policyEnabled: true }))).toBe(true)
    // An omitted flag means on: an unreadable setting must not lower the bar.
    expect(requiresMfa(facts({ roles: ['chair'] }))).toBe(true)
  })

  it('drives the AAL2 gate the actions read', () => {
    const seatOnlyOffice = {
      aal: 'aal1' as const,
      mfaRequired: requiresMfa(facts({ roles: ['project_staff'], hasOrgSeat: true })),
    }
    expect(hasRequiredAal(seatOnlyOffice)).toBe(false)
    expect(hasStrictAal2(seatOnlyOffice)).toBe(false)
    expect(hasRequiredAal({ ...seatOnlyOffice, aal: 'aal2' })).toBe(true)
  })
})

describe('getSession — the session resolves the seat flags once', () => {
  const session = read('../../src/server/auth/session.ts')

  it('asks the shared rule with the live seat facts', () => {
    expect(session).toContain('requiresMfa({')
    expect(session).toContain(
      'hasOrgSeat: sessionOrgs.some((org) => org.office || org.chair)',
    )
    expect(session).toContain('mfaEnrolled,')
    expect(session).toContain('policyEnabled: mfaEnabled ?? true')
    // The flag is a shared platform value, cached instead of read per request.
    expect(session).toContain("cacheKey('feature-flag', 'policy.mfa_required')")
  })

  it('no longer resolves MFA from the role list alone', () => {
    expect(session).not.toContain('isPrivileged(roles)')
    expect(session).not.toContain('mfaFlagEnabled')
  })
})

describe('settings — the seat is shown next to the role', () => {
  const settings = read('../../src/app/(app)/settings/page.tsx')

  it('renders the office and chair seat flags from the session', () => {
    expect(settings).toContain('SETTINGS_COPY.seat')
    expect(settings).toContain('session.isOrgOffice')
    expect(settings).toContain('session.isOrgChair')
    expect(settings).toContain('SETTINGS_COPY.seatHeld')
    expect(settings).toContain('SETTINGS_COPY.seatNotHeld')
  })

  it('explains a seat-driven MFA requirement', () => {
    expect(settings).toContain('session.mfaRequired')
    expect(settings).toContain('SETTINGS_COPY.mfaRequiredHint')
  })
})

describe('exports — the tenant predicate is typed', () => {
  const exports = read('../../src/server/actions/exports.ts')
  const onboarding = read('../../src/app/api/export/onboarding/route.ts')

  it('uses a typed org_id equality on the leave and claims registers', () => {
    expect(exports.match(/\.eq\('org_id', scope\.orgId\)/g) ?? []).toHaveLength(2)
    expect(exports).not.toContain(".filter('org_id'")
  })

  it('uses a typed org_id equality on the onboarding register', () => {
    expect(onboarding).toContain(".eq('org_id', scope.orgId)")
    expect(onboarding).not.toContain(".filter('org_id'")
  })
})

describe('database types — 0048-0059 columns and RPCs', () => {
  it('carries org_id on every table the exports and seats read', () => {
    expectTypeOf<Tables<'leave_requests'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'claims'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'onboarding_applications'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'rooms'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'mtp_students'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'internships'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'notifications'>>().toHaveProperty('org_id')
    expectTypeOf<Tables<'email_events'>>().toHaveProperty('org_id')
  })

  it('keeps the nullable shape a default-filled column has', () => {
    expectTypeOf<Tables<'leave_requests'>['org_id']>().toEqualTypeOf<string | null>()
    expectTypeOf<Tables<'onboarding_applications'>['org_id']>().toEqualTypeOf<
      string | null
    >()
    // A defaulted column must stay optional on insert.
    expectTypeOf<Partial<TablesInsert<'leave_requests'>>>().toHaveProperty('org_id')
  })

  it('carries the 0055/0057/0059 columns on the listed tables', () => {
    expectTypeOf<Tables<'claims'>>().toHaveProperty('attempt')
    expectTypeOf<Tables<'email_events'>>().toHaveProperty('detail')
    expectTypeOf<Tables<'email_events'>>().toHaveProperty('created_at')
    expectTypeOf<Tables<'progress_report_decisions'>>().toHaveProperty('attempt')
    expectTypeOf<Tables<'notifications'>>().toHaveProperty('event_key')
  })

  it('types the 0054 seat RPCs and the chair/org argument', () => {
    type Functions = Database['public']['Functions']

    expectTypeOf<Functions['transfer_chair']['Args']>().toHaveProperty('p_org')
    expectTypeOf<Functions['transfer_chair']['Args']>().toHaveProperty('p_target')
    expectTypeOf<Functions['transfer_chair']['Args']>().toHaveProperty('p_reason')

    expectTypeOf<Functions['transfer_org_seat']['Args']>().toMatchTypeOf<{
      p_org: string
      p_role: 'office' | 'chair'
      p_holder: string
    }>()
    expectTypeOf<Functions['transfer_org_seat']>().toHaveProperty('Returns')

    expectTypeOf<Functions['request_platform_break_glass']['Args']>().toMatchTypeOf<{
      p_reason: string
    }>()
    expectTypeOf<Functions['request_platform_break_glass']>().toHaveProperty('Returns')
  })

  it('leaves no local RPC/table extension in the seat and onboarding reads', () => {
    const orgSeat = read('../../src/server/actions/org-seat.ts')
    const onboardingQuery = read('../../src/server/queries/onboarding.ts')

    expect(orgSeat).not.toContain('SeatDatabase')
    expect(onboardingQuery).not.toContain('OnboardingDatabase')
  })
})
