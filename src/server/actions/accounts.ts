'use server'

import { z } from 'zod'

import { env, isEmailDomainAllowed } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { orgMemberTypeForRole } from '@/lib/onboarding'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { canCreateRole } from '@/components/admin/permissions'
import { getEmailProvider } from '@/server/email'
import { normalizeActionLink } from '@/server/email/action-link'
import { portalAccessHtml, portalAccessText } from '@/server/email/access-hint'
import { emailOfficeLabel, emailPortalLabel, resolveEmailOrg } from '@/server/email/org-brand'
import { canManageOrg, hasRequiredAal } from '@/server/auth/authority'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'
import { sessionMayAdministerOrg } from '@/server/services/org-scope'

/**
 * Account administration, own-profile editing and advisor assignment.
 *
 * Creating an account never sets or emails a password. The person receives a
 * single-use recovery link and chooses their own credential.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; message: string }

/** Roles that decide the account-creation ceiling for a seat-only actor. */
function creationAuthorityRoles(session: SessionUser): RoleKey[] {
  if (session.roles.includes('super_admin')) return session.roles
  // A live seat carries its own rank even when the person's portal role is
  // lower: a seat-only office may create scholar accounts, a seat-only chair
  // may create professor and office accounts.
  if (session.isOrgChair) return ['chair']
  if (session.isOrgOffice) return ['office']
  return session.roles
}

const createSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  fullName: z.string().trim().min(2).max(160),
  role: z.string(),
  department: z.string().trim().max(120).optional(),
  /** Explicit acknowledgement for the one role that is not strictly below anyone. */
  confirmSuperAdmin: z.boolean().optional(),
})

export async function createAccount(input: unknown): Promise<ActionResult> {
  const session = await requirePageAccess('/admin/users/new')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  if (!canManageOrg(session)) {
    return { ok: false, message: 'You cannot create accounts.' }
  }

  if (!hasRequiredAal(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication (AAL2) before creating accounts.',
    }
  }

  const parsed = createSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  if (!isRoleKey(parsed.data.role)) {
    return { ok: false, message: 'Choose a valid role.' }
  }

  const role = parsed.data.role

  // Strict hierarchy: the new role must sit strictly below the actor's highest
  // role. `super_admin` is the one exception and needs an explicit confirmation,
  // because a second super administrator is never implied by rank.
  if (role === 'super_admin') {
    if (!session.roles.includes('super_admin')) {
      return { ok: false, message: 'Only a super administrator may create another one.' }
    }
    if (parsed.data.confirmSuperAdmin !== true) {
      return {
        ok: false,
        message: 'Confirm that you intend to create another super administrator.',
      }
    }
  } else if (!canCreateRole(creationAuthorityRoles(session), role)) {
    return {
      ok: false,
      message:
        'Your role cannot create an account with that role. Accounts are created below your own rank.',
    }
  }

  if (!isEmailDomainAllowed(parsed.data.email)) {
    return {
      ok: false,
      message: `Invitations are limited to ${env.allowedEmailDomains.join(', ')}.`,
    }
  }

  const admin = createAdminClient()

  // The account belongs to the org whose console created it. A platform
  // super_admin has no org of their own, so fall back to CQST (the only seeded
  // org). `org_id` is written explicitly: with no `auth.uid()` the column
  // default would resolve to CQST regardless of the caller.
  //
  // A second super_admin stays a platform account: no membership and a NULL
  // home org, which is what `app.active_org_id()` needs to keep it outside the
  // org plane (0045 §5).
  const platformAccount = role === 'super_admin'
  let orgId = session.orgId
  if (!platformAccount && !orgId) {
    const { data: cqst } = await admin
      .from('org_units')
      .select('id')
      .eq('code', 'CQST')
      .eq('active', true)
      .maybeSingle()
    orgId = cqst?.id ?? null
  }

  if (!platformAccount && !orgId) {
    return { ok: false, message: 'No organisation is available for the new account.' }
  }

  // No password is generated or transmitted. The person receives a single-use
  // recovery link and chooses their own password (PLAN §4.8.2).
  const { data: created, error: authError } = await admin.auth.admin.createUser({
    email: parsed.data.email,
    email_confirm: true,
    user_metadata: { full_name: parsed.data.fullName },
  })

  if (authError || !created.user) {
    return { ok: false, message: authError?.message ?? 'Could not create the account.' }
  }

  const userId = created.user.id

  const { error: profileError } = await admin.from('profiles').upsert(
    {
      id: userId,
      org_id: platformAccount ? null : orgId,
      email: parsed.data.email,
      full_name: parsed.data.fullName,
      department: parsed.data.department ?? null,
      role_title: ROLES[role].label,
      status: 'active',
      consent_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  )

  if (profileError) {
    await admin.auth.admin.deleteUser(userId).catch(() => {})
    return { ok: false, message: profileError.message }
  }

  const { error: roleError } = await admin.from('user_roles').insert({
    user_id: userId,
    role_key: role,
    granted_by: session.id,
  })

  if (roleError) {
    await admin.auth.admin.deleteUser(userId).catch(() => {})
    return { ok: false, message: roleError.message }
  }

  // `org_memberships` is the authority, not the profile home org. Without this
  // row the person can read their org through the legacy fallback but can never
  // hold a seat or appear in the office's member list. Fatal, like onboarding.
  if (!platformAccount && orgId) {
    const { error: membershipError } = await admin.from('org_memberships').insert({
      org_id: orgId,
      user_id: userId,
      member_type: orgMemberTypeForRole(role),
      is_primary: true,
      status: 'active',
    })

    if (membershipError) {
      await admin.auth.admin.deleteUser(userId).catch(() => {})
      return {
        ok: false,
        message:
          'The account was not created: its organisation membership could not be recorded.',
      }
    }
  }

  const { error: auditError } = await admin.from('audit_log').insert({
    actor_id: session.id,
    actor_role: session.primaryRole,
    action: 'account.create',
    entity_type: 'profile',
    entity_id: userId,
    before: null,
    after: {
      email: parsed.data.email,
      full_name: parsed.data.fullName,
      role_key: role,
      department: parsed.data.department ?? null,
      org_id: platformAccount ? null : orgId,
    },
    org_id: platformAccount ? null : orgId,
  })

  if (auditError) {
    // The account exists and is usable; report the missing trace, do not hide it.
    console.error('account.create audit write failed:', auditError.message)
  }

  // The welcome mail carries a single-use link, never a credential.
  const welcome = await sendRecoveryEmail(session, userId, 'welcome')
  if (!welcome.ok) {
    return {
      ok: false,
      message: `Account created, but the welcome email failed: ${welcome.message} Use "Reset password" to resend a link.`,
    }
  }

  return {
    ok: true,
    message: `Account created. A welcome link was emailed to ${parsed.data.email}.`,
  }
}

const profileSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  displayName: z.string().trim().max(160).optional(),
  department: z.string().trim().max(120).optional(),
  roleTitle: z.string().trim().max(120).optional(),
})

export async function updateOwnProfile(input: unknown): Promise<ActionResult> {
  const session = await requirePageAccess('/profile')
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can update their profile.' }
  }
  const parsed = profileSchema.safeParse(input)

  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('profiles')
    .update({
      full_name: parsed.data.fullName,
      display_name: parsed.data.displayName ?? null,
      department: parsed.data.department ?? null,
      role_title: parsed.data.roleTitle ?? null,
    })
    .eq('id', session.id)

  if (error) return { ok: false, message: error.message }
  return { ok: true, message: 'Profile updated.' }
}

const advisorSchema = z.object({
  studentId: z.uuid(),
  advisorId: z.uuid(),
  reason: z.string().trim().min(5).max(400),
})

/**
 * Sets the faculty advisor (guide) for a scholar. Ends any current primary
 * assignment and inserts the new one, so exactly one guide is active.
 */
export async function assignAdvisor(input: unknown): Promise<ActionResult> {
  const session = await requirePageAccess('/admin/advisees')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  if (!canManageOrg(session)) {
    return { ok: false, message: 'You cannot change advisor assignments.' }
  }

  if (!hasRequiredAal(session)) {
    return {
      ok: false,
      message:
        'Complete two-factor authentication (AAL2) before changing advisor assignments.',
    }
  }

  const parsed = advisorSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  if (parsed.data.studentId === parsed.data.advisorId) {
    return { ok: false, message: 'A scholar cannot be assigned as their own advisor.' }
  }

  const supabase = await createClient()
  const admin = createAdminClient()

  const [
    { data: studentProfile },
    { data: advisorProfile },
    { data: advisorRoles },
    { data: currentPrimary },
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, status, org_id')
      .eq('id', parsed.data.studentId)
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('id, status, org_id')
      .eq('id', parsed.data.advisorId)
      .maybeSingle(),
    admin
      .from('user_roles')
      .select('role_key, expires_at')
      .eq('user_id', parsed.data.advisorId)
      .in('role_key', ['prof', 'chair']),
    supabase
      .from('advisor_assignments')
      .select('id, advisor_id')
      .eq('student_id', parsed.data.studentId)
      .eq('is_primary', true)
      .is('effective_to', null)
      .maybeSingle(),
  ])

  if (!studentProfile) {
    return { ok: false, message: 'That scholar account could not be found.' }
  }

  // The service-role audit row and the guide link follow the *student's* org.
  // A chair of another org must not rewrite this scholar's guide (0060 §1/§3).
  if (!sessionMayAdministerOrg(session, studentProfile.org_id)) {
    return { ok: false, message: 'That scholar belongs to another organisation.' }
  }

  if (!advisorProfile || advisorProfile.status !== 'active') {
    return { ok: false, message: 'The selected advisor must be an active account.' }
  }

  // A guide is faculty of the same org: linking a professor of another org
  // would put this scholar's name in that org's advisee list.
  if (
    studentProfile.org_id &&
    advisorProfile.org_id &&
    advisorProfile.org_id !== studentProfile.org_id
  ) {
    return { ok: false, message: 'The selected advisor belongs to another organisation.' }
  }

  const hasLiveFacultyRole = (advisorRoles ?? []).some((row) => {
    if (!row.expires_at) return true
    const ms = Date.parse(row.expires_at)
    return Number.isNaN(ms) || ms > Date.now()
  })

  if (!hasLiveFacultyRole) {
    return {
      ok: false,
      message: 'The selected advisor must hold an active Professor or Chair role.',
    }
  }

  const today = new Date().toISOString().slice(0, 10)

  const { error: endError } = await supabase
    .from('advisor_assignments')
    .update({ effective_to: today })
    .eq('student_id', parsed.data.studentId)
    .eq('is_primary', true)
    .is('effective_to', null)

  if (endError) return { ok: false, message: endError.message }

  const { error: insertError } = await supabase.from('advisor_assignments').insert({
    student_id: parsed.data.studentId,
    advisor_id: parsed.data.advisorId,
    is_primary: true,
    effective_from: today,
    created_by: session.id,
  })

  if (insertError) {
    // The two writes are not one SQL transaction. Re-open the previous primary
    // rather than leaving the scholar with no guide (M2).
    if (currentPrimary) {
      const { error: reopenError } = await supabase
        .from('advisor_assignments')
        .update({ effective_to: null })
        .eq('id', currentPrimary.id)

      if (reopenError) {
        console.error(
          'advisor re-open after failed assignment failed:',
          reopenError.message,
        )
      }
    }

    return { ok: false, message: insertError.message }
  }

  const { error: auditError } = await admin.from('audit_log').insert({
    actor_id: session.id,
    actor_role: session.primaryRole,
    action: 'advisor.assign',
    entity_type: 'profile',
    entity_id: parsed.data.studentId,
    before: { advisor_id: currentPrimary?.advisor_id ?? null },
    after: {
      advisor_id: parsed.data.advisorId,
      reason: parsed.data.reason,
    },
    // The audit row describes the scholar's record, so it carries the scholar's
    // org - not the actor's active org (0060 §1).
    org_id: studentProfile.org_id ?? (session.isSuperAdmin ? null : session.orgId),
  })

  if (auditError) {
    console.error('advisor.assign audit write failed:', auditError.message)
    return {
      ok: true,
      message: 'Advisor assigned. The audit entry could not be recorded.',
    }
  }

  return { ok: true, message: 'Advisor assigned.' }
}

