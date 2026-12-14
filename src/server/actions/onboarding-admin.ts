'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canCreateRole } from '@/components/admin/permissions'
import { affiliationText } from '@/components/onboarding/admin-copy'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import {
  isFacultyRole,
  needsLinuxAccount,
  orgMemberTypeForRole,
  projectMemberRoleForApplication,
  roleLabel,
} from '@/lib/onboarding'
import { isPrivileged, isRoleKey } from '@/lib/rbac'
import { encryptField } from '@/lib/secure-fields'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { canManageOrg } from '@/server/auth/authority'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'
import { getEmailProvider } from '@/server/email'
import { normalizeActionLink } from '@/server/email/action-link'
import { brandedEmail } from '@/server/email/brand'
import { portalAccessText } from '@/server/email/access-hint'
import { loadOnboardingApplication } from '@/server/queries/onboarding'
import { generateTemporaryPassword } from '@/server/services/temp-password'
import {
  canTogglePublicOnboarding,
  decisionLease,
  existingProfileBlockReason,
  isReleasedOnboardingStatus,
  legacyRoleApprovalDenial,
  pickSafeProfileFields,
  PUBLIC_ONBOARDING_TOGGLE_DENIAL,
  APPROVAL_LEASE_MS,
} from '@/server/services/onboarding-admin-policy'
import { writeAuditRow, type AuditClient } from '@/server/services/audit-writer'
import {
  orgIdFilterFor,
  sessionMayAdministerOrg,
  withOrgId,
} from '@/server/services/org-scope'
import {
  buildProvisioningScript,
  validateLinuxUsername,
  validateSshPublicKey,
} from '@/server/services/provisioning'
import type {
  Json,
  OnboardingApplicationRow,
  ProfileRow,
  ProfileStatus,
  TablesInsert,
} from '@/types/database'
import { actionEmailOrg, actionSubjectTag } from './email-org'

/**
 * Office decisions on the public onboarding intake.
 *
 * Approval is the one place where a public submission becomes an authenticated
 * member, so it writes several tables that no single RLS policy can express
 * (a new profile, its grant, guide linkage, project membership, provisioning).
 * The actor is asserted here first, then the service-role client performs the
 * checked writes. Postgres remains the authority for what the resulting rows
 * allow afterwards.
 */

export type OnboardingActionResult =
  { ok: true; message: string } | { ok: false; message: string }

const UUID = z.uuid('Choose a valid application.')
const approveSchema = z.object({
  applicationId: UUID,
  note: z.string().trim().max(2000, 'Keep the note under 2000 characters.').optional(),
})
const rejectSchema = z.object({
  applicationId: UUID,
  note: z
    .string()
    .trim()
    .min(10, 'Give a reason of at least 10 characters.')
    .max(2000, 'Keep the reason under 2000 characters.'),
})
const toggleSchema = z.object({ enabled: z.boolean() })
const removeSchema = z.object({ applicationId: UUID })
const releaseSchema = z.object({
  applicationId: UUID,
  note: z
    .string()
    .trim()
    .min(10, 'Give a reason of at least 10 characters.')
    .max(2000, 'Keep the reason under 2000 characters.'),
})
const expireSchema = z.object({
  olderThanDays: z.coerce.number().int().min(1).max(3650).optional(),
})

type AdminGate = { ok: true; session: SessionUser } | { ok: false; message: string }

/** True when this actor may read or decide the application's org (0060). */
function mayDecideApplication(session: SessionUser, rowOrgId: string | null): boolean {
  // `sessionMayAdministerOrg` carries the seat rule, the platform super_admin
  // exemption and the pre-0045 legacy bridge in one place.
  return sessionMayAdministerOrg(session, rowOrgId)
}

/** The org predicate for the service-role application read; `undefined` = all. */
function onboardingOrgFilter(session: SessionUser): string[] | undefined {
  return orgIdFilterFor(session)
}

const OTHER_ORG_DENIAL =
  'That application belongs to another organisation. Ask its office to decide it.'

/**
 * Append the office decision to the audit ledger.
 *
 * 0060 revoked direct `authenticated` inserts and shipped `public.write_audit`,
 * so the row goes through the RPC. Only an absent RPC (a pre-0060 database)
 * falls back to the legacy insert inside `writeAuditRow`.
 */
async function writeOnboardingAudit(
  actor: SessionUser,
  input: {
    action: string
    entityId: string | null
    entityType?: string
    before?: Json
    after: Json
    orgId?: string | null
  },
): Promise<void> {
  const user = (await createClient()) as unknown as AuditClient
  const admin = createAdminClient() as unknown as AuditClient

  const ok = await writeAuditRow(
    {
      actorId: actor.id,
      actorRole: actor.primaryRole,
      action: input.action,
      entityType: input.entityType ?? 'onboarding_application',
      entityId: input.entityId,
      before: input.before,
      after: input.after,
      orgId: input.orgId,
    },
    { user, admin },
  )

  if (!ok) console.error(`onboarding audit write failed: ${input.action}`)
}

/** Mirrors `hasRequiredAal` in accounts.ts: privileged roles need aal2. */
async function hasRequiredAal(session: SessionUser): Promise<boolean> {
  if (session.mfaRequired !== undefined) {
    return !(session.mfaRequired && session.aal !== 'aal2')
  }
  if (!isPrivileged(session.roles)) return true

  const supabase = await createClient()
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  return data?.currentLevel === 'aal2'
}

async function requireOnboardingStaff(
  options: { superAdminOnly?: boolean } = {},
): Promise<AdminGate> {
  const session = await requirePageAccess('/admin/onboarding')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  // Seat authority, not rank: once an org has a live seat the legacy global
  // grant stops administering it (`0045` §4). A platform super_admin stays
  // outside the org plane. `canManageOrg()` reads the same session flags as
  // `app.can_manage_org()`; the old local branch required `orgId === null`,
  // which never happens for a normal account (audit 04 M5).
  if (!canManageOrg(session)) {
    return {
      ok: false,
      message: 'Only the office, the chair or an administrator may decide applications.',
    }
  }

  if (options.superAdminOnly && !session.roles.includes('super_admin')) {
    return { ok: false, message: 'Only a super administrator may delete an application.' }
  }

  if (!(await hasRequiredAal(session))) {
    return {
      ok: false,
      message:
        'Complete two-factor authentication (AAL2) before deciding an application.',
    }
  }

  return { ok: true, session }
}

