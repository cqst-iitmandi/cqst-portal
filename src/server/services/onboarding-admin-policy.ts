import { isOfficeOnlyRole, roleLabel } from '@/lib/onboarding'
import { hasAnyRole, type RoleList } from '@/lib/rbac'
import type { OnboardingStatus, ProfileStatus } from '@/types/database'

/**
 * Pure predicates for onboarding, accounts and the public intake.
 *
 * Everything here is a decision rule, not a write: the actions, the console and
 * the unit tests read the same function, and none of them needs a session, a
 * Supabase client or the database. The database mirrors two of them in
 * `0056_onboarding_hardening.sql` (`app.guard_onboarding_columns()` uses the
 * transition matrix and the approval lease), so the app and Postgres cannot
 * drift apart without a failing test.
 *
 * Rules that stay in one place:
 *   - who may open/close the public form (0051);
 *   - which roles only exist with an assignment (0049);
 *   - whether a closed intake still blocks a step already in flight;
 *   - the OTP attempt budget;
 *   - the application state machine and the abandoned-application release;
 *   - the approval lease that stops two staffers deciding at once;
 *   - which profile columns an approval may touch on an existing account;
 *   - whether an external intern may get an account without an IIT address.
 */

// ── Public form switch (0051) ──────────────────────────────────────────────

/** Public registration is a platform setting, not a review decision. */
export const PUBLIC_ONBOARDING_TOGGLE_DENIAL =
  'Public registration is controlled by the platform administrator. Ask a super administrator to open or close the /join form.'

export function canTogglePublicOnboarding(roles: RoleList): boolean {
  return hasAnyRole(roles, ['super_admin'])
}

/**
 * Course-based and intern accounts only exist with a dated MTP or internship
 * (0049). Those records are created under Administration → Students, so an
 * approval from the application queue would produce an account with no access.
 * Existing approved rows are untouched: this guards new approvals only.
 */
export function legacyRoleApprovalDenial(roleKey: string): string | null {
  if (!isOfficeOnlyRole(roleKey)) return null

  return (
    `A ${roleLabel(roleKey)} account is created by the office under Administration → Students, ` +
    'together with an MTP or internship that dates the access. This application cannot be ' +
    'approved from the queue; record the assignment there instead.'
  )
}

// ── Closed intake vs work already in flight (H7) ───────────────────────────

export type PublicIntakeStep = 'submit' | 'verify' | 'resend' | 'guide_decision'

/**
 * `onboarding.enabled` exists to stop *new* applications. An applicant who
 * already holds a reference must still be able to verify, resend and have the
 * guide decide after the office closes the form at the end of an admission
 * window; otherwise the queue is frozen with no way to move a row.
 *
 * Only submission is gated. The action asks this function before it reads the
 * flag at all, so verify/resend/guide never depend on the switch.
 */
export function intakeClosedBlocks(step: PublicIntakeStep): boolean {
  return step === 'submit'
}

// ── OTP budget (H1) ────────────────────────────────────────────────────────

/** Mirrors the `5` in `public.register_onboarding_otp_attempt()`. */
export const MAX_ONBOARDING_OTP_ATTEMPTS = 5

export type OtpAttemptOutcome =
  | { kind: 'remaining'; remaining: number }
  | { kind: 'exhausted' }
  /**
   * The atomic counter matched no row: the application moved on, or a resend
   * replaced the code between the compare and the increment. No attempt was
   * charged, so the honest answer is "not correct" without a countdown.
   */
  | { kind: 'unchanged' }

/**
 * Reads the value returned by `register_onboarding_otp_attempt()`: the new
 * attempt count, or NULL when the guarded UPDATE matched nothing. The action
 * never computes the count itself — that read-modify-write was the parallel
 * guess bypass.
 */
export function otpAttemptOutcome(attempts: number | null): OtpAttemptOutcome {
  if (attempts === null || !Number.isFinite(attempts)) return { kind: 'unchanged' }
  const remaining = Math.max(MAX_ONBOARDING_OTP_ATTEMPTS - Math.trunc(attempts), 0)
  return remaining === 0 ? { kind: 'exhausted' } : { kind: 'remaining', remaining }
}

export function otpAttemptMessage(outcome: OtpAttemptOutcome): string {
  if (outcome.kind === 'exhausted') {
    return 'Too many incorrect codes. Request a new code.'
  }
  if (outcome.kind === 'unchanged') {
    return 'That code is not correct.'
  }
  const { remaining } = outcome
  return `That code is not correct. ${remaining} attempt${remaining === 1 ? '' : 's'} left before it is cancelled.`
}

// ── Guide invitation window (M3/M7) ────────────────────────────────────────

/**
 * How long an emailed guide link stays usable. The applicant's row may sit in
 * `guide_pending` for a while, but a forwarded mail must not be a permanent
 * read of the photograph and personal detail page. The office resend action
 * mints a fresh token, and a guide can decide from the portal after the link
 * expires, so the window never strands an application.
 */
export const GUIDE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** The expiry instant written with a new guide token. */
export function guideTokenExpiry(now: number = Date.now()): string {
  return new Date(now + GUIDE_TOKEN_TTL_MS).toISOString()
}

/**
 * Whether a token-bearing application may still be shown or decided. A null
 * expiry is refused: every current writer sets one, and an old row without it
 * was migrated to a fresh window by 0065.
 */
export function guideTokenOpen(input: {
  status: string
  guideApprovedAt: string | null
  expiresAt: string | null
  now: number
}): boolean {
  if (input.status !== 'guide_pending' || input.guideApprovedAt !== null) return false
  if (!input.expiresAt) return false
  const expiry = Date.parse(input.expiresAt)
  return Number.isFinite(expiry) && expiry > input.now
}

// ── Application state machine (M4) ─────────────────────────────────────────

/**
 * The documented forward transitions. A same-status update is not listed: it
 * is a note or flag edit and is allowed on its own. Anything else is a
 * falsified record and is refused by the database guard as well.
 */
export const ONBOARDING_TRANSITIONS: Readonly<
  Record<OnboardingStatus, readonly OnboardingStatus[]>
> = {
  draft: ['email_verification', 'withdrawn', 'expired'],
  email_verification: [
    'guide_pending',
    'office_review',
    'rejected',
    'withdrawn',
    'expired',
  ],
  guide_pending: ['office_review', 'rejected', 'withdrawn', 'expired'],
  office_review: ['approved', 'rejected', 'withdrawn', 'expired'],
  approved: [],
  rejected: [],
  withdrawn: [],
  expired: [],
}

export function onboardingTransitionAllowed(
  from: OnboardingStatus,
  to: OnboardingStatus,
): boolean {
  if (from === to) return true
  return (ONBOARDING_TRANSITIONS[from] ?? []).includes(to)
}

/** Statuses the unique institute-email index excludes (0033/0056). */
export const RELEASED_ONBOARDING_STATUSES = [
  'withdrawn',
  'rejected',
  'expired',
] as const satisfies readonly OnboardingStatus[]

/** A released row no longer holds the institute email. */
export function isReleasedOnboardingStatus(status: string): boolean {
  return (RELEASED_ONBOARDING_STATUSES as readonly string[]).includes(status)
}

/** A live row is the one that blocks a second application for the address. */
export function isLiveOnboardingStatus(status: string): boolean {
  return !isReleasedOnboardingStatus(status)
}

/** Statuses a decision (approve/reject/guide) can still act on. */
export const DECISIONABLE_ONBOARDING_STATUSES = [
  'email_verification',
  'guide_pending',
  'office_review',
] as const satisfies readonly OnboardingStatus[]

/**
 * An unverified application is a dropped tab, not a second application. When
 * the same institute email submits again, the older row is released (`expired`)
 * so the unique index admits the new one. A row that has passed verification
 * belongs to a real person and is never released behind their back.
 */
export function abandonedReleaseAllowed(input: {
  status: OnboardingStatus
  emailVerifiedAt: string | null
}): boolean {
  return input.status === 'email_verification' && input.emailVerifiedAt === null
}

export const ABANDONED_RELEASE_NOTE =
  'Released automatically: a newer application from the same institute email replaced this unverified submission.'

// ── Approval lease (H3/M11) ────────────────────────────────────────────────

/** The claim window the actions use; a stale claim is reclaimable. */
export const APPROVAL_LEASE_MS = 15 * 60 * 1000

export type DecisionLease = { allowed: true } | { allowed: false; reason: string }

/**
 * Whether this actor may write a decision now, honouring the lease another
 * staffer may hold. The approve action takes the lease with an atomic UPDATE;
 * reject reads it here first and then writes with the same predicate, so a
 * reject can never land between an approval's claim and its final update and
 * leave a live account attached to a rejected application.
 */
export function decisionLease(input: {
  status: OnboardingStatus
  officeDecision: string | null
  claimAt: string | null
  claimBy: string | null
  actorId: string
  now: number
}): DecisionLease {
  if (input.officeDecision !== null) {
    return { allowed: false, reason: 'This application already has an office decision.' }
  }
  if (!(DECISIONABLE_ONBOARDING_STATUSES as readonly string[]).includes(input.status)) {
    return { allowed: false, reason: 'This application has already been closed.' }
  }

  if (input.claimAt && input.claimBy && input.claimBy !== input.actorId) {
    const claimedAt = Date.parse(input.claimAt)
    if (Number.isFinite(claimedAt) && claimedAt > input.now - APPROVAL_LEASE_MS) {
      return {
        allowed: false,
        reason:
          'Another staff member is approving this application right now. Wait a minute and reload.',
      }
    }
  }

  return { allowed: true }
}

// ── Approval on an existing account (H4) ───────────────────────────────────

/**
 * Descriptive columns an approval may still fill on an existing profile.
 *
 * Everything outside this list is authority, identity or org plane: `status`,
 * `email`, `full_name`, `personal_email`, `org_id`, `affiliation`/
 * `affiliation_other`, `group_id`, `group_admin`, `joined_on`, `tenure_end`,
 * encrypted contact data and the avatar. The approval never upserts a full row
 * over an account that already exists; it writes only these fields, so an
 * existing membership, role set and status survive untouched.
 */
export const SAFE_PROFILE_UPDATE_FIELDS = [
  'role_title',
  'department',
  'roll_number',
  'employee_id',
  'academic_rank',
  'group_code',
  'linux_username',
  'ssh_public_key',
  'compute_tier',
  'tools',
  'lab_desk',
  'prior_institution',
  'highest_degree',
  'orcid',
  'google_scholar',
  'software_other',
  'funding_source',
  'photo_path',
  'id_card_path',
  'avatar_path',
] as const

export type SafeProfileUpdateField = (typeof SAFE_PROFILE_UPDATE_FIELDS)[number]

/**
 * A collision with a live account is a stop condition, not a merge: the
 * applicant's declaration must not rewrite someone else's working account.
 * An existing profile without a live role (a blocked or role-less account) may
 * receive the safe fields and the new grant.
 */
export function existingProfileBlockReason(input: {
  email: string
  status: ProfileStatus
  liveRoleCount: number
}): string | null {
  if (input.liveRoleCount > 0) {
    return (
      `${input.email} already belongs to an account with a live role. This application was not ` +
      'merged into it. Resolve the collision in Accounts first, then decide the application again.'
    )
  }
  return null
}

/** Copies only the safe columns that the application actually supplies. */
export function pickSafeProfileFields(
  row: Partial<Record<SafeProfileUpdateField, unknown>>,
): Partial<Record<SafeProfileUpdateField, unknown>> {
  const picked: Partial<Record<SafeProfileUpdateField, unknown>> = {}
  for (const field of SAFE_PROFILE_UPDATE_FIELDS) {
    const value = row[field]
    if (value !== undefined && value !== null) picked[field] = value
  }
  return picked
}

// ── External intern identity (H5) ──────────────────────────────────────────

/**
 * The centres' own domains. A profile created from one of these can be made by
 * any account action; any other address is an *external* identity and exists
 * only with the internship that dates it.
 */
export function isInstituteEmail(email: string, domains: readonly string[]): boolean {
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) return false
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
  return domains.some((allowed) => allowed.trim().toLowerCase() === domain)
}

/**
 * An external intern may hold a portal account on a non-IIT address, but only
 * through the office console and only with the internship that ends the access.
 * The name and the home institution are required because there is no institute
 * record to derive them from, and the account never gets a mailbox.
 */
export function externalInternAccountProblem(input: {
  kind: 'external' | 'internal'
  email: string
  fullName?: string
  institution?: string
}): string | null {
  if (input.kind !== 'external') {
    return (
      'No active CQST account uses that email. An internal internship needs an existing student ' +
      'account; choose “External” for a visitor from another institution.'
    )
  }
  if (!input.email.includes('@')) {
    return 'Enter the intern’s email address.'
  }
  const name = input.fullName?.trim() ?? ''
  if (name.length < 2) {
    return (
      'Enter the intern’s full name. An external address has no institute record, so the account ' +
      'cannot be created from the email alone.'
    )
  }
  const institution = input.institution?.trim() ?? ''
  if (institution.length < 2) {
    return 'Record the intern’s institution or organisation before creating the account.'
  }
  return null
}
