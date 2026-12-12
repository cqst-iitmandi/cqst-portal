'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canCreateRole } from '@/components/admin/permissions'
import { affiliationText } from '@/components/onboarding/admin-copy'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { isFacultyRole, needsLinuxAccount, orgMemberTypeForRole, roleLabel } from '@/lib/onboarding'
import { isPrivileged, isRoleKey } from '@/lib/rbac'
import { encryptField } from '@/lib/secure-fields'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'
import { getEmailProvider } from '@/server/email'
import { normalizeActionLink } from '@/server/email/action-link'
import { brandedEmail } from '@/server/email/brand'
import { portalAccessText } from '@/server/email/access-hint'
import { loadOnboardingApplication } from '@/server/queries/onboarding'
import {
  canTogglePublicOnboarding,
  legacyRoleApprovalDenial,
  PUBLIC_ONBOARDING_TOGGLE_DENIAL,
} from '@/server/services/onboarding-admin-policy'
import {
  buildProvisioningScript,
  validateLinuxUsername,
  validateSshPublicKey,
} from '@/server/services/provisioning'
import type { OnboardingApplicationRow, TablesInsert } from '@/types/database'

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
  | { ok: true; message: string }
  | { ok: false; message: string }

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

type AdminGate =
  | { ok: true; session: SessionUser }
  | { ok: false; message: string }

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
  // outside the org plane.
  const platformAdmin = session.roles.includes('super_admin')
  const orgAdmin = session.orgs.some((org) => org.office || org.chair)
  const legacyAdmin =
    session.orgs.length === 0 &&
    session.orgId === null &&
    session.roles.some((role) => role === 'office' || role === 'chair')
  if (!platformAdmin && !orgAdmin && !legacyAdmin) {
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
      message: 'Complete two-factor authentication (AAL2) before deciding an application.',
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

/** `CQST/APP/2026/0001` is already a full tag; older rows may be a bare number. */
function subjectTag(ref: string): string {
  return ref.startsWith('CQST/') ? `[${ref}]` : `[CQST/APP/${ref}]`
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
      warning: 'The photograph has an unsupported extension; no directory avatar was created.',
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

async function sendApplicantWelcome(args: {
  email: string
  name: string
  ref: string
  link: string
}): Promise<void> {
  const { email, name, ref, link } = args
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p>Your application <strong>${escapeHtml(ref)}</strong> has been approved. ` +
    `Your CQST Portal account uses <strong>${escapeHtml(email)}</strong>.</p>` +
    `<p>Choose a password with the single-use link below. If it has expired, ` +
    `open the portal and request a reset, or ask the CQST office.</p>`

  await getEmailProvider().send({
    to: [{ email, name }],
    subject: `${subjectTag(ref)} Your CQST Portal account`,
    text:
      `Hello ${name},\n\n` +
      `Your application ${ref} has been approved.\n` +
      `Your CQST Portal account uses ${email}.\n\n` +
      `Choose a password with this single-use link:\n${link}\n\n` +
      `If the link has expired, open the portal and request a reset.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'Application approved',
      action: { label: 'Choose a password', url: link },
    }),
  })
}

async function sendApplicantRejection(args: {
  email: string
  name: string
  ref: string
  note: string
}): Promise<void> {
  const { email, name, ref, note } = args
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p>Your application <strong>${escapeHtml(ref)}</strong> was reviewed and ` +
    `could not be approved at this time.</p>` +
    `<p><strong>Recorded reason:</strong><br>${escapeHtml(note).replace(/\r?\n/g, '<br>')}</p>` +
    `<p>If you think this is a mistake, contact the CQST office with the reference above.</p>`

  await getEmailProvider().send({
    to: [{ email, name }],
    subject: `${subjectTag(ref)} Your application was not approved`,
    text:
      `Hello ${name},\n\n` +
      `Your application ${ref} was reviewed and could not be approved at this time.\n\n` +
      `Recorded reason: ${note}\n\n` +
      `If you think this is a mistake, contact the CQST office with the reference above.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'Application not approved',
      action: { label: 'Open the portal', url: `${env.appUrl}/login` },
    }),
  })
}

async function sendGuideWelcome(args: {
  email: string
  name: string
  memberName: string
  memberRole: string
  ref: string
}): Promise<void> {
  const { email, name, memberName, memberRole, ref } = args
  const bodyHtml =
    `<p>Hello ${escapeHtml(name)},</p>` +
    `<p><strong>${escapeHtml(memberName)}</strong> has joined CQST as ` +
    `${escapeHtml(memberRole)} and is recorded with you as their guide ` +
    `(application <strong>${escapeHtml(ref)}</strong>).</p>` +
    `<p>Their profile is now in your advisee list. Guide requests and committee ` +
    `work stay in the portal.</p>`

  await getEmailProvider().send({
    to: [{ email, name }],
    subject: `${subjectTag(ref)} New advisee: ${subjectSafe(memberName)}`,
    text:
      `Hello ${name},\n\n` +
      `${memberName} has joined CQST as ${memberRole} and is recorded with you as their guide ` +
      `(application ${ref}).\n\n` +
      `Their profile is now in your advisee list.\n\n` +
      portalAccessText(),
    html: brandedEmail(bodyHtml, {
      eyebrow: 'New advisee',
      action: { label: 'Open advisees', url: `${env.appUrl}/admin/advisees` },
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
  const { row, error: loadError } = await loadOnboardingApplication(applicationId)

  if (loadError) return { ok: false, message: loadError }
  if (!row) return { ok: false, message: 'That application could not be found.' }

  if (row.status !== 'office_review') {
    return { ok: false, message: 'Only an application under office review can be approved.' }
  }
  if (!row.email_verified_at) {
    return { ok: false, message: 'The applicant has not verified their email address yet.' }
  }
  if (row.office_decision !== null) {
    return { ok: false, message: 'This application already has an office decision.' }
  }

  // Mirror the account-creation hierarchy: an actor may approve only a role
  // strictly below their own, so the office cannot create a professor account.
  if (!isRoleKey(row.role_key)) {
    return { ok: false, message: 'This application holds an unknown role. Fix it before approving.' }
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
        message: 'Only a super administrator may approve a super administrator application.',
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
  const staleBefore = new Date(Date.now() - 15 * 60_000).toISOString()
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
  let userId: string | null = null
  let createdNewUser = false

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: row.institute_email,
    email_confirm: true,
    user_metadata: { full_name: row.full_name },
  })

  if (created?.user) {
    userId = created.user.id
    createdNewUser = true
  } else {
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
  }

  const discardNewUser = async () => {
    if (createdNewUser && userId) await admin.auth.admin.deleteUser(userId).catch(() => {})
  }

  if (row.linux_username) {
    const { data: clash } = await admin
      .from('profiles')
      .select('id')
      .ilike('linux_username', row.linux_username)
      .maybeSingle()

    if (clash && clash.id !== userId) {
      await discardNewUser()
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

  const { error: profileError } = await admin
    .from('profiles')
    // `org_id` is applied by 0045 but is not in the generated profile row type;
    // the cast documents that one extra, server-written column.
    .upsert(profileRow as TablesInsert<'profiles'>, { onConflict: 'id' })

  if (profileError) {
    await discardNewUser()
    return { ok: false, message: profileError.message }
  }

  // ── Org membership ────────────────────────────────────────────────────────
  // A profile home org is not authority; `org_memberships` is. Recording the
  // membership here is what lets the new account read its org under RLS and
  // hold a seat later. A failure is a warning: the account is already usable
  // through the legacy home-org fallback.
  if (orgId) {
    const { data: currentPrimary } = await admin
      .from('org_memberships')
      .select('id')
      .eq('user_id', userId)
      .eq('is_primary', true)
      .eq('status', 'active')
      .maybeSingle()

    const { error: membershipError } = await admin
      .from('org_memberships')
      .insert({
        org_id: orgId,
        user_id: userId,
        member_type: orgMemberTypeForRole(row.role_key),
        is_primary: !currentPrimary,
        status: 'active',
      })

    if (membershipError && membershipError.code !== '23505') {
      warnings.push(stepError(membershipError, 'Org membership') ?? '')
    }
  } else {
    warnings.push('No organisation was recorded; assign one before the account can act in an org.')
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
    await discardNewUser()
    return { ok: false, message: grantReadError.message }
  }

  if (!existingGrant) {
    const { error: grantError } = await admin.from('user_roles').insert({
      user_id: userId,
      role_key: row.role_key,
      granted_by: gate.session.id,
    })

    if (grantError) {
      await discardNewUser()
      return { ok: false, message: grantError.message }
    }
  }

  // ── Structure: group, guide, project, TA guide ────────────────────────────
  let finalGroupId: string | null = row.group_id

  if (isFacultyRole(row.role_key) && row.group_name) {
    const groupName = row.group_name.trim()
    const { data: existingGroup } = await admin
      .from('prof_groups')
      .select('id')
      .eq('advisor_id', userId)
      .maybeSingle()

    let groupId = existingGroup?.id ?? null
    let codeForInsert = groupCode

    if (groupCode) {
      const { data: byCode } = await admin
        .from('prof_groups')
        .select('id, advisor_id')
        .eq('code', groupCode)
        .maybeSingle()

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
        {
          project_id: row.project_id,
          user_id: userId,
          member_role: 'staff',
          status: 'active',
          joined_on: row.joined_on ?? today,
          approved_by: gate.session.id,
          approved_at: now,
        },
        { onConflict: 'project_id,user_id' },
      )
      if (error) warnings.push(stepError(error, 'Project membership') ?? '')
    }

    const taGuideId = row.ta_guide_id ?? row.guide_id

    if (taGuideId) {
      const { error } = await admin.from('ta_guide_history').insert({
        scholar_id: userId,
        ta_guide_id: taGuideId,
        effective_from: today,
        changed_by: gate.session.id,
        reason: 'Initial onboarding',
      })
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
        {
          scholar_id: userId,
          kind: committeeKind,
          created_by: gate.session.id,
        },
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
        const { data: existing } = await admin
          .from('projects')
          .select('id')
          .eq('code', project.code)
          .maybeSingle()

        if (existing) continue

        const { error } = await admin.from('projects').insert({
          code: project.code,
          title: project.title,
          agency: project.agency ?? null,
          pi_id: userId,
          status: 'active',
        })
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
        const { error } = await admin.from('server_provisioning').insert({
          user_id: userId,
          application_id: row.id,
          linux_username: row.linux_username,
          ssh_public_key: row.ssh_public_key,
          compute_tier: row.compute_tier,
          requested_resources: row.requested_resources,
          tools: row.tools,
          status: 'scripted',
          script,
        })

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
    })
    .eq('id', row.id)
    .eq('status', 'office_review')
    .is('office_decision', null)
    .select('id')

  if (updateError) {
    return {
      ok: false,
      message: `The account exists, but the application could not be marked approved: ${updateError.message}`,
    }
  }
  if (!decided || decided.length === 0) {
    return {
      ok: false,
      message:
        'The account was prepared, but another staff member closed the application first. Review the account list before retrying.',
    }
  }

  await admin
    .from('audit_log')
    .insert({
      actor_id: gate.session.id,
      actor_role: gate.session.primaryRole,
      action: 'onboarding.approve',
      entity_type: 'onboarding_application',
      entity_id: row.id,
      before: { status: row.status, office_decision: row.office_decision },
      after: {
        status: 'approved',
        ref: row.ref,
        role_key: row.role_key,
        user_id: userId,
        provisioning: provisioningStatus,
        note: note ?? null,
      },
    })
    .then(({ error }) => {
      if (error) console.error('onboarding.approve audit write failed:', error.message)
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
        })
      }
    } catch {
      warnings.push('The guide welcome email could not be sent.')
    }
  }

  revalidate(row.id)

  const warningText = [...warnings.filter(Boolean), mailWarning].filter(Boolean).join(' ')
  return {
    ok: true,
    message:
      `Approved. The portal account for ${row.institute_email} is active` +
      (provisioningStatus === 'scripted' ? ' and a provisioning script was generated.' : '.') +
      (warningText ? ` ${warningText}` : ''),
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
  const { row, error: loadError } = await loadOnboardingApplication(applicationId)

  if (loadError) return { ok: false, message: loadError }
  if (!row) return { ok: false, message: 'That application could not be found.' }

  if (row.office_decision !== null || row.status === 'approved' || row.status === 'rejected') {
    return { ok: false, message: 'This application already has a decision.' }
  }

  const now = new Date().toISOString()
  const { error } = await admin
    .from('onboarding_applications')
    .update({
      status: 'rejected',
      office_decision: 'rejected',
      office_note: note,
      decided_by: gate.session.id,
      decided_at: now,
    })
    .eq('id', row.id)
    .is('office_decision', null)

  if (error) return { ok: false, message: error.message }

  await admin
    .from('audit_log')
    .insert({
      actor_id: gate.session.id,
      actor_role: gate.session.primaryRole,
      action: 'onboarding.reject',
      entity_type: 'onboarding_application',
      entity_id: row.id,
      before: { status: row.status, office_decision: row.office_decision },
      after: { status: 'rejected', ref: row.ref, note },
    })
    .then(({ error: auditError }) => {
      if (auditError) console.error('onboarding.reject audit write failed:', auditError.message)
    })

  let mailWarning: string | null = null
  try {
    await sendApplicantRejection({
      email: row.institute_email,
      name: row.full_name,
      ref: applicationRef(row),
      note,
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

  await admin
    .from('audit_log')
    .insert({
      actor_id: gate.session.id,
      actor_role: gate.session.primaryRole,
      action: 'onboarding.toggle',
      entity_type: 'feature_flag',
      entity_id: null,
      before: null,
      after: { key: 'onboarding.enabled', enabled: parsed.data.enabled },
    })
    .then(({ error: auditError }) => {
      if (auditError) console.error('onboarding.toggle audit write failed:', auditError.message)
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
    .select('id, ref, full_name, institute_email, status, created_user_id')
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!row) return { ok: false, message: 'That application could not be found.' }

  // Storage objects are deliberately left in place: the database record is the
  // index, and deleting files would make a mistake unrecoverable.
  const { error } = await admin
    .from('onboarding_applications')
    .delete()
    .eq('id', row.id)

  if (error) return { ok: false, message: error.message }

  await admin
    .from('audit_log')
    .insert({
      actor_id: gate.session.id,
      actor_role: gate.session.primaryRole,
      action: 'onboarding.remove',
      entity_type: 'onboarding_application',
      entity_id: row.id,
      before: {
        ref: row.ref,
        full_name: row.full_name,
        institute_email: row.institute_email,
        status: row.status,
        created_user_id: row.created_user_id,
      },
      after: null,
    })
    .then(({ error: auditError }) => {
      if (auditError) console.error('onboarding.remove audit write failed:', auditError.message)
    })

  revalidate()

  return {
    ok: true,
    message: `Application ${row.ref ?? row.id.slice(0, 8)} deleted. Uploaded files were kept.`,
  }
}
