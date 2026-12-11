'use server'

import { randomBytes } from 'node:crypto'
import { z } from 'zod'

import { env, isEmailDomainAllowed } from '@/lib/env'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { isPrivileged, isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { canCreateRole } from '@/components/admin/permissions'
import { getEmailProvider } from '@/server/email'
import { normalizeActionLink } from '@/server/email/action-link'
import { portalAccessHtml, portalAccessText, PORTAL_URL } from '@/server/email/access-hint'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'

/**
 * Account administration, own-profile editing and advisor assignment.
 *
 * Creating an account uses the Auth admin API because it must set a temporary
 * password the user has never chosen. The password is generated, emailed once,
 * and never stored in plain text.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; message: string }

const ADMIN_ROLES: RoleKey[] = ['super_admin', 'office', 'chair']

type SessionWithMfa = SessionUser & {
  aal?: 'aal1' | 'aal2' | null
  mfaRequired?: boolean
}

async function hasRequiredAal(session: SessionWithMfa): Promise<boolean> {
  if (session.mfaRequired !== undefined) {
    return !(session.mfaRequired && session.aal !== 'aal2')
  }
  if (!isPrivileged(session.roles)) return true
  const supabase = await createClient()
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  return data?.currentLevel === 'aal2'
}

function randomPassword(): string {
  // 18 bytes → 24 base64url characters; uppercase + symbol added for policy.
  return `${randomBytes(18).toString('base64url')}Aa1!`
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

  if (!session.roles.some((role) => ADMIN_ROLES.includes(role))) {
    return { ok: false, message: 'You cannot create accounts.' }
  }

  if (isPrivileged(session.roles) && !(await hasRequiredAal(session))) {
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
  } else if (!canCreateRole(session.roles, role)) {
    return {
      ok: false,
      message: 'Your role cannot create an account with that role. Accounts are created below your own rank.',
    }
  }

  if (!isEmailDomainAllowed(parsed.data.email)) {
    return {
      ok: false,
      message: `Invitations are limited to ${env.allowedEmailDomains.join(', ')}.`,
    }
  }

  const password = randomPassword()
  const admin = createAdminClient()

  const { data: created, error: authError } = await admin.auth.admin.createUser({
    email: parsed.data.email,
    password,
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

  await admin
    .from('audit_log')
    .insert({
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
      },
    })
    .then(({ error: auditError }) => {
      if (auditError) {
        console.error('account.create audit write failed:', auditError.message)
      }
    })

  // The temporary password is the only thing that must reach the person.
  try {
    await getEmailProvider().send({
      to: [{ email: parsed.data.email, name: parsed.data.fullName }],
      subject: 'Your CQST Portal account',
      text:
        `An account has been created for you on the CQST Portal.\n\n` +
        `Email: ${parsed.data.email}\nTemporary password: ${password}\n\n` +
        `Sign in at ${PORTAL_URL}/login and change the password immediately.\n\n` +
        portalAccessText(),
      html:
        `<p>An account has been created for you on the <strong>CQST Portal</strong>.</p>` +
        `<p><strong>Email:</strong> ${parsed.data.email}<br>` +
        `<strong>Temporary password:</strong> <code>${password}</code></p>` +
        `<p>Sign in at <a href="${PORTAL_URL}/login">${PORTAL_URL}/login</a> ` +
        `and change the password immediately.</p>` +
        portalAccessHtml(),
    })
  } catch {
    // The account exists; report that the mail failed so the office can retry.
    return {
      ok: false,
      message:
        'Account created, but the email could not be sent. Reset the password to issue a link.',
    }
  }

  return { ok: true, message: `Account created. A temporary password was emailed to ${parsed.data.email}.` }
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

  if (!session.roles.some((role) => ADMIN_ROLES.includes(role))) {
    return { ok: false, message: 'You cannot change advisor assignments.' }
  }

  if (isPrivileged(session.roles) && !(await hasRequiredAal(session))) {
    return {
      ok: false,
      message: 'Complete two-factor authentication (AAL2) before changing advisor assignments.',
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

  const [{ data: studentProfile }, { data: advisorProfile }, { data: advisorRoles }, { data: currentPrimary }] =
    await Promise.all([
      supabase
        .from('profiles')
        .select('id, status')
        .eq('id', parsed.data.studentId)
        .maybeSingle(),
      supabase
        .from('profiles')
        .select('id, status')
        .eq('id', parsed.data.advisorId)
        .maybeSingle(),
      admin
        .from('user_roles')
        .select('role_key, expires_at')
        .eq('user_id', parsed.data.advisorId)
        .in('role_key', ['prof', 'chair']),
      supabase
        .from('advisor_assignments')
        .select('advisor_id')
        .eq('student_id', parsed.data.studentId)
        .eq('is_primary', true)
        .is('effective_to', null)
        .maybeSingle(),
    ])

  if (!studentProfile) {
    return { ok: false, message: 'That scholar account could not be found.' }
  }

  if (!advisorProfile || advisorProfile.status !== 'active') {
    return { ok: false, message: 'The selected advisor must be an active account.' }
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

  if (insertError) return { ok: false, message: insertError.message }

  await admin
    .from('audit_log')
    .insert({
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
    })
    .then(({ error: auditError }) => {
      if (auditError) {
        console.error('advisor.assign audit write failed:', auditError.message)
      }
    })

  return { ok: true, message: 'Advisor assigned.' }
}

const recoverySchema = z.object({ userId: z.uuid() })

type AccountAdministrator =
  | { ok: true; session: SessionUser }
  | { ok: false; message: string }

/**
 * Shared gate for credential actions. Reset and resend are limited to the
 * super administrator, the chair and the office — never the wider admin surface.
 */
async function loadAccountAdministrator(): Promise<AccountAdministrator> {
  const session = await requirePageAccess('/admin')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  if (!session.roles.some((role) => ADMIN_ROLES.includes(role))) {
    return { ok: false, message: 'You cannot manage account credentials.' }
  }

  if (isPrivileged(session.roles) && !(await hasRequiredAal(session))) {
    return {
      ok: false,
      message: 'Complete two-factor authentication (AAL2) before managing account credentials.',
    }
  }

  return { ok: true, session }
}

type RecoveryPurpose = 'reset' | 'welcome'

/**
 * Issues a single-use recovery link and emails it. No password is ever
 * generated, stored or returned to the caller: the person chooses their own.
 */
async function sendRecoveryEmail(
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
    .select('email, full_name')
    .eq('id', parsed.data.userId)
    .maybeSingle()

  if (!profile) return { ok: false, message: 'Account not found.' }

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

  try {
    await getEmailProvider().send({
      to: [{ email: profile.email, name: profile.full_name }],
      subject: isWelcome
        ? 'Your CQST Portal account is ready'
        : 'Reset your CQST Portal password',
      text: isWelcome
        ? `Hello ${name},\n\n` +
          `Your CQST Portal account is ready. Choose a password with this single-use link:\n` +
          `${link}\n\n` +
          `If you were not expecting this account, contact the CQST office.\n\n` +
          portalAccessText()
        : `A password reset was requested for your CQST Portal account.\n\n` +
          `Open this single-use link to choose a new password:\n${link}\n\n` +
          `If you did not ask for this, ignore the message; your password is unchanged.`,
      html: isWelcome
        ? `<p>Hello ${name},</p>` +
          `<p>Your <strong>CQST Portal</strong> account is ready. ` +
          `<a href="${link}">Choose a password</a> with this single-use link.</p>` +
          `<p>If you were not expecting this account, contact the CQST office.</p>` +
          portalAccessHtml()
        : `<p>A password reset was requested for your <strong>CQST Portal</strong> account.</p>` +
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
  return sendRecoveryEmail(userId, 'reset')
}

/** Super admin, chair or office: re-sends the welcome prompt as a recovery link. */
export async function resendWelcomeEmail(userId: string): Promise<ActionResult> {
  const guard = await loadAccountAdministrator()
  if (!guard.ok) return { ok: false, message: guard.message }
  return sendRecoveryEmail(userId, 'welcome')
}