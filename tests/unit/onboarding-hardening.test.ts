import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ABANDONED_RELEASE_NOTE,
  APPROVAL_LEASE_MS,
  MAX_ONBOARDING_OTP_ATTEMPTS,
  ONBOARDING_TRANSITIONS,
  RELEASED_ONBOARDING_STATUSES,
  SAFE_PROFILE_UPDATE_FIELDS,
  abandonedReleaseAllowed,
  decisionLease,
  existingProfileBlockReason,
  externalInternAccountProblem,
  intakeClosedBlocks,
  isInstituteEmail,
  isReleasedOnboardingStatus,
  onboardingTransitionAllowed,
  otpAttemptMessage,
  otpAttemptOutcome,
  pickSafeProfileFields,
} from '@/server/services/onboarding-admin-policy'
import type { OnboardingStatus } from '@/types/database'

/**
 * P0 onboarding hardening (audit 04 H1/H2/H3/H4/H5/H7/M4).
 *
 * The concurrency guarantees themselves live in Postgres; these tests pin the
 * rules the actions derive from them and assert the SQL/action invariants that
 * would silently regress (a read-modify-write counter, a full profile upsert,
 * a closed-form gate on the public form). The emailed-code step is gone — the
 * institute domain is the verification — but the counter remains for the rows
 * the old flow left behind. The database integration suite is
 * `tests/rls/rls-suite.mjs`.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const MIGRATION_0056 = repoFile('supabase/migrations/0056_onboarding_hardening.sql')
const MIGRATION_0033 = repoFile('supabase/migrations/0033_onboarding_and_committees.sql')
const ONBOARDING_ACTION = repoFile('src/server/actions/onboarding.ts')
const ONBOARDING_ADMIN_ACTION = repoFile('src/server/actions/onboarding-admin.ts')
const STUDENT_ACCESS_ACTION = repoFile('src/server/actions/student-access.ts')

describe('the legacy OTP counter cannot be bypassed by parallel guesses', () => {
  /**
   * Models the single-statement UPDATE in
   * `public.register_onboarding_otp_attempt()`: a row lock serialises the
   * guesses, the predicate is re-checked on the locked tuple, and the fifth
   * failure clears the hash. The caller passes the hash it just compared, so a
   * resend that replaced the code makes the update match nothing. The old
   * read-modify-write path let every parallel guess read `0` and write `1`,
   * which is what this shape prevents.
   */
  function registerFailure(
    row: { attempts: number; hash: string | null },
    comparedHash: string,
  ): number | null {
    if (row.hash === null || row.hash !== comparedHash) return null
    if (row.attempts >= MAX_ONBOARDING_OTP_ATTEMPTS) return null
    row.attempts += 1
    if (row.attempts >= MAX_ONBOARDING_OTP_ATTEMPTS) row.hash = null
    return row.attempts
  }

  it('consumes exactly one attempt per parallel wrong guess', () => {
    const row = { attempts: 0, hash: 'stored-hash' }
    const results = Array.from({ length: 5 }, () => registerFailure(row, 'stored-hash'))

    expect(results).toEqual([1, 2, 3, 4, 5])
    expect(row.attempts).toBe(MAX_ONBOARDING_OTP_ATTEMPTS)
    expect(row.hash).toBeNull()
  })

  it('refuses a sixth guess once the hash has been cleared', () => {
    const row = { attempts: 0, hash: 'stored-hash' }
    for (let index = 0; index < 6; index += 1) registerFailure(row, 'stored-hash')

    expect(row.attempts).toBe(5)
    expect(registerFailure(row, 'stored-hash')).toBeNull()
    // ... and the real code cannot be verified either: the applicant resends.
    expect(row.hash).toBeNull()
  })

  it('does not charge an attempt to a code a resend replaced', () => {
    const row = { attempts: 0, hash: 'new-hash' }
    expect(registerFailure(row, 'old-hash')).toBeNull()
    expect(row.attempts).toBe(0)
  })

  it('maps the returned count to the remaining-attempts message', () => {
    expect(otpAttemptOutcome(null)).toEqual({ kind: 'unchanged' })
    expect(otpAttemptOutcome(0)).toEqual({ kind: 'remaining', remaining: 5 })
    expect(otpAttemptOutcome(4)).toEqual({ kind: 'remaining', remaining: 1 })
    expect(otpAttemptOutcome(5)).toEqual({ kind: 'exhausted' })
    expect(otpAttemptOutcome(9)).toEqual({ kind: 'exhausted' })

    expect(otpAttemptMessage({ kind: 'remaining', remaining: 1 })).toMatch(
      /1 attempt left/,
    )
    expect(otpAttemptMessage({ kind: 'remaining', remaining: 4 })).toMatch(
      /4 attempts left/,
    )
    expect(otpAttemptMessage({ kind: 'exhausted' })).toMatch(/Request a new code/)
    expect(otpAttemptMessage({ kind: 'unchanged' })).toMatch(/not correct/)
  })

  it('keeps the increment and the exhaustion clear in one SQL statement', () => {
    expect(MIGRATION_0056).toMatch(
      /set email_otp_attempts\s*=\s*a\.email_otp_attempts\s*\+\s*1/,
    )
    expect(MIGRATION_0056).toMatch(/returning a\.email_otp_attempts/)
    expect(MIGRATION_0056).toMatch(/and a\.email_otp_hash\s*=\s*p_hash/)
    expect(MIGRATION_0056).toMatch(/and a\.email_otp_attempts\s*<\s*5/)
  })
})

describe('the public intake verifies the institute domain, not a code', () => {
  /**
   * The applicant must hold an @iitmandi.ac.in or @students.iitmandi.ac.in
   * address, so the address is the verification. The emailed-code step and its
   * resend are gone; the columns and the SQL counter stay for older rows only.
   */
  it('marks the application verified and routes it in one submit', () => {
    expect(ONBOARDING_ACTION).toMatch(/email_verified_at: new Date\(\)\.toISOString\(\)/)
    expect(ONBOARDING_ACTION).toMatch(/'guide_pending'/)
    expect(ONBOARDING_ACTION).toMatch(/'office_review'/)
    expect(ONBOARDING_ACTION).not.toMatch(/sendOtpEmail/)
    expect(ONBOARDING_ACTION).not.toMatch(/email_otp_hash/)
    expect(ONBOARDING_ACTION).not.toMatch(/verifyOnboardingEmailAction/)
    expect(ONBOARDING_ACTION).not.toMatch(/resendOnboardingOtpAction/)
    expect(ONBOARDING_ACTION).not.toMatch(/'onboarding\.verify\.ip'/)
    expect(ONBOARDING_ACTION).not.toMatch(/'onboarding\.resend\.ip'/)
    expect(ONBOARDING_ACTION).not.toMatch(/register_onboarding_otp_attempt/)
  })

  it('keeps the IIT Mandi institute domains (including project staff) as the accepted addresses', () => {
    expect(ONBOARDING_ACTION).toMatch(
      /@\(\?:iitmandi\\\.ac\\\.in\|students\\\.iitmandi\\\.ac\\\.in\|projects\\\.iitmandi\\\.ac\\\.in\)\$/,
    )
  })

  it('serves no verification page of its own', () => {
    const page = repoFile('src/app/join/verify/page.tsx')
    expect(page).toContain("redirect('/join')")
    expect(page).not.toContain('VerifyEmailForm')
  })
})

describe('abandoned applications release the institute email', () => {
  it('releases only an unverified application', () => {
    expect(
      abandonedReleaseAllowed({ status: 'email_verification', emailVerifiedAt: null }),
    ).toBe(true)
    expect(
      abandonedReleaseAllowed({
        status: 'guide_pending',
        emailVerifiedAt: '2026-12-01T00:00:00Z',
      }),
    ).toBe(false)
    expect(
      abandonedReleaseAllowed({
        status: 'email_verification',
        emailVerifiedAt: '2026-12-01T00:00:00Z',
      }),
    ).toBe(false)
    expect(
      abandonedReleaseAllowed({ status: 'office_review', emailVerifiedAt: null }),
    ).toBe(false)
    expect(abandonedReleaseAllowed({ status: 'approved', emailVerifiedAt: null })).toBe(
      false,
    )
  })

  it('matches the statuses the unique email index excludes', () => {
    expect([...RELEASED_ONBOARDING_STATUSES]).toEqual([
      'withdrawn',
      'rejected',
      'expired',
    ])
    for (const status of RELEASED_ONBOARDING_STATUSES) {
      expect(isReleasedOnboardingStatus(status)).toBe(true)
    }
    for (const status of [
      'draft',
      'email_verification',
      'guide_pending',
      'office_review',
      'approved',
    ]) {
      expect(isReleasedOnboardingStatus(status)).toBe(false)
    }
    // 0033 is the authority for the partial unique index; 0056 must keep the
    // same three values or a released row would still block the address.
    expect(MIGRATION_0033).toMatch(
      /where status not in \('withdrawn', 'rejected', 'expired'\)/,
    )
  })

  it('documents the cleanup path and keeps the row', () => {
    expect(MIGRATION_0056).toMatch(
      /create or replace function public\.expire_abandoned_onboarding/,
    )
    expect(MIGRATION_0056).toMatch(/set status = 'expired'/)
    // The release clears the pending verification material but deletes nothing.
    expect(MIGRATION_0056).toMatch(/guide_token = null/)
    expect(MIGRATION_0056).not.toMatch(/delete from public\.onboarding_applications/)
    expect(ABANDONED_RELEASE_NOTE).toMatch(/newer application/i)
  })

  it('releases a duplicate submission in the submit action instead of erroring', () => {
    expect(ONBOARDING_ACTION).toMatch(/releaseAbandonedApplication/)
    expect(ONBOARDING_ACTION).toMatch(/insertError\?\.code === '23505'/)
  })

  it('offers the office a release and a bulk expire path', () => {
    expect(ONBOARDING_ADMIN_ACTION).toMatch(
      /export async function releaseOnboardingApplication/,
    )
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/expireAbandonedApplicationsAction/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/action: 'onboarding\.withdraw'/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/action: 'onboarding\.expire'/)
  })
})