function todayISO(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function applicationRef(row: OnboardingApplicationRow): string {
  return row.ref ?? row.id.slice(0, 8)
}

/** A name in a subject header must not carry line breaks. */
function subjectSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function revalidate(id?: string) {
  revalidatePath('/admin/onboarding')
  if (id) revalidatePath(`/admin/onboarding/${id}`)
}

function stepError(error: { message?: string } | null, label: string): string | null {
  return error ? `${label}: ${error.message ?? 'unknown error'}` : null
}

/** `profiles.gender` predates the onboarding `non_binary` option. */
function profileGender(value: OnboardingApplicationRow['gender']): string | null {
  if (value === 'non_binary') return 'other'
  return value
}

/**
 * A guide, co-guide or TA guide must be a live professor. The responsibility
 * chair account is chair-only (0021) and must not guide; the chairperson uses
 * a separate personal professor account for that.
 */
async function hasLiveProfRole(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
): Promise<boolean> {
  const { data } = await admin
    .from('user_roles')
    .select('expires_at')
    .eq('user_id', userId)
    .eq('role_key', 'prof')
    .maybeSingle()
  if (!data) return false
  return data.expires_at === null || Date.parse(data.expires_at) > Date.now()
}

function emergencyCiphertext(row: OnboardingApplicationRow): string | null {
  if (!row.emergency_name && !row.emergency_relation && !row.emergency_phone) return null
  return encryptField(
    JSON.stringify({
      name: row.emergency_name,
      relation: row.emergency_relation,
      phone: row.emergency_phone,
    }),
  )
}

const AVATAR_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/**
 * Copy the private onboarding photograph into the public avatars bucket.
 *
 * The application keeps `photo_path` (the record copy in `documents`); the
 * directory only ever sees `<uid>/avatar.<ext>` in the public bucket. The
 * service client is used so the download never depends on a storage policy.
 */
async function copyPhotoToAvatars(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  photoPath: string,
): Promise<{ path: string | null; warning: string | null }> {
  const extension = photoPath.split('.').pop()?.toLowerCase() ?? ''
  const contentType = AVATAR_MIME[extension]

  if (!contentType) {
    return {
      path: null,
      warning:
        'The photograph has an unsupported extension; no directory avatar was created.',
    }
  }

  try {
    const { data: file, error: downloadError } = await admin.storage
      .from('documents')
      .download(photoPath)

    if (downloadError || !file) {
      return {
        path: null,
        warning: 'The photograph could not be read, so no directory avatar was created.',
      }
    }

    const target = `${userId}/avatar.${extension}`
    const { error: uploadError } = await admin.storage
      .from('avatars')
      .upload(target, file, { contentType, upsert: true })

    if (uploadError) {
      return {
        path: null,
        warning: 'The directory avatar could not be uploaded.',
      }
    }

    return { path: target, warning: null }
  } catch {
    return { path: null, warning: 'The directory avatar could not be created.' }
  }
}

const SERVER_RESOURCE = /server|linux|compute|gpu|nas|storage|ssh/i

function wantsServerAccess(row: OnboardingApplicationRow): boolean {
  return (
    row.linux_username !== null ||
    needsLinuxAccount(row.requested_resources) ||
    row.requested_resources.some((resource) => SERVER_RESOURCE.test(resource))
  )
}

/** Refuses the approval before any account exists when the script cannot be built. */
function provisioningPreflight(row: OnboardingApplicationRow): string | null {
  if (!wantsServerAccess(row)) return null
  if (!row.linux_username) {
    return 'This application requests server access but has no Linux username. Ask the applicant to complete it.'
  }
  if (!validateLinuxUsername(row.linux_username)) {
    return 'The Linux username is not valid: use 3–16 lowercase letters, digits, hyphens or underscores, starting with a letter.'
  }
  if (row.ssh_public_key && !validateSshPublicKey(row.ssh_public_key)) {
    return 'The SSH public key is not a single-line ssh-ed25519 or ssh-rsa key.'
  }
  return null
}

const projectSchema = z.object({
  code: z.string().trim().min(1).max(60),
  title: z.string().trim().min(2).max(200),
  agency: z.string().trim().max(160).nullable().optional(),
})
const projectsSchema = z.array(projectSchema).max(20)

function isAlreadyRegistered(message: string): boolean {
  return /already\s+(been\s+)?(registered|exists)|user\s+already/i.test(message)
}

async function findExistingUserId(email: string): Promise<string | null> {
  const admin = createAdminClient()

  const { data: profile } = await admin
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle()

  if (profile) return profile.id

  // An auth user can exist without a profile when an earlier approval failed
  // halfway. Link to it rather than create a second account for the address.
  // `listUsers` pages at 1,000; an orphan past the first page used to look
  // invisible and blocked approval for ever.
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) return null
    const users = data?.users ?? []
    const match = users.find((user) => user.email?.toLowerCase() === email.toLowerCase())
    if (match) return match.id
    if (users.length < 1000) return null
  }
  return null
}

/**
 * The profile columns an approval may read and rewrite on an account that
 * already exists. Mirrors `SAFE_PROFILE_UPDATE_FIELDS`: identity, org plane,
 * membership, status and the encrypted personal fields are deliberately absent
 * so a collision cannot rewrite a working account (H4).
 */
const SAFE_PROFILE_COLUMNS =
  'id, status, avatar_path, role_title, department, roll_number, employee_id, academic_rank, group_code, linux_username, ssh_public_key, compute_tier, tools, lab_desk, prior_institution, highest_degree, orcid, google_scholar, software_other, funding_source, photo_path, id_card_path' as const

/** Live `user_roles` grants; a collision with any of them stops the approval. */
async function liveRoleCount(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
): Promise<number> {
  const now = new Date().toISOString()
  const { count, error } = await admin
    .from('user_roles')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .or(`expires_at.is.null,expires_at.gt.${now}`)

  if (error)
    throw new Error(`Could not read the account's existing roles: ${error.message}`)
  return count ?? 0
}

async function sendApplicantWelcome(args: {
  email: string
  name: string
  ref: string
  link: string
  temporaryPassword: string | null
  orgId: string | null
}): Promise<void> {
  const { email, name, ref, link, temporaryPassword } = args
  const mail = await actionEmailOrg({ orgId: args.orgId })
  const subject = `${actionSubjectTag(mail.org, ref)} Your ${mail.portalLabel} account`
  const passwordBlock = temporaryPassword
    ? `<p>Use this temporary password for the first sign-in:</p>` +
      `<p style="margin:12px 0;font:700 20px/1.4 'Courier New',monospace;letter-spacing:.06em">${escapeHtml(temporaryPassword)}</p>` +
      `<p>You can also choose a password with the single-use link below. Change the temporary password in Settings after signing in.</p>`
    : `<p>Choose a password with the single-use link below. If it has expired, ` +
      `open the portal and request a reset, or ask ${escapeHtml(mail.officeLabel)}.</p>`
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p>Your application <strong>${escapeHtml(ref)}</strong> has been approved. ` +
    `Your ${escapeHtml(mail.portalLabel)} account uses <strong>${escapeHtml(email)}</strong>.</p>` +
    passwordBlock

  await getEmailProvider().send({
    to: [{ email, name }],
    subject,
    text:
      `Hello ${name},\n\n` +
      `Your application ${ref} has been approved.\n` +
      `Your ${mail.portalLabel} account uses ${email}.\n\n` +
      (temporaryPassword
        ? `Temporary password: ${temporaryPassword}\n` +
          `Sign in at ${env.appUrl}/login and change it in Settings.\n\n` +
          `You can also choose a password with this single-use link:\n${link}\n\n`
        : `Choose a password with this single-use link:\n${link}\n\n`) +
      `If the link has expired, open the portal and request a reset.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'Application approved',
      action: { label: temporaryPassword ? 'Sign in' : 'Choose a password', url: temporaryPassword ? `${env.appUrl}/login` : link },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    }),
  })
}

async function sendApplicantRejection(args: {
  email: string
  name: string
  ref: string
  note: string
  orgId: string | null
}): Promise<void> {
  const { email, name, ref, note } = args
  const mail = await actionEmailOrg({ orgId: args.orgId })
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p>Your application <strong>${escapeHtml(ref)}</strong> was reviewed and ` +
    `could not be approved at this time.</p>` +
    `<p><strong>Recorded reason:</strong><br>${escapeHtml(note).replace(/\r?\n/g, '<br>')}</p>` +
    `<p>If you think this is a mistake, contact ${escapeHtml(mail.officeLabel)} with the reference above.</p>`

  await getEmailProvider().send({
    to: [{ email, name }],
    subject: `${actionSubjectTag(mail.org, ref)} Your application was not approved`,
    text:
      `Hello ${name},\n\n` +
      `Your application ${ref} was reviewed and could not be approved at this time.\n\n` +
      `Recorded reason: ${note}\n\n` +
      `If you think this is a mistake, contact ${mail.officeLabel} with the reference above.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'Application not approved',
      action: { label: 'Open the portal', url: `${env.appUrl}/login` },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    }),
  })
}

async function sendGuideWelcome(args: {
  email: string
  name: string
  memberName: string
  memberRole: string
  ref: string
  orgId: string | null
}): Promise<void> {
  const { email, name, memberName, memberRole, ref } = args
  const mail = await actionEmailOrg({ orgId: args.orgId })
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p><strong>${escapeHtml(memberName)}</strong> has joined ${escapeHtml(mail.orgLabel)} as ` +
    `${escapeHtml(memberRole)} and is recorded with you as their guide ` +
    `(application <strong>${escapeHtml(ref)}</strong>).</p>` +
    `<p>Their profile is now in your advisee list. Guide requests and committee ` +
    `work stay in the portal.</p>`

  await getEmailProvider().send({
    to: [{ email, name }],
    subject: `${actionSubjectTag(mail.org, ref)} New advisee: ${subjectSafe(memberName)}`,
    text:
      `Hello ${name},\n\n` +
      `${memberName} has joined ${mail.orgLabel} as ${memberRole} and is recorded with you as their guide ` +
      `(application ${ref}).\n\n` +
      `Their profile is now in your advisee list.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'New advisee',
      action: { label: 'Open advisees', url: `${env.appUrl}/admin/advisees` },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    }),
  })
}

// ── Approve ─────────────────────────────────────────────────────────────────

export async function approveOnboardingApplication(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = approveSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const admin = createAdminClient()
  const { applicationId, note } = parsed.data
  const { row, error: loadError } = await loadOnboardingApplication(applicationId, {
    orgIds: onboardingOrgFilter(gate.session),
  })

  if (loadError) return { ok: false, message: loadError }
  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }

  if (row.status !== 'office_review') {
    return {
      ok: false,
      message: 'Only an application under office review can be approved.',
    }
  }
  if (!row.email_verified_at) {
    return {
      ok: false,
      message: 'The applicant has not verified their email address yet.',
    }
  }
  if (row.office_decision !== null) {
    return { ok: false, message: 'This application already has an office decision.' }
  }

  // Mirror the account-creation hierarchy: an actor may approve only a role
  // strictly below their own, so the office cannot create a professor account.
  if (!isRoleKey(row.role_key)) {
    return {
      ok: false,
      message: 'This application holds an unknown role. Fix it before approving.',
    }
  }

  // A btech/msc/intern account is only valid with a live MTP or internship
  // (0049), and that record is created under Administration → Students. Queue
  // approval would grant a role whose portal access is empty from day one.
  const legacyRoleDenial = legacyRoleApprovalDenial(row.role_key)
  if (legacyRoleDenial) return { ok: false, message: legacyRoleDenial }

  if (row.role_key === 'super_admin') {
    if (!gate.session.roles.includes('super_admin')) {
      return {
        ok: false,
        message:
          'Only a super administrator may approve a super administrator application.',
      }
    }
  } else if (!canCreateRole(gate.session.roles, row.role_key)) {
    return {
      ok: false,
      message: `Your role cannot approve a ${roleLabel(row.role_key)} application. A chairperson or super admin must decide this one.`,
    }
  }

  const preflight = provisioningPreflight(row)
  if (preflight) return { ok: false, message: preflight }

  if (!isFacultyRole(row.role_key)) {
    const guideIds = [
      ...new Set(
        [row.guide_id, row.co_guide_id, row.ta_guide_id].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    ]
    for (const guideId of guideIds) {
      if (!(await hasLiveProfRole(admin, guideId))) {
        return {
          ok: false,
          message:
            'A selected guide no longer holds a live professor role. Ask the applicant to choose another CQST professor (the chair responsibility account cannot guide).',
        }
      }
    }
  }

  const now = new Date().toISOString()
  const today = todayISO()
  const warnings: string[] = []

  // Claim the application before creating anything, so two staffers cannot
  // approve the same application into two accounts. A stale claim (a crashed
  // run) is reclaimable after fifteen minutes.
  const staleBefore = new Date(Date.now() - APPROVAL_LEASE_MS).toISOString()
  const { data: claim } = await admin
    .from('onboarding_applications')
    .update({ approval_claim_at: now, approval_claim_by: gate.session.id })
    .eq('id', row.id)
    .eq('status', 'office_review')
    .is('office_decision', null)
    .or(`approval_claim_at.is.null,approval_claim_at.lt.${staleBefore}`)
    .select('id')
    .maybeSingle()

  if (!claim) {
    return {
      ok: false,
      message: 'Another staff member is already approving this application.',
    }
  }

  // ── Account ───────────────────────────────────────────────────────────────
  //
  // Everything below is one logical transaction that PostgREST cannot give us:
  // an auth user, a profile, a membership, a grant, academic structure and the
  // decision row. The claim is the lock; `compensate()` is the rollback. If any
  // step fails, or the decision update finds the row already decided, the
  // half-built account is removed instead of being left live beside a rejected
  // application (H3). The lease is released on every path (M11), whether this
  // call failed or succeeded.
  let userId: string | null = null
  let createdNewUser = false
  let temporaryPassword: string | null = null
  let existingProfile: { status: ProfileStatus; safe: Partial<ProfileRow> } | null = null
  let grantInserted = false
  let membershipInsertedId: string | null = null
  let approved = false
  let leaseHeld = true

  const releaseLease = async () => {
    if (!leaseHeld) return
    leaseHeld = false
    const { error } = await admin
      .from('onboarding_applications')
      .update({ approval_claim_at: null, approval_claim_by: null })
      .eq('id', row.id)
      .eq('approval_claim_by', gate.session.id)
    if (error) console.error('onboarding.approve lease release failed:', error.message)
  }

  const compensate = async () => {
    if (!userId) return

    if (createdNewUser) {
      // Profile, membership, grants, assignments and the committee shell all
      // hang off the auth user with ON DELETE CASCADE, so deleting it removes
      // the half-account in one step.
      await admin.auth.admin.deleteUser(userId).catch(() => {})
      return
    }

    if (grantInserted) {
      const { error } = await admin
        .from('user_roles')
        .delete()
        .eq('user_id', userId)
        .eq('role_key', row.role_key)
      if (error) console.error('onboarding.approve grant rollback failed:', error.message)
    }

    if (membershipInsertedId) {
      const { error } = await admin
        .from('org_memberships')
        .delete()
        .eq('id', membershipInsertedId)
      if (error)
        console.error('onboarding.approve membership rollback failed:', error.message)
    }

    if (existingProfile) {
      const { error } = await admin
        .from('profiles')
        .update(existingProfile.safe)
        .eq('id', userId)
      if (error)
        console.error('onboarding.approve profile rollback failed:', error.message)
    }
  }

  try {
    temporaryPassword = generateTemporaryPassword()
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: row.institute_email,
      email_confirm: true,
      password: temporaryPassword,
      user_metadata: { full_name: row.full_name },
    })

    if (created?.user) {
      userId = created.user.id
      createdNewUser = true
    } else {
      temporaryPassword = null
      const message = createError?.message ?? 'Could not create the account.'
      if (!isAlreadyRegistered(message)) {
        return { ok: false, message }
      }

      userId = await findExistingUserId(row.institute_email)
      if (!userId) {
        return {
          ok: false,
          message:
            'An account with this email already exists but has no profile. Resolve it in Accounts before approving.',
        }
      }

      // The address is already an account. Never upsert a full profile over it:
      // a profile with a live role is a stop condition, and a role-less or
      // blocked profile only ever receives the safe descriptive fields.
      const { data: profile, error: profileReadError } = await admin
        .from('profiles')
        .select(SAFE_PROFILE_COLUMNS)
        .eq('id', userId)
        .maybeSingle()

      if (profileReadError) {
        return { ok: false, message: profileReadError.message }
      }

      if (profile) {
        const block = existingProfileBlockReason({
          email: row.institute_email,
          status: profile.status,
          liveRoleCount: await liveRoleCount(admin, userId),
        })
        if (block) return { ok: false, message: block }

        existingProfile = {
          status: profile.status,
          safe: pickSafeProfileFields(profile) as Partial<ProfileRow>,
        }
      }
    }

    if (row.linux_username) {
      const { data: clash } = await admin
        .from('profiles')
        .select('id')
        .ilike('linux_username', row.linux_username)
        .maybeSingle()

      if (clash && clash.id !== userId) {
        return {
          ok: false,
          message: `The Linux username "${row.linux_username}" is already used by another account.`,
        }
      }
    }

    // ── Profile ───────────────────────────────────────────────────────────────
    const groupCode = row.group_code?.trim().toUpperCase() || null

    // An application created before 0045 has no org; the only seeded unit is
    // CQST, so resolve it once and use it for both the profile and the membership.
    let orgId = row.org_id
    if (!orgId) {
      const { data: unit } = await admin
        .from('org_units')
        .select('id')
        .eq('code', 'CQST')
        .maybeSingle()
      orgId = unit?.id ?? null
    }

    // `org_id` arrives with 0045 but is not in the generated profile row type yet,
    // so it is part of the object without widening that type.
    const profileRow = {
      id: userId,
      email: row.institute_email,
      full_name: row.full_name,
      personal_email: row.personal_email,
      role_title: roleLabel(row.role_key),
      department: affiliationText(row.affiliation, row.affiliation_other),
      roll_number: row.roll_number,
      employee_id: row.employee_id,
      academic_rank: row.academic_rank,
      affiliation: row.affiliation,
      affiliation_other: row.affiliation_other,
      research_domains: row.research_domains,
      office_location: row.office_location,
      webpage: row.webpage,
      group_code: groupCode,
      linux_username: row.linux_username,
      ssh_public_key: row.ssh_public_key,
      compute_tier: row.compute_tier,
      tools: row.tools,
      lab_desk: row.lab_desk,
      prior_institution: row.prior_institution,
      highest_degree: row.highest_degree,
      orcid: row.orcid,
      google_scholar: row.google_scholar,
      software_other: row.software_other,
      photo_path: row.photo_path,
      id_card_path: row.id_card_path,
      joined_on: row.joined_on ?? today,
      tenure_end: row.tenure_end,
      funding_source: row.funding_source,
      group_id: row.group_id,
      date_of_birth: row.date_of_birth,
      gender: profileGender(row.gender),
      // The form's "unknown" has no profiles equivalent; null is the profile-wide unknown.
      blood_group: row.blood_group === 'unknown' ? null : row.blood_group,
      current_residence: row.current_residence,
      ta_guide_id: row.ta_guide_id ?? row.guide_id,
      group_admin: row.group_admin,
      status: 'active' as const,
      consent_at: now,
      phone_enc: encryptField(row.phone),
      address_enc: encryptField(row.current_residence),
      emergency_contact_enc: emergencyCiphertext(row),
      ...(orgId ? { org_id: orgId } : {}),
    }

    const { error: profileError } = existingProfile
      ? await admin
          .from('profiles')
          // An account already exists: write only the descriptive fields the
          // application supplies. Status, email, name, org, group, dates,
          // encrypted contact data and the existing role set are preserved (H4).
          .update(pickSafeProfileFields(profileRow) as Partial<ProfileRow>)
          .eq('id', userId)
      : await admin
          .from('profiles')
          // A first approval inserts; it never upserts over a row it did not
          // create. `org_id` is applied by 0045 but is not in the generated
          // profile row type; the cast documents that one extra column.
          .insert(profileRow as TablesInsert<'profiles'>)

    if (profileError) {
      return { ok: false, message: profileError.message }
    }

    // ── Org membership ────────────────────────────────────────────────────────
    // A profile home org is not authority; `org_memberships` is. Recording the
    // membership here is what lets the new account read its org under RLS and
    // hold a seat later. A new account must get one (audit 04 M5); a 23505 means
    // the account already has an active membership in this org, which is the
    // same outcome. Any other failure aborts and compensates.
    if (orgId) {
      const { data: currentPrimary } = await admin
        .from('org_memberships')
        .select('id')
        .eq('user_id', userId)
        .eq('is_primary', true)
        .eq('status', 'active')
        .maybeSingle()

      const { data: insertedMembership, error: membershipError } = await admin
        .from('org_memberships')
        .insert({
          org_id: orgId,
          user_id: userId,
          member_type: orgMemberTypeForRole(row.role_key),
          is_primary: !currentPrimary,
          status: 'active',
        })
        .select('id')
        .maybeSingle()

      if (insertedMembership) {
        membershipInsertedId = insertedMembership.id
      } else if (membershipError && membershipError.code !== '23505') {
        return {
          ok: false,
          message: `The account was not created: its organisation membership could not be recorded (${membershipError.message}).`,
        }
      }
    } else {
      return {
        ok: false,
        message:
          'The account was not created: no organisation was recorded for this application.',
      }
    }

    // The directory shows a public avatar; the record copy stays in `documents`.
    if (row.photo_path) {
      const avatar = await copyPhotoToAvatars(admin, userId, row.photo_path)
      if (avatar.warning) warnings.push(avatar.warning)
      if (avatar.path) {
        const { error } = await admin
          .from('profiles')
          .update({ avatar_path: avatar.path })
          .eq('id', userId)
        if (error) warnings.push(stepError(error, 'Directory avatar') ?? '')
      }
    }

    // ── Role grant ────────────────────────────────────────────────────────────
    const { data: existingGrant, error: grantReadError } = await admin
      .from('user_roles')
      .select('id')
      .eq('user_id', userId)
      .eq('role_key', row.role_key)
      .maybeSingle()

    if (grantReadError) {
      return { ok: false, message: grantReadError.message }
    }

    if (!existingGrant) {
      const { error: grantError } = await admin.from('user_roles').insert({
        user_id: userId,
        role_key: row.role_key,
        granted_by: gate.session.id,
      })

      if (grantError) {
        return { ok: false, message: grantError.message }
      }
      grantInserted = true
    }

    // ── Structure: group, guide, project, TA guide ────────────────────────────
    let finalGroupId: string | null = row.group_id

    if (isFacultyRole(row.role_key) && row.group_name) {
      const groupName = row.group_name.trim()
      const existingQuery = admin
        .from('prof_groups')
        .select('id')
        .eq('advisor_id', userId)
      const { data: existingGroup } = await (orgId
        ? existingQuery.eq('org_id', orgId)
        : existingQuery
      ).maybeSingle()

      let groupId = existingGroup?.id ?? null
      let codeForInsert = groupCode

      if (groupCode) {
        const codeQuery = admin
          .from('prof_groups')
          .select('id, advisor_id')
          .eq('code', groupCode)
        const { data: byCode } = await (orgId
          ? codeQuery.eq('org_id', orgId)
          : codeQuery
        ).maybeSingle()

        if (byCode) {
          if (byCode.advisor_id === userId) {
            groupId = byCode.id
          } else {
            codeForInsert = null
            warnings.push(
              `Group code ${groupCode} is already used by another group; the new group was created without a code.`,
            )
          }
        }
      }

      if (!groupId) {
        const candidates = [
          groupName,
          codeForInsert ? `${groupName} (${codeForInsert})` : null,
          `${groupName} (${userId.slice(0, 8)})`,
        ].filter((name): name is string => Boolean(name))

        for (const name of candidates) {
          const { data: made, error } = await admin
            .from('prof_groups')
            .insert({
              name,
              code: codeForInsert,
              advisor_id: userId,
              description: codeForInsert ? `Group code ${codeForInsert}` : null,
              ...(orgId ? { org_id: orgId } : {}),
            })
            .select('id')
            .single()

          if (made) {
            groupId = made.id
            break
          }
          if (error?.code !== '23505') {
            warnings.push(stepError(error, 'Research group') ?? '')
            break
          }
        }
      }

      if (groupId) finalGroupId = groupId
      else warnings.push('The research group could not be created.')
    } else if (!isFacultyRole(row.role_key)) {
      const closeError = stepError(
        (
          await admin
            .from('advisor_assignments')
            .update({ effective_to: today })
            .eq('student_id', userId)
            .eq('is_primary', true)
            .eq('status', 'accepted')
            .is('effective_to', null)
        ).error,
        'Closing the previous guide',
      )
      if (closeError) warnings.push(closeError)

      const inserts: Array<{ advisorId: string | null; primary: boolean }> = [
        { advisorId: row.guide_id, primary: true },
        { advisorId: row.co_guide_id, primary: false },
      ]
      const seen = new Set<string>()

      for (const entry of inserts) {
        if (!entry.advisorId || entry.advisorId === userId) continue
        if (seen.has(entry.advisorId)) continue
        seen.add(entry.advisorId)

        const { error } = await admin.from('advisor_assignments').insert({
          student_id: userId,
          advisor_id: entry.advisorId,
          is_primary: entry.primary,
          effective_from: today,
          status: 'accepted',
          responded_at: now,
          created_by: gate.session.id,
        })

        if (error) warnings.push(stepError(error, 'Guide assignment') ?? '')
      }

      if (row.guide_id) {
        const { data: guideProfile } = await admin
          .from('profiles')
          .select('group_id')
          .eq('id', row.guide_id)
          .maybeSingle()

        if (!finalGroupId && guideProfile?.group_id) finalGroupId = guideProfile.group_id
      }

      if (row.project_id) {
        const { error } = await admin.from('project_members').upsert(
          withOrgId(
            {
              project_id: row.project_id,
              user_id: userId,
              // A JRF/SRF/RA is not generic project staff (audit 04 M10).
              member_role: projectMemberRoleForApplication({
                roleKey: row.role_key,
                fundingSource: row.funding_source,
                academicRank: row.academic_rank,
              }),
              status: 'active',
              joined_on: row.joined_on ?? today,
              approved_by: gate.session.id,
              approved_at: now,
            },
            orgId,
          ) as TablesInsert<'project_members'>,
          { onConflict: 'project_id,user_id' },
        )
        if (error) warnings.push(stepError(error, 'Project membership') ?? '')
      }

      const taGuideId = row.ta_guide_id ?? row.guide_id

      if (taGuideId) {
        const { error } = await admin.from('ta_guide_history').insert(
          // The application's org, not the approver's default: 0060 put this
          // table in the org plane and a child row must follow its parent.
          withOrgId(
            {
              scholar_id: userId,
              ta_guide_id: taGuideId,
              effective_from: today,
              changed_by: gate.session.id,
              reason: 'Initial onboarding',
            },
            orgId,
          ) as TablesInsert<'ta_guide_history'>,
        )
        if (error) warnings.push(stepError(error, 'TA guide history') ?? '')
      }
    }

    // A scholar's committee shell is created empty so the guide or office can add
    // members later; a failure here never blocks a working account.
    if (!isFacultyRole(row.role_key)) {
      const committeeKind =
        row.role_key === 'mtech'
          ? 'dc'
          : row.role_key === 'phd' ||
              row.role_key === 'iphd' ||
              row.role_key === 'joint_phd'
            ? 'apc'
            : null

      if (committeeKind) {
        const { error } = await admin.from('scholar_committees').upsert(
          withOrgId(
            {
              scholar_id: userId,
              kind: committeeKind,
              created_by: gate.session.id,
            },
            orgId,
          ) as TablesInsert<'scholar_committees'>,
          { onConflict: 'scholar_id,kind', ignoreDuplicates: true },
        )
        if (error) warnings.push(stepError(error, 'Committee shell') ?? '')
      }
    }

    if (finalGroupId !== row.group_id) {
      const { error } = await admin
        .from('profiles')
        .update({ group_id: finalGroupId })
        .eq('id', userId)
      if (error) warnings.push(stepError(error, 'Group placement') ?? '')
    }

    // ── Faculty projects ──────────────────────────────────────────────────────
    if (isFacultyRole(row.role_key)) {
      const parsedProjects = projectsSchema.safeParse(row.projects)
      if (!parsedProjects.success) {
        warnings.push('The project list could not be read; create the projects by hand.')
      } else {
        for (const project of parsedProjects.data) {
          // `projects.code` is unique **per org** (0069), so the lookup must
          // carry the application's org. Without it a code that exists in
          // another org looks taken and the applicant's project is skipped. A
          // row with no org (a pre-0045 application, platform path) keeps the
          // global lookup.
          let existingQuery = admin
            .from('projects')
            .select('id')
            .eq('code', project.code)
          if (orgId) existingQuery = existingQuery.eq('org_id', orgId)
          const { data: existing } = await existingQuery.maybeSingle()

          if (existing) continue

          const { error } = await admin.from('projects').insert(
            // A project created while approving an application is the new
            // member's project in the application's org (0060 §1), never the
            // approver's default org.
            withOrgId(
              {
                code: project.code,
                title: project.title,
                agency: project.agency ?? null,
                pi_id: userId,
                status: 'active',
              },
              orgId,
            ) as TablesInsert<'projects'>,
          )
          if (error) warnings.push(stepError(error, `Project ${project.code}`) ?? '')
        }
      }
    }

    // ── Server provisioning ───────────────────────────────────────────────────
    let provisioningStatus: 'none' | 'scripted' = 'none'
    let script: string | null = null

    if (wantsServerAccess(row) && row.linux_username) {
      try {
        script = buildProvisioningScript({
          fullName: row.full_name,
          ref: applicationRef(row),
          linuxUsername: row.linux_username,
          sshPublicKey: row.ssh_public_key,
          computeTier: row.compute_tier,
          requestedResources: row.requested_resources,
        })

        const { data: existingProvisioning } = await admin
          .from('server_provisioning')
          .select('id, user_id')
          .eq('linux_username', row.linux_username)
          .maybeSingle()

        if (existingProvisioning && existingProvisioning.user_id !== userId) {
          warnings.push(
            `Linux username "${row.linux_username}" already has a provisioning record for another account.`,
          )
        } else if (existingProvisioning) {
          const { error } = await admin
            .from('server_provisioning')
            .update({
              application_id: row.id,
              ssh_public_key: row.ssh_public_key,
              compute_tier: row.compute_tier,
              requested_resources: row.requested_resources,
              tools: row.tools,
              status: 'scripted',
              script,
            })
            .eq('id', existingProvisioning.id)

          if (error) warnings.push(stepError(error, 'Provisioning record') ?? '')
          else provisioningStatus = 'scripted'
        } else {
          const { error } = await admin.from('server_provisioning').insert(
            // The provisioning row belongs to the application's org, not to the
            // approver's default (0060 §1 keeps `linux_username` global).
            withOrgId(
              {
                user_id: userId,
                application_id: row.id,
                linux_username: row.linux_username,
                ssh_public_key: row.ssh_public_key,
                compute_tier: row.compute_tier,
                requested_resources: row.requested_resources,
                tools: row.tools,
                status: 'scripted',
                script,
              },
              orgId,
            ) as TablesInsert<'server_provisioning'>,
          )

          if (error) warnings.push(stepError(error, 'Provisioning record') ?? '')
          else provisioningStatus = 'scripted'
        }
      } catch (error) {
        warnings.push(
          `Provisioning script: ${error instanceof Error ? error.message : 'could not be generated'}`,
        )
      }
    }

    // ── Application decision ──────────────────────────────────────────────────
    // The predicate carries the lease, so a staffer who reclaimed a stale claim
    // after 15 minutes cannot have this older run overwrite their decision. The
    // row count is checked, not assumed: `select` returning nothing is exactly
    // the reject/approve race, and it now triggers compensation instead of
    // leaving a live account beside a rejected application (H3).
    const { data: decided, error: updateError } = await admin
      .from('onboarding_applications')
      .update({
        status: 'approved',
        office_decision: 'approved',
        office_note: note && note.length > 0 ? note : null,
        decided_by: gate.session.id,
        decided_at: now,
        created_user_id: userId,
        provisioning_status: provisioningStatus,
        approval_claim_at: null,
        approval_claim_by: null,
        // The mailed invitation is spent once the office records a decision.
        guide_token: null,
        guide_token_expires_at: null,
      })
      .eq('id', row.id)
      .eq('status', 'office_review')
      .is('office_decision', null)
      .eq('approval_claim_by', gate.session.id)
      .select('id')

    if (updateError) {
      return {
        ok: false,
        message: `The application could not be marked approved, so the account change was undone: ${updateError.message}`,
      }
    }
    if (!decided || decided.length !== 1) {
      return {
        ok: false,
        message:
          'Another staff member closed the application first. The account preparation was undone, so no live account was left behind. Reload the application before retrying.',
      }
    }

    // The decision update cleared the claim; nothing for the finally block to do.
    leaseHeld = false
    approved = true

    await writeOnboardingAudit(gate.session, {
      action: 'onboarding.approve',
      entityId: row.id,
      before: { status: row.status, office_decision: row.office_decision },
      after: {
        status: 'approved',
        ref: row.ref,
        role_key: row.role_key,
        user_id: userId,
        provisioning: provisioningStatus,
        note: note ?? null,
      },
      orgId,
    })

    // ── Mail (best effort: the account and decision are already stored) ───────
    const ref = applicationRef(row)
    let mailWarning: string | null = null

    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: 'recovery',
      email: row.institute_email,
      options: { redirectTo: `${env.appUrl}/reset-password` },
    })
    const link = linkData?.properties?.action_link
      ? normalizeActionLink(linkData.properties.action_link)
      : null

    if (linkError || !link) {
      mailWarning =
        'The sign-in link could not be generated. Send a password reset from Accounts.'
    } else {
      try {
        await sendApplicantWelcome({
          email: row.institute_email,
          name: row.full_name,
          ref,
          link,
          temporaryPassword,
          orgId: row.org_id,
        })
      } catch {
        mailWarning = 'The account was created, but the welcome email could not be sent.'
      }
    }

    if (row.guide_id) {
      try {
        const { data: guide } = await admin
          .from('profiles')
          .select('email, full_name')
          .eq('id', row.guide_id)
          .maybeSingle()

        if (guide) {
          await sendGuideWelcome({
            email: guide.email,
            name: guide.full_name,
            memberName: row.full_name,
            memberRole: roleLabel(row.role_key),
            ref,
            orgId: row.org_id ?? orgId,
          })
        }
      } catch {
        warnings.push('The guide welcome email could not be sent.')
      }
    }

    revalidate(row.id)

    const warningText = [...warnings.filter(Boolean), mailWarning]
      .filter(Boolean)
      .join(' ')
    return {
      ok: true,
      message:
        `Approved. The portal account for ${row.institute_email} is active` +
        (provisioningStatus === 'scripted'
          ? ' and a provisioning script was generated.'
          : '.') +
        (warningText ? ` ${warningText}` : ''),
    }
  } catch (error) {
    console.error('approveOnboardingApplication failed', error)
    return {
      ok: false,
      message:
        'The approval failed and the account preparation was undone. The application is unchanged; try again.',
    }
  } finally {
    // Roll back a half-built account when the decision did not land, and always
    // give the lease back so a failed attempt does not block the next one (M11).
    if (!approved) await compensate()
    await releaseLease()
  }
}

// ── Resend a pending onboarding email ────────────────────────────────────────

const resendEmailSchema = z.object({ applicationId: z.string().uuid() })

/**
 * Manual verification fallback for an inbox the applicant cannot open.
 * Records the check, clears the code and routes the application onward. A
 * faculty application then follows the normal auto-creation path.
 */
export async function markOnboardingEmailVerifiedAction(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = resendEmailSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Choose an application.' }

  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select('id, ref, status, role_key, org_id, email_verified_at')
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }
  if (row.status !== 'email_verification' || row.email_verified_at) {
    return { ok: false, message: 'This application is not waiting for email verification.' }
  }

  const { data: updated, error } = await admin
    .from('onboarding_applications')
    .update({
      status: 'office_review',
      email_verified_at: new Date().toISOString(),
      email_otp_hash: null,
      email_otp_expires_at: null,
      email_otp_attempts: 0,
    })
    .eq('id', row.id)
    .eq('status', 'email_verification')
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return { ok: false, message: 'The application could not be marked verified.' }
  }

  if (isFacultyRole(row.role_key)) {
    const { autoApproveFacultyApplication } = await import(
      '@/server/services/onboarding-faculty'
    )
    const created = await autoApproveFacultyApplication(row.id)
    return {
      ok: true,
      message: created
        ? 'Email verified. The professor account was created and credentials emailed.'
        : 'Email verified. The faculty application is in the office queue.',
    }
  }

  return {
    ok: true,
    message: 'Email verified. The application is now in the office queue.',
  }
}

/**
 * Resend the message the applicant is waiting for, from the admin panel:
 * verification code, guide invitation, or the account welcome/single-use link.
 */
export async function resendOnboardingEmailAction(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = resendEmailSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Choose an application.' }

  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, status, org_id, full_name, institute_email, created_user_id, guide_id',
    )
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }

  if (row.status === 'email_verification' && row.ref) {
    const { resendOnboardingOtpAction } = await import('./onboarding')
    const result = await resendOnboardingOtpAction(row.ref)
    return result.ok
      ? {
          ok: true,
          message: `A new verification code is queued for ${row.institute_email}.`,
        }
      : { ok: false, message: result.message }
  }

  if (row.status === 'guide_pending') {
    const { resendGuideInvitationAction } = await import('./onboarding')
    const result = await resendGuideInvitationAction({ applicationId: row.id })
    return result.ok
      ? { ok: true, message: `A guide invitation is queued for ${result.sentTo}.` }
      : { ok: false, message: result.message }
  }

  if (row.status === 'approved' && row.created_user_id) {
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: 'recovery',
      email: row.institute_email,
      options: { redirectTo: `${env.appUrl}/reset-password` },
    })
    const link = linkData?.properties?.action_link
      ? normalizeActionLink(linkData.properties.action_link)
      : null
    if (linkError || !link) {
      return { ok: false, message: 'Could not create a new single-use link.' }
    }

    try {
      await sendApplicantWelcome({
        email: row.institute_email,
        name: row.full_name,
        ref: row.ref ?? row.id.slice(0, 8),
        link,
        temporaryPassword: null,
        orgId: row.org_id,
      })
      return {
        ok: true,
        message: `A new single-use sign-in link is queued for ${row.institute_email}.`,
      }
    } catch {
      return { ok: false, message: 'The link was created, but the email could not be sent.' }
    }
  }

  return {
    ok: false,
    message: 'This application has no pending applicant email to resend.',
  }
}