const recoverySchema = z.object({ userId: z.uuid() })

type AccountAdministrator =
  { ok: true; session: SessionUser } | { ok: false; message: string }

/**
 * Shared gate for credential actions. Reset and resend are limited to the
 * super administrator, the chair and the office — never the wider admin surface.
 */
async function loadAccountAdministrator(): Promise<AccountAdministrator> {
  const session = await requirePageAccess('/admin')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  if (!canManageOrg(session)) {
    return { ok: false, message: 'You cannot manage account credentials.' }
  }

  if (!hasRequiredAal(session)) {
    return {
      ok: false,
      message:
        'Complete two-factor authentication (AAL2) before managing account credentials.',
    }
  }

  return { ok: true, session }
}

type RecoveryPurpose = 'reset' | 'welcome'

/**
 * Issues a single-use recovery link and emails it. No password is ever
 * generated, stored or returned to the caller: the person chooses their own.
 * The issuance is audited (M10): a credential link must have a trace of who
 * issued it and for whom.
 */
async function sendRecoveryEmail(
  actor: SessionUser,
  userId: string,
  purpose: RecoveryPurpose,
): Promise<ActionResult> {
  const parsed = recoverySchema.safeParse({ userId })
  if (!parsed.success) {
    return { ok: false, message: 'Unknown account.' }
  }

  const admin = createAdminClient()
  const { data: profile } = await admin
    .from('profiles')
    .select('email, full_name, org_id')
    .eq('id', parsed.data.userId)
    .maybeSingle()

  if (!profile) return { ok: false, message: 'Account not found.' }

  // The service role reads any profile by id; the console may only issue a
  // credential link for an account in an org it administers (0060 §3).
  if (!sessionMayAdministerOrg(actor, profile.org_id)) {
    return { ok: false, message: 'That account belongs to another organisation.' }
  }

  // The credential audit row describes the target account, so it carries the
  // target's org; a platform account (NULL home org) stays a platform row.
  const auditOrgId = profile.org_id ?? (actor.isSuperAdmin ? null : actor.orgId)

  const { data, error } = await admin.auth.admin.generateLink({
    type: 'recovery',
    email: profile.email,
    options: { redirectTo: `${env.appUrl}/auth/callback?next=/reset-password` },
  })

  const link = data?.properties?.action_link
    ? normalizeActionLink(data.properties.action_link)
    : null

  if (error || !link) {
    return { ok: false, message: error?.message ?? 'Could not create a recovery link.' }
  }

  const name = profile.full_name?.trim() || profile.email
  const isWelcome = purpose === 'welcome'
  // The message belongs to the account's own org; a platform account (no home
  // org) gets the neutral "Portal" label, never CQST's.
  const org = await resolveEmailOrg({ orgId: profile.org_id })
  const portalLabel = emailPortalLabel(org)
  const officeLabel = emailOfficeLabel(org)

  try {
    await getEmailProvider().send({
      to: [{ email: profile.email, name: profile.full_name }],
      subject: isWelcome
        ? `Your ${portalLabel} account is ready`
        : `Reset your ${portalLabel} password`,
      text: isWelcome
        ? `Hello ${name},\n\n` +
          `Your ${portalLabel} account is ready. Choose a password with this single-use link:\n` +
          `${link}\n\n` +
          `If you were not expecting this account, contact ${officeLabel}.\n\n` +
          portalAccessText()
        : `A password reset was requested for your ${portalLabel} account.\n\n` +
          `Open this single-use link to choose a new password:\n${link}\n\n` +
          `If you did not ask for this, ignore the message; your password is unchanged.`,
      html: isWelcome
        ? `<p>Hello ${escapeHtml(name)},</p>` +
          `<p>Your <strong>${escapeHtml(portalLabel)}</strong> account is ready. ` +
          `<a href="${link}">Choose a password</a> with this single-use link.</p>` +
          `<p>If you were not expecting this account, contact ${escapeHtml(officeLabel)}.</p>` +
          portalAccessHtml()
        : `<p>A password reset was requested for your <strong>${escapeHtml(portalLabel)}</strong> account.</p>` +
          `<p><a href="${link}">Choose a new password</a> (single use).</p>` +
          `<p>If you did not ask for this, ignore the message; your password is unchanged.</p>`,
    })
  } catch {
    return {
      ok: false,
      message: isWelcome
        ? 'Welcome link created, but the email could not be sent.'
        : 'Reset link created, but the email could not be sent.',
    }
  }

  // The audit row is awaited, not floated: on a serverless runtime a detached
  // promise can be dropped after the response (M10). A failure is reported in
  // the message, never hidden.
  const { error: auditError } = await createAdminClient()
    .from('audit_log')
    .insert({
      actor_id: actor.id,
      actor_role: actor.primaryRole,
      action: isWelcome ? 'account.credential.welcome' : 'account.credential.reset',
      entity_type: 'profile',
      entity_id: parsed.data.userId,
      before: null,
      after: { email: profile.email, purpose },
      org_id: auditOrgId,
    })

  if (auditError) {
    console.error('credential audit write failed:', auditError.message)
    return {
      ok: true,
      message: `${isWelcome ? 'Welcome email' : 'Reset link'} sent to ${profile.email}. The audit entry could not be recorded.`,
    }
  }

  return {
    ok: true,
    message: isWelcome
      ? `Welcome email sent to ${profile.email}.`
      : `Reset link emailed to ${profile.email}.`,
  }
}

/** Super admin, chair or office: emails a single-use password reset link. */
export async function resetAccountPassword(userId: string): Promise<ActionResult> {
  const guard = await loadAccountAdministrator()
  if (!guard.ok) return { ok: false, message: guard.message }
  return sendRecoveryEmail(guard.session, userId, 'reset')
}

/** Super admin, chair or office: re-sends the welcome prompt as a recovery link. */
export async function resendWelcomeEmail(userId: string): Promise<ActionResult> {
  const guard = await loadAccountAdministrator()
  if (!guard.ok) return { ok: false, message: guard.message }
  return sendRecoveryEmail(guard.session, userId, 'welcome')
}
