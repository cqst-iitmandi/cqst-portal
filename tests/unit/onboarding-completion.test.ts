import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { resolveStudentAccess, TENURE_BOUND_ROLES } from '@/lib/access'
import { orgMemberTypeForRole, projectMemberRoleForApplication } from '@/lib/onboarding'
import {
  GUIDE_TOKEN_TTL_MS,
  guideTokenExpiry,
  guideTokenOpen,
} from '@/server/services/onboarding-admin-policy'
import {
  endMembershipWindow,
  extendMembershipWindow,
  summariseLiveAssignments,
} from '@/server/services/student-membership'
import type { Tables } from '@/types/database'

/**
 * The audit-04 completion wave (0065): guide-link lifecycle and portal queue,
 * assignment membership windows, tenure-based expiry, the project-member role,
 * and the export guard. The database side is asserted from the migration text;
 * the pure rules are executed.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const MIGRATION_0065 = repoFile('supabase/migrations/0065_onboarding_completion.sql')
const ONBOARDING_ACTION = repoFile('src/server/actions/onboarding.ts')
const ONBOARDING_ADMIN_ACTION = repoFile('src/server/actions/onboarding-admin.ts')
const STUDENT_ACCESS_ACTION = repoFile('src/server/actions/student-access.ts')
const ACCOUNTS_ACTION = repoFile('src/server/actions/accounts.ts')
const GUIDE_PAGE = repoFile('src/app/join/guide/[token]/page.tsx')
const EXPORT_ROUTE = repoFile('src/app/api/export/onboarding/route.ts')
const DETAIL_PAGE = repoFile('src/app/(app)/admin/onboarding/[id]/page.tsx')

const NOW = Date.parse('2026-12-13T10:00:00Z')
const TODAY = '2026-12-13'

describe('guide links expire, are spent on a decision, and can be reissued', () => {
  it('opens only a live, undecided, unexpired application', () => {
    const base = {
      status: 'guide_pending',
      guideApprovedAt: null,
      expiresAt: new Date(NOW + 60_000).toISOString(),
      now: NOW,
    }
    expect(guideTokenOpen(base)).toBe(true)
    expect(guideTokenOpen({ ...base, expiresAt: new Date(NOW - 1).toISOString() })).toBe(
      false,
    )
    expect(guideTokenOpen({ ...base, expiresAt: null })).toBe(false)
    expect(
      guideTokenOpen({ ...base, guideApprovedAt: new Date(NOW).toISOString() }),
    ).toBe(false)
    expect(guideTokenOpen({ ...base, status: 'office_review' })).toBe(false)
    expect(guideTokenOpen({ ...base, status: 'rejected' })).toBe(false)
  })

  it('uses a 30-day window from the instant the token is minted', () => {
    expect(GUIDE_TOKEN_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000)
    expect(Date.parse(guideTokenExpiry(NOW)) - NOW).toBe(GUIDE_TOKEN_TTL_MS)
  })

  it('writes the expiry with the token at submission and clears both on a decision', () => {
    expect(ONBOARDING_ACTION).toMatch(/guide_token_expires_at: guideTokenExpiresAt/)
    expect(ONBOARDING_ACTION).toMatch(/guide_token: null,\s*guide_token_expires_at: null/)
    // The portal queue and the emailed link share one guarded decision.
    expect(ONBOARDING_ACTION).toMatch(/recordGuideDecision\(/)
    expect(ONBOARDING_ACTION).toMatch(
      /export async function decideOnboardingGuideInPortalAction/,
    )
    expect(ONBOARDING_ACTION).toMatch(/\.is\('guide_approved_at', null\)/)
    expect(ONBOARDING_ACTION).toMatch(/guide_id !== session\.id/)
  })

  it('reissues an invitation and audits it', () => {
    expect(ONBOARDING_ACTION).toMatch(/export async function resendGuideInvitationAction/)
    expect(ONBOARDING_ACTION).toMatch(/action: 'onboarding\.guide\.resend'/)
    expect(DETAIL_PAGE).toContain('OnboardingGuideResend')
    expect(DETAIL_PAGE).toContain('guide_token_expires_at')
  })

  it('does not render the applicant through a spent or expired link', () => {
    expect(GUIDE_PAGE).toContain('guideTokenOpen({')
    expect(GUIDE_PAGE).toContain('guide_token_expires_at')
    expect(GUIDE_PAGE).toMatch(/!application \|\|[\s\S]*notFound\(\)/)
  })

  it('clears the invitation on office approve, reject and release', () => {
    const block = ONBOARDING_ADMIN_ACTION
    expect(
      block.match(/guide_token_expires_at: null/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(3)
  })

  it('adds, backfills and freezes the expiry column in 0065', () => {
    expect(MIGRATION_0065).toMatch(
      /add column if not exists guide_token_expires_at timestamptz/,
    )
    expect(MIGRATION_0065).toMatch(
      /set guide_token_expires_at = now\(\) \+ interval '30 days'/,
    )
    expect(MIGRATION_0065).toMatch(
      /new\.guide_token_expires_at is distinct from old\.guide_token_expires_at/,
    )
    expect(MIGRATION_0065).toMatch(/guide_token_expires_at = null/)
  })
})

describe('assignment membership windows (M1/M2)', () => {
  it('never shortens an existing membership on create or extend', () => {
    expect(
      extendMembershipWindow({
        existingFrom: '2026-08-01',
        existingTo: '2027-05-31',
        startsOn: '2026-09-01',
        endsOn: '2026-12-31',
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: '2027-05-31' })

    expect(
      extendMembershipWindow({
        existingFrom: '2026-08-01',
        existingTo: '2026-12-31',
        startsOn: '2026-09-01',
        endsOn: '2027-05-31',
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: '2027-05-31' })

    // A null existing end is open-ended, so a dated assignment tightens it.
    expect(
      extendMembershipWindow({
        existingFrom: '2026-08-01',
        existingTo: null,
        startsOn: '2026-09-01',
        endsOn: '2026-12-31',
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: '2026-12-31' })
  })

  it('summarises every remaining live assignment, not only the changed row', () => {
    const rows = [
      { id: 'm1', startsOn: '2026-08-01', endsOn: '2026-12-20' },
      { id: 'i1', startsOn: '2026-09-01', endsOn: '2027-01-31' },
      { id: 'old', startsOn: '2026-01-01', endsOn: '2026-12-01' },
    ]
    expect(summariseLiveAssignments(rows, TODAY, 'm1')).toEqual({
      hasLive: true,
      openEnded: false,
      latestEnd: '2027-01-31',
    })
    expect(summariseLiveAssignments(rows, TODAY, 'i1')).toEqual({
      hasLive: true,
      openEnded: false,
      latestEnd: '2026-12-20',
    })
    expect(summariseLiveAssignments([], TODAY)).toEqual({
      hasLive: false,
      openEnded: false,
      latestEnd: null,
    })
  })

  it('closes only when nothing is live and keeps an open-ended survivor open', () => {
    expect(
      endMembershipWindow({
        existingFrom: '2026-08-01',
        live: { hasLive: false, openEnded: false, latestEnd: null },
        today: TODAY,
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: TODAY })

    expect(
      endMembershipWindow({
        existingFrom: '2026-08-01',
        live: { hasLive: true, openEnded: false, latestEnd: '2027-01-31' },
        today: TODAY,
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: '2027-01-31' })

    expect(
      endMembershipWindow({
        existingFrom: '2026-08-01',
        live: { hasLive: true, openEnded: true, latestEnd: null },
        today: TODAY,
      }),
    ).toEqual({ effectiveFrom: '2026-08-01', effectiveTo: null })
  })

  it('surfaces a membership failure before the assignment is closed', () => {
    const end = STUDENT_ACCESS_ACTION.slice(
      STUDENT_ACCESS_ACTION.indexOf('export async function endAssignment'),
    )
    expect(end).toMatch(/summariseLiveAssignments\(/)
    expect(end).toMatch(/Could not close the org membership/)
    expect(end).toMatch(/const membershipError = await syncMembership\(/)
    expect(end).toMatch(
      /if \(membershipError\)\s*return failure\('Could not close the org membership'/,
    )
    // A live programme role is never narrowed by an assignment.
    expect(STUDENT_ACCESS_ACTION).toMatch(/liveProgrammeRole\(/)
    expect(STUDENT_ACCESS_ACTION).toContain('UNCONDITIONAL_ROLES')
  })

  it('recomputes the window from both assignment tables in the trigger', () => {
    expect(MIGRATION_0065).toMatch(
      /create or replace function app\.sync_student_membership_end\(\)/,
    )
    expect(MIGRATION_0065).toMatch(
      /from public\.mtp_students m[\s\S]*union all[\s\S]*from public\.internships i/,
    )
    expect(MIGRATION_0065).toMatch(/bool_or\(x\.ends_on is null\)/)
    expect(MIGRATION_0065).toMatch(
      /if coalesce\(v_live, 0\) = 0 then\s*v_end := current_date/,
    )
    // A programme/staff member is left untouched.
    expect(MIGRATION_0065).toMatch(
      /ur\.role_key in \([\s\S]*'postdoc', 'project_staff'[\s\S]*\) then\s*return new;/,
    )
  })
})

describe('tenure-based expiry for postdoc and project staff', () => {
  const empty = { mtp: [], internships: [] }

  it('ends access when the recorded tenure has passed', () => {
    for (const role of TENURE_BOUND_ROLES) {
      expect(
        resolveStudentAccess(
          { roles: [role], hasAnyGrant: true, tenureEnd: '2025-07-31' },
          empty,
          TODAY,
        ),
        role,
      ).toBe(false)
    }
  })

  it('keeps access on or before the tenure date, and when no date is recorded', () => {
    expect(
      resolveStudentAccess(
        { roles: ['postdoc'], hasAnyGrant: true, tenureEnd: TODAY },
        empty,
        TODAY,
      ),
    ).toBe(true)
    expect(
      resolveStudentAccess(
        { roles: ['project_staff'], hasAnyGrant: true, tenureEnd: '2027-01-31' },
        empty,
        TODAY,
      ),
    ).toBe(true)
    expect(
      resolveStudentAccess(
        { roles: ['postdoc'], hasAnyGrant: true, tenureEnd: null },
        empty,
        TODAY,
      ),
    ).toBe(true)
  })

  it('lets another live programme role outrank a lapsed tenure', () => {
    expect(
      resolveStudentAccess(
        { roles: ['postdoc', 'phd'], hasAnyGrant: true, tenureEnd: '2025-07-31' },
        empty,
        TODAY,
      ),
    ).toBe(true)
  })

  it('is mirrored by the database predicate', () => {
    expect(MIGRATION_0065).toMatch(
      /p\.tenure_end is not null[\s\S]*p\.tenure_end < current_date/,
    )
    expect(MIGRATION_0065).toMatch(/'postdoc', 'project_staff'/)
  })
})

describe('project staff map to the project member role, not generic staff', () => {
  it('maps the funding source and the recorded rank', () => {
    expect(
      projectMemberRoleForApplication({
        roleKey: 'project_staff',
        fundingSource: 'project_jrf_srf',
      }),
    ).toBe('jrf')
    expect(
      projectMemberRoleForApplication({
        roleKey: 'project_staff',
        fundingSource: 'project_jrf_srf',
        academicRank: 'Senior Research Fellow (SRF)',
      }),
    ).toBe('srf')
    expect(
      projectMemberRoleForApplication({
        roleKey: 'project_staff',
        fundingSource: 'institute_project_staff',
      }),
    ).toBe('ra')
    // Unknown project-staff appointments keep the column's default.
    expect(
      projectMemberRoleForApplication({
        roleKey: 'project_staff',
        fundingSource: 'other',
      }),
    ).toBe('staff')
    // A scholar on a project is not project staff.
    expect(
      projectMemberRoleForApplication({
        roleKey: 'phd',
        fundingSource: 'project_jrf_srf',
      }),
    ).toBe('staff')
  })

  it('keeps the org membership type project_staff, not staff', () => {
    expect(orgMemberTypeForRole('project_staff')).toBe('project_staff')
    expect(orgMemberTypeForRole('office')).toBe('staff')
    expect(ONBOARDING_ADMIN_ACTION).toMatch(
      /member_role: projectMemberRoleForApplication\(/,
    )
    expect(ONBOARDING_ADMIN_ACTION).toMatch(
      /member_type: orgMemberTypeForRole\(row\.role_key\)/,
    )
  })
})

describe('office-created accounts and the export guard', () => {
  it('creates an org membership and rolls the account back when it fails', () => {
    expect(ACCOUNTS_ACTION).toMatch(/from\('org_memberships'\)\.insert/)
    expect(ACCOUNTS_ACTION).toMatch(/orgMemberTypeForRole\(role\)/)
    expect(ACCOUNTS_ACTION).toMatch(/membership could not be recorded/)
  })

  it('backfills the membership an older office-created account is missing', () => {
    expect(MIGRATION_0065).toMatch(/insert into public\.org_memberships/)
    expect(MIGRATION_0065).toMatch(
      /not exists \([\s\S]*from public\.org_memberships m[\s\S]*and m\.status = 'active'[\s\S]*\)/,
    )
    expect(MIGRATION_0065).toMatch(/'project_staff'[\s\S]*then 'project_staff'/)
  })

  it('audits and org-scopes the onboarding export', () => {
    expect(EXPORT_ROUTE).toContain(".eq('org_id', scope.orgId)")
    expect(EXPORT_ROUTE).toContain('auditExport(scope, {')
    expect(EXPORT_ROUTE).toContain("action: 'export.onboarding'")
    expect(EXPORT_ROUTE).not.toContain(".filter('org_id'")
  })

  it('carries the new column on the curated row type', () => {
    expectTypeOf<Tables<'onboarding_applications'>>().toHaveProperty(
      'guide_token_expires_at',
    )
    expectTypeOf<
      Tables<'onboarding_applications'>['guide_token_expires_at']
    >().toEqualTypeOf<string | null>()
  })
})