describe('approval and rejection share one lease and cannot leave a live account', () => {
  const actor = '11111111-1111-1111-1111-111111111111'
  const other = '22222222-2222-2222-2222-222222222222'
  const now = Date.parse('2026-12-13T10:00:00Z')

  function lease(overrides: Partial<Parameters<typeof decisionLease>[0]> = {}) {
    return decisionLease({
      status: 'office_review',
      officeDecision: null,
      claimAt: null,
      claimBy: null,
      actorId: actor,
      now,
      ...overrides,
    })
  }

  it('refuses a decision while another staffer holds a fresh claim', () => {
    const result = lease({
      claimAt: new Date(now - 60_000).toISOString(),
      claimBy: other,
    })
    expect(result.allowed).toBe(false)
    if (!result.allowed) expect(result.reason).toMatch(/Another staff member/)
  })

  it('lets the lease holder and a stale claim through', () => {
    expect(
      lease({ claimAt: new Date(now - 60_000).toISOString(), claimBy: actor }).allowed,
    ).toBe(true)
    expect(
      lease({
        claimAt: new Date(now - APPROVAL_LEASE_MS - 1_000).toISOString(),
        claimBy: other,
      }).allowed,
    ).toBe(true)
  })

  it('refuses a decided or closed application', () => {
    expect(lease({ officeDecision: 'approved' }).allowed).toBe(false)
    expect(lease({ status: 'approved' }).allowed).toBe(false)
    expect(lease({ status: 'withdrawn' }).allowed).toBe(false)
  })

  it('checks the row count and compensates when the decision loses the race', () => {
    // A rejected/decided application in the meantime must roll the account work
    // back rather than leave it live.
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/decided\.length !== 1/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/approval_claim_by', gate\.session\.id/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/if \(!approved\) await compensate\(\)/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/deleteUser\(userId\)/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/grantInserted/)
    // An existing account also gets its org membership and safe fields back.
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/membershipInsertedId/)
  })

  it('takes the same lease for rejection', () => {
    const rejectBlock = ONBOARDING_ADMIN_ACTION.slice(
      ONBOARDING_ADMIN_ACTION.indexOf(
        'export async function rejectOnboardingApplication',
      ),
    )
    expect(rejectBlock).toMatch(/decisionLease\(/)
    expect(rejectBlock).toMatch(/rejected\.length !== 1/)
    expect(rejectBlock).toMatch(/approval_claim_at\.is\.null,approval_claim_at\.lt/)
  })

  it('never upserts a profile over an existing account', () => {
    expect(ONBOARDING_ADMIN_ACTION).not.toMatch(/\.upsert\(profileRow/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/existingProfileBlockReason/)
    expect(ONBOARDING_ADMIN_ACTION).toMatch(
      /\.insert\(profileRow as TablesInsert<'profiles'>\)/,
    )
    expect(ONBOARDING_ADMIN_ACTION).toMatch(/pickSafeProfileFields\(profileRow\)/)
  })

  it('stops on a live-role collision but allows a role-less account', () => {
    expect(
      existingProfileBlockReason({
        email: 's26001@students.iitmandi.ac.in',
        status: 'active',
        liveRoleCount: 2,
      }),
    ).toMatch(/live role/)
    expect(
      existingProfileBlockReason({
        email: 's26001@students.iitmandi.ac.in',
        status: 'blocked',
        liveRoleCount: 0,
      }),
    ).toBeNull()
  })

  it('writes only descriptive profile fields on an existing account', () => {
    const forbidden = [
      'status',
      'email',
      'full_name',
      'personal_email',
      'org_id',
      'affiliation',
      'affiliation_other',
      'group_id',
      'group_admin',
      'joined_on',
      'tenure_end',
      'phone_enc',
      'address_enc',
      'emergency_contact_enc',
      'consent_at',
    ]
    for (const field of forbidden) {
      expect(SAFE_PROFILE_UPDATE_FIELDS as readonly string[]).not.toContain(field)
    }
    expect(SAFE_PROFILE_UPDATE_FIELDS as readonly string[]).toContain('role_title')

    const input: Record<string, unknown> = {
      role_title: 'PhD Scholar',
      department: 'CQST',
      status: 'blocked',
      org_id: 'org-1',
      full_name: 'Do Not Touch',
      linux_username: null,
    }
    expect(pickSafeProfileFields(input)).toEqual({
      role_title: 'PhD Scholar',
      department: 'CQST',
    })
  })
})

describe('external interns may hold a non-IIT account', () => {
  it('allows an external intern with a name and an institution', () => {
    expect(
      externalInternAccountProblem({
        kind: 'external',
        email: 'visitor@other-university.edu',
        fullName: 'Asha Rao',
        institution: 'Other University',
      }),
    ).toBeNull()
  })

  it('requires the facts an institute record would have supplied', () => {
    expect(
      externalInternAccountProblem({
        kind: 'external',
        email: 'visitor@other-university.edu',
        institution: 'Other University',
      }),
    ).toMatch(/full name/i)
    expect(
      externalInternAccountProblem({
        kind: 'external',
        email: 'visitor@other-university.edu',
        fullName: 'Asha Rao',
      }),
    ).toMatch(/institution/i)
  })

  it('never opens the path for an internal internship', () => {
    expect(
      externalInternAccountProblem({
        kind: 'internal',
        email: 'visitor@other-university.edu',
        fullName: 'Asha Rao',
        institution: 'Other University',
      }),
    ).toMatch(/internal internship/i)
  })

  it('distinguishes institute addresses from external ones', () => {
    const domains = ['iitmandi.ac.in', 'students.iitmandi.ac.in']
    expect(isInstituteEmail('s26001@students.iitmandi.ac.in', domains)).toBe(true)
    expect(isInstituteEmail('name@IITMandi.AC.IN', domains)).toBe(true)
    expect(isInstituteEmail('visitor@other-university.edu', domains)).toBe(false)
    expect(isInstituteEmail('not-an-address', domains)).toBe(false)
  })

  it('creates the intern identity inside the student-access action', () => {
    expect(STUDENT_ACCESS_ACTION).toMatch(/externalInternAccountProblem/)
    // The old message pointed at a flow that refused the address; it is gone.
    expect(STUDENT_ACCESS_ACTION).not.toMatch(
      /Create the account first under Administration → New account with the intern role/,
    )
    expect(STUDENT_ACCESS_ACTION).toMatch(/auth\.admin\.createUser/)
  })
})

describe('closing the public form only stops new submissions', () => {
  it('gates submission and nothing already in flight', () => {
    expect(intakeClosedBlocks('submit')).toBe(true)
    expect(intakeClosedBlocks('verify')).toBe(false)
    expect(intakeClosedBlocks('resend')).toBe(false)
    expect(intakeClosedBlocks('guide_decision')).toBe(false)
  })

  it('reads the feature flag for submission only', () => {
    // Exactly one call site, inside `intakeRefuses()`; the declaration is not a
    // call, so match the awaited form.
    const calls = ONBOARDING_ACTION.match(/return onboardingClosed\(\)/g) ?? []
    expect(calls).toHaveLength(1)
    expect(ONBOARDING_ACTION).toMatch(/intakeRefuses\('submit'\)/)
    expect(ONBOARDING_ACTION).not.toMatch(/intakeRefuses\('verify'\)/)
    expect(ONBOARDING_ACTION).not.toMatch(/intakeRefuses\('resend'\)/)
    expect(ONBOARDING_ACTION).not.toMatch(/intakeRefuses\('guide_decision'\)/)
  })
})

describe('onboarding state machine', () => {
  it('allows the documented forward transitions', () => {
    const allowed: Array<[OnboardingStatus, OnboardingStatus]> = [
      ['draft', 'email_verification'],
      ['email_verification', 'guide_pending'],
      ['email_verification', 'office_review'],
      ['email_verification', 'rejected'],
      ['guide_pending', 'office_review'],
      ['guide_pending', 'rejected'],
      ['office_review', 'approved'],
      ['office_review', 'rejected'],
      ['draft', 'withdrawn'],
      ['email_verification', 'expired'],
      ['guide_pending', 'withdrawn'],
      ['office_review', 'expired'],
    ]
    for (const [from, to] of allowed) {
      expect(onboardingTransitionAllowed(from, to), `${from} -> ${to}`).toBe(true)
    }
  })

  it('refuses skipped stages and resurrection', () => {
    expect(onboardingTransitionAllowed('email_verification', 'approved')).toBe(false)
    expect(onboardingTransitionAllowed('guide_pending', 'approved')).toBe(false)
    expect(onboardingTransitionAllowed('office_review', 'guide_pending')).toBe(false)
    for (const closed of ['approved', 'rejected', 'withdrawn', 'expired'] as const) {
      expect(ONBOARDING_TRANSITIONS[closed]).toHaveLength(0)
      expect(onboardingTransitionAllowed(closed, 'office_review')).toBe(false)
    }
    // A same-status update is a note edit, not a transition.
    expect(onboardingTransitionAllowed('office_review', 'office_review')).toBe(true)
  })

  it('is mirrored by the database guard', () => {
    expect(MIGRATION_0056).toMatch(
      /create or replace function app\.guard_onboarding_columns/,
    )
    expect(MIGRATION_0056).toMatch(
      /old\.status = 'office_review'[\s\S]*'approved', 'rejected', 'withdrawn', 'expired'/,
    )
    expect(MIGRATION_0056).toMatch(
      /old\.status = 'email_verification'[\s\S]*'guide_pending', 'office_review', 'rejected', 'withdrawn', 'expired'/,
    )
    // Approval cannot be faked without the account the action creates.
    expect(MIGRATION_0056).toMatch(
      /new\.status = 'approved'[\s\S]*new\.created_user_id is null/,
    )
    // The identity and verification columns are frozen for authenticated writes.
    expect(MIGRATION_0056).toMatch(
      /new\.institute_email is distinct from old\.institute_email/,
    )
    expect(MIGRATION_0056).toMatch(
      /new\.guide_approved_at is distinct from old\.guide_approved_at/,
    )
    expect(MIGRATION_0056).toMatch(
      /new\.created_user_id is distinct from old\.created_user_id/,
    )
    // ... while a service-role write (no JWT subject) is untouched.
    expect(MIGRATION_0056).toMatch(/if v_uid is null then\s*return new;/)
  })
})