// ── Reject ──────────────────────────────────────────────────────────────────

export async function rejectOnboardingApplication(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = rejectSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Give a reason.' }
  }

  const admin = createAdminClient()
  const { applicationId, note } = parsed.data
  const { row, error: loadError } = await loadOnboardingApplication(applicationId, {
    orgIds: onboardingOrgFilter(gate.session),
  })

  if (loadError) return { ok: false, message: loadError }
  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }

  // The same lease the approve action takes (H3). Without this, a reject could
  // land between an approval's claim and its final update, leaving a live
  // account attached to a rejected application.
  const lease = decisionLease({
    status: row.status,
    officeDecision: row.office_decision,
    claimAt: row.approval_claim_at,
    claimBy: row.approval_claim_by,
    actorId: gate.session.id,
    now: Date.now(),
  })
  if (!lease.allowed) return { ok: false, message: lease.reason }

  const now = new Date().toISOString()
  const staleBefore = new Date(Date.now() - APPROVAL_LEASE_MS).toISOString()
  const { data: rejected, error } = await admin
    .from('onboarding_applications')
    .update({
      status: 'rejected',
      office_decision: 'rejected',
      office_note: note,
      decided_by: gate.session.id,
      decided_at: now,
      guide_token: null,
      guide_token_expires_at: null,
    })
    .eq('id', row.id)
    .eq('status', row.status)
    .is('office_decision', null)
    .or(`approval_claim_at.is.null,approval_claim_at.lt.${staleBefore}`)
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!rejected || rejected.length !== 1) {
    return {
      ok: false,
      message:
        'This application moved while the decision was being saved. Reload it and decide again.',
    }
  }

  await writeOnboardingAudit(gate.session, {
    action: 'onboarding.reject',
    entityId: row.id,
    before: { status: row.status, office_decision: row.office_decision },
    after: { status: 'rejected', ref: row.ref, note },
    orgId: row.org_id,
  })

  let mailWarning: string | null = null
  try {
    await sendApplicantRejection({
      email: row.institute_email,
      name: row.full_name,
      ref: applicationRef(row),
      note,
      orgId: row.org_id,
    })
  } catch {
    mailWarning = 'The rejection was recorded, but the email could not be sent.'
  }

  revalidate(row.id)

  return {
    ok: true,
    message: `Rejected.${mailWarning ? ` ${mailWarning}` : ' The applicant was emailed.'}`,
  }
}

// ── Release (withdraw) / expire ─────────────────────────────────────────────

/**
 * Release an application the applicant never finished (audit 04, H2).
 *
 * The unique institute-email index ignores a `withdrawn` row, so this is what
 * lets a person whose verify mail never arrived apply again. Nothing is
 * deleted: the row, its uploaded files and the guide's note stay, the email is
 * free, and the office reason is recorded and audited. Office and chair may do
 * it for their own queue; a super administrator may do it for any row.
 */
export async function releaseOnboardingApplication(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = releaseSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Give a reason.' }
  }

  const admin = createAdminClient()
  const { row, error: loadError } = await loadOnboardingApplication(
    parsed.data.applicationId,
    { orgIds: onboardingOrgFilter(gate.session) },
  )

  if (loadError) return { ok: false, message: loadError }
  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }
  if (row.status === 'approved') {
    return {
      ok: false,
      message:
        'An approved application is the account record. Close the account in Accounts instead of releasing the application.',
    }
  }
  if (isReleasedOnboardingStatus(row.status) || row.office_decision !== null) {
    return { ok: false, message: 'This application is already closed.' }
  }

  const lease = decisionLease({
    status: row.status,
    officeDecision: row.office_decision,
    claimAt: row.approval_claim_at,
    claimBy: row.approval_claim_by,
    actorId: gate.session.id,
    now: Date.now(),
  })
  if (!lease.allowed) return { ok: false, message: lease.reason }

  const now = new Date().toISOString()
  const staleBefore = new Date(Date.now() - APPROVAL_LEASE_MS).toISOString()
  const { data: released, error } = await admin
    .from('onboarding_applications')
    .update({
      status: 'withdrawn',
      office_note: parsed.data.note,
      decided_by: gate.session.id,
      decided_at: now,
      guide_token: null,
      guide_token_expires_at: null,
    })
    .eq('id', row.id)
    .eq('status', row.status)
    .is('office_decision', null)
    .or(`approval_claim_at.is.null,approval_claim_at.lt.${staleBefore}`)
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!released || released.length !== 1) {
    return {
      ok: false,
      message:
        'This application moved while it was being released. Reload it and try again.',
    }
  }

  await writeOnboardingAudit(gate.session, {
    action: 'onboarding.withdraw',
    entityId: row.id,
    before: { status: row.status, office_decision: row.office_decision },
    after: { status: 'withdrawn', ref: row.ref, note: parsed.data.note },
    orgId: row.org_id,
  })

  revalidate(row.id)

  return {
    ok: true,
    message: `Released. ${row.institute_email} can start a new application; the record and its files were kept. No email was sent.`,
  }
}

/**
 * Release every application that has sat undecided for longer than the window
 * (default 30 days). This is the documented cleanup path in 0056; the function
 * is also safe to call from a nightly operator job.
 */
export async function expireAbandonedApplicationsAction(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = expireSchema.safeParse(input ?? {})
  if (!parsed.success) {
    return { ok: false, message: 'Choose a retention window of at least one day.' }
  }
  const olderThanDays = parsed.data.olderThanDays ?? 30

  const admin = createAdminClient()
  // 0068: the service role bypasses RLS, so an office/chair sweeps only its
  // active org. A platform super-admin keeps the intentional cross-tenant
  // cleanup (the one-argument form).
  const orgId = gate.session.isSuperAdmin ? null : gate.session.orgId
  const { data: released, error } = orgId
    ? await admin.rpc('expire_abandoned_onboarding', {
        p_older_than: `${olderThanDays} days`,
        p_org: orgId,
      })
    : await admin.rpc('expire_abandoned_onboarding', {
        p_older_than: `${olderThanDays} days`,
      })

  if (error) return { ok: false, message: error.message }

  const count = typeof released === 'number' ? released : 0

  await writeOnboardingAudit(gate.session, {
    action: 'onboarding.expire',
    entityId: null,
    after: { older_than_days: olderThanDays, released: count, org_id: orgId },
    // The sweep is scoped to the actor's org (0068); a platform run is org-less.
    orgId: gate.session.orgId,
  })

  revalidate()

  return {
    ok: true,
    message:
      count === 1
        ? `Released 1 abandoned application (older than ${olderThanDays} days). Its email is free again.`
        : `Released ${count} abandoned applications (older than ${olderThanDays} days). Their emails are free again.`,
  }
}

// ── Public form toggle ──────────────────────────────────────────────────────

export async function toggleOnboardingAction(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff()
  if (!gate.ok) return { ok: false, message: gate.message }

  // Office and chair review applications; opening or closing public
  // registration is a platform setting and mirrors the `0051` policy.
  if (!canTogglePublicOnboarding(gate.session.roles)) {
    return { ok: false, message: PUBLIC_ONBOARDING_TOGGLE_DENIAL }
  }

  const parsed = toggleSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Choose open or closed.' }

  const admin = createAdminClient()
  const { error } = await admin.from('feature_flags').upsert(
    {
      key: 'onboarding.enabled',
      enabled: parsed.data.enabled,
      description: 'Accept new applications from the public /join form.',
      updated_by: gate.session.id,
    },
    { onConflict: 'key' },
  )

  if (error) return { ok: false, message: error.message }

  await writeOnboardingAudit(gate.session, {
    action: 'onboarding.toggle',
    entityType: 'feature_flag',
    entityId: null,
    after: { key: 'onboarding.enabled', enabled: parsed.data.enabled },
    // `feature_flags` is a platform setting, so the actor's own org is the
    // only org this row may name.
    orgId: gate.session.orgId,
  })

  revalidate()

  return {
    ok: true,
    message: parsed.data.enabled
      ? 'The public form is open for new applications.'
      : 'The public form is closed.',
  }
}

// ── Delete (super administrator) ────────────────────────────────────────────

export async function removeOnboardingApplication(
  input: unknown,
): Promise<OnboardingActionResult> {
  const gate = await requireOnboardingStaff({ superAdminOnly: true })
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = removeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: 'Choose a valid application.' }

  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select('id, ref, full_name, institute_email, status, created_user_id, org_id')
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!row) return { ok: false, message: 'That application could not be found.' }
  if (!mayDecideApplication(gate.session, row.org_id)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }

  // Storage objects are deliberately left in place: the database record is the
  // index, and deleting files would make a mistake unrecoverable.
  const { error } = await admin.from('onboarding_applications').delete().eq('id', row.id)

  if (error) return { ok: false, message: error.message }

  await writeOnboardingAudit(gate.session, {
    action: 'onboarding.remove',
    entityId: row.id,
    before: {
      ref: row.ref,
      full_name: row.full_name,
      institute_email: row.institute_email,
      status: row.status,
      created_user_id: row.created_user_id,
    },
    after: null,
    orgId: row.org_id,
  })

  revalidate()

  return {
    ok: true,
    message: `Application ${row.ref ?? row.id.slice(0, 8)} deleted. Uploaded files were kept.`,
  }
}
