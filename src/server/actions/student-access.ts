'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canCreateRole } from '@/components/admin/permissions'
import { UNCONDITIONAL_ROLES } from '@/lib/access'
import { roleLabel } from '@/lib/onboarding'
import { createAdminClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { canManageOrg, hasRequiredAal } from '@/server/auth/authority'
import type { SessionUser } from '@/server/auth/session'
import { externalInternAccountProblem } from '@/server/services/onboarding-admin-policy'
import { sessionMayAdministerOrg } from '@/server/services/org-scope'
import {
  endMembershipWindow,
  extendMembershipWindow,
  summariseLiveAssignments,
  type LiveAssignmentWindow,
} from '@/server/services/student-membership'
import type { InternshipKind, Json, OrgMemberType } from '@/types/database'

/**
 * Office-managed MTP and internship assignments (0049).
 *
 * A course-based student's portal access is exactly this record. The office
 * creates the assignment, the org membership end date and the role grant
 * together; it never creates a mailbox, never sets a password and never deletes
 * the account. Ending or extending an assignment only moves dates and status,
 * so the audit trail and the person's history survive.
 *
 * The actor is checked here first; the service-role client then performs writes
 * that span profiles, roles, memberships and the assignment in one call. The
 * RLS policies in 0049 remain the authority for every later direct write.
 */

export type StudentAccessResult =
  { ok: true; message: string } | { ok: false; message: string }

type AdminGate = { ok: true; session: SessionUser } | { ok: false; message: string }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/** Midnight after `day`, as the role-expiry instant. */
function expiryInstant(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString()
}

async function requireStudentAdmin(): Promise<AdminGate> {
  const session = await requirePageAccess('/admin/students')

  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  // Seat authority, exactly like the policies in 0045/0052. The old local
  // `legacyAdmin` branch required `orgId === null`, which never happens for a
  // non-super-admin, so it was dead code (audit 04 M5).
  if (!canManageOrg(session)) {
    return {
      ok: false,
      message:
        'Only the CQST office, the chair or an administrator may manage student access.',
    }
  }

  if (!hasRequiredAal(session)) {
    return {
      ok: false,
      message:
        'Complete two-factor authentication (AAL2) before changing student access.',
    }
  }

  return { ok: true, session }
}

const createMtpSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter the student’s email.')),
  role: z.enum(['btech', 'msc']),
  guideEmail: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email('Enter the guide’s CQST email.')),
  term: z.string().trim().min(2, 'Enter the academic term.').max(40),
  title: z.string().trim().min(3, 'Enter the project title.').max(300),
  startsOn: z.string().refine(isIsoDate, 'Enter a valid start date.'),
  endsOn: z.string().refine(isIsoDate, 'Enter a valid end date.'),
})

const createInternshipSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter the intern’s email.')),
  kind: z.enum(['external', 'internal']),
  /** Required only when the external intern has no CQST account yet. */
  fullName: z.string().trim().min(2, 'Enter the intern’s full name.').max(160).optional(),
  /** The intern's home institution, required when the account is created here. */
  institution: z
    .string()
    .trim()
    .min(2, 'Enter the intern’s institution.')
    .max(160)
    .optional(),
  supervisorEmail: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email('Enter the supervisor’s CQST email.')),
  title: z.string().trim().min(3, 'Enter the internship title.').max(300),
  startsOn: z.string().refine(isIsoDate, 'Enter a valid start date.'),
  endsOn: z.string().refine(isIsoDate, 'Enter a valid end date.'),
  stipendAmount: z.coerce.number().min(0).max(10_000_000).optional(),
  notes: z.string().trim().max(2000).optional(),
})

const extendSchema = z.object({
  kind: z.enum(['mtp', 'internship']),
  id: z.uuid('Choose a valid assignment.'),
  endsOn: z.string().refine(isIsoDate, 'Enter a valid end date.'),
})

const endSchema = z.object({
  kind: z.enum(['mtp', 'internship']),
  id: z.uuid('Choose a valid assignment.'),
  outcome: z.enum(['complete', 'cancel']),
})

type Admin = ReturnType<typeof createAdminClient>

/**
 * The service client reads and writes any org. Every assignment action must
 * therefore prove the actor administers the record's org before touching it;
 * this is the action-layer twin of the RLS predicate in 0049/0060.
 */
const OTHER_ORG_DENIAL = 'That assignment belongs to another organisation.'

function mayManageAssignmentOrg(session: SessionUser, orgId: string | null): boolean {
  return sessionMayAdministerOrg(session, orgId)
}

async function resolveOrg(
  admin: Admin,
  session: SessionUser,
  profileOrgId: string | null,
): Promise<string | null> {
  if (profileOrgId) return profileOrgId
  if (session.orgId) return session.orgId
  const { data } = await admin
    .from('org_units')
    .select('id')
    .eq('code', 'CQST')
    .maybeSingle()
  return data?.id ?? null
}

async function findActiveProfile(
  admin: Admin,
  email: string,
): Promise<{ id: string; orgId: string | null; fullName: string } | null> {
  const { data } = await admin
    .from('profiles')
    .select('id, org_id, full_name, status')
    .eq('email', email)
    .maybeSingle()

  if (!data || data.status !== 'active') return null
  return { id: data.id, orgId: data.org_id, fullName: data.full_name }
}

async function isLiveFaculty(admin: Admin, userId: string): Promise<boolean> {
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)
    .in('role_key', ['prof', 'chair'])

  const now = Date.now()
  return (data ?? []).some(
    (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
  )
}

async function isSuperAdmin(admin: Admin, userId: string): Promise<boolean> {
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)
    .eq('role_key', 'super_admin')

  const now = Date.now()
  return (data ?? []).some(
    (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
  )
}

/**
 * Grant the course role, optionally with an expiry. A btech/msc role has no
 * expiry: the assignment date is the boundary. An `intern` role expires the day
 * after the internship, so a stale grant cannot outlive the record.
 */
async function ensureCourseRole(
  admin: Admin,
  userId: string,
  role: 'btech' | 'msc' | 'intern',
  expiresOn: string | null,
  grantedBy: string,
): Promise<string | null> {
  const expiresAt = expiresOn ? expiryInstant(expiresOn) : null

  const { data: existing, error: readError } = await admin
    .from('user_roles')
    .select('role_key')
    .eq('user_id', userId)
    .eq('role_key', role)
    .maybeSingle()

  if (readError) return readError.message

  if (existing) {
    const { error } = await admin
      .from('user_roles')
      .update({
        expires_at: expiresAt,
        granted_by: grantedBy,
        granted_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('role_key', role)
    return error?.message ?? null
  }

  const { error } = await admin.from('user_roles').insert({
    user_id: userId,
    role_key: role,
    granted_by: grantedBy,
    expires_at: expiresAt,
  })
  return error?.message ?? null
}

/**
 * A live role that keeps org access without an assignment. `UNCONDITIONAL_ROLES`
 * is the same list `app.has_active_student_access()` uses, so an internal
 * internship can never narrow a scholar's membership (audit 04 M1).
 */
async function liveProgrammeRole(
  admin: Admin,
  userId: string,
): Promise<{ has: boolean; error: string | null }> {
  const { data, error } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)

  if (error) return { has: false, error: error.message }
  const now = Date.now()
  const live = (data ?? []).filter(
    (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
  )
  return {
    has: live.some((row) =>
      (UNCONDITIONAL_ROLES as readonly string[]).includes(row.role_key),
    ),
    error: null,
  }
}

/** Every active MTP/internship for one person in one org, as a flat list. */
async function liveAssignmentRows(
  admin: Admin,
  personId: string,
  orgId: string,
): Promise<{
  rows: Array<{ id: string; startsOn: string; endsOn: string | null }>
  error: string | null
}> {
  const [{ data: mtp, error: mtpError }, { data: internships, error: internshipError }] =
    await Promise.all([
      admin
        .from('mtp_students')
        .select('id, starts_on, ends_on')
        .eq('student_id', personId)
        .eq('org_id', orgId)
        .eq('status', 'active'),
      admin
        .from('internships')
        .select('id, starts_on, ends_on')
        .eq('person_id', personId)
        .eq('org_id', orgId)
        .eq('status', 'active'),
    ])

  if (mtpError) return { rows: [], error: mtpError.message }
  if (internshipError) return { rows: [], error: internshipError.message }

  return {
    rows: [...(mtp ?? []), ...(internships ?? [])].map((row) => ({
      id: row.id,
      startsOn: row.starts_on,
      endsOn: row.ends_on,
    })),
    error: null,
  }
}

/**
 * Membership carries the org scope and the end date. Access after `effective_to`
 * fails in `app.is_org_member()` even before the assignment row is consulted.
 *
 * A programme/staff member is never narrowed by an assignment — the row is only
 * ensured to exist. For a course-based student the window is extended on create
 * and recomputed from every remaining live assignment on close; `0065`'s trigger
 * performs the same calculation, so the action and Postgres agree.
 */
async function syncMembership(
  admin: Admin,
  input: {
    mode: 'extend' | 'end'
    userId: string
    orgId: string
    memberType: OrgMemberType
    startsOn: string
    endsOn: string | null
    today: string
    remaining?: LiveAssignmentWindow
  },
): Promise<string | null> {
  const role = await liveProgrammeRole(admin, input.userId)
  if (role.error) return role.error

  const { data: existing, error: readError } = await admin
    .from('org_memberships')
    .select('id, effective_from, effective_to, member_type')
    .eq('org_id', input.orgId)
    .eq('user_id', input.userId)
    .eq('status', 'active')
    .maybeSingle()

  if (readError) return readError.message

  if (role.has) {
    if (existing) return null
    const { count: primaryCount } = await admin
      .from('org_memberships')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', input.userId)
      .eq('is_primary', true)
      .eq('status', 'active')
    const { error } = await admin.from('org_memberships').insert({
      org_id: input.orgId,
      user_id: input.userId,
      member_type: input.memberType,
      is_primary: (primaryCount ?? 0) === 0,
      status: 'active',
      effective_from: input.startsOn,
      effective_to: null,
    })
    return error?.message ?? null
  }

  const window =
    input.mode === 'extend'
      ? extendMembershipWindow({
          existingFrom: existing?.effective_from ?? null,
          existingTo: existing?.effective_to ?? null,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
        })
      : endMembershipWindow({
          existingFrom: existing?.effective_from ?? null,
          live: input.remaining ?? {
            hasLive: false,
            openEnded: false,
            latestEnd: null,
          },
          today: input.today,
        })

  if (existing) {
    const { error } = await admin
      .from('org_memberships')
      .update({
        effective_from: window.effectiveFrom,
        effective_to: window.effectiveTo,
        member_type: input.memberType,
      })
      .eq('id', existing.id)
    return error?.message ?? null
  }

  const { count } = await admin
    .from('org_memberships')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', input.userId)
    .eq('status', 'active')
    .is('effective_to', null)

  const { error } = await admin.from('org_memberships').insert({
    org_id: input.orgId,
    user_id: input.userId,
    member_type: input.memberType,
    is_primary: (count ?? 0) === 0,
    status: 'active',
    effective_from: window.effectiveFrom,
    effective_to: window.effectiveTo,
  })
  return error?.message ?? null
}

function audit(
  admin: Admin,
  session: SessionUser,
  action: string,
  entityType: string,
  entityId: string,
  orgId: string | null,
  after: Json,
): void {
  void admin
    .from('audit_log')
    .insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before: null,
      after,
      org_id: orgId,
    })
    .then(({ error }) => {
      if (error) console.error(`${action} audit write failed:`, error.message)
    })
}

function revalidate() {
  revalidatePath('/admin/students')
  revalidatePath('/admin/users')
}

function failure(prefix: string, message: string | null): StudentAccessResult {
  return { ok: false, message: `${prefix}: ${message ?? 'unknown error'}` }
}

// ── Create ──────────────────────────────────────────────────────────────────

export async function createMtpAssignment(input: unknown): Promise<StudentAccessResult> {
  const gate = await requireStudentAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }
  const { session } = gate

  const parsed = createMtpSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }
  const data = parsed.data

  if (data.endsOn < data.startsOn) {
    return { ok: false, message: 'The end date cannot be before the start date.' }
  }

  if (!canCreateRole(session.roles, data.role)) {
    return { ok: false, message: 'Your role cannot create that account type.' }
  }

  const admin = createAdminClient()
  const student = await findActiveProfile(admin, data.email)
  if (!student) {
    return {
      ok: false,
      message:
        'No active account uses that email. Create the account first under Administration → New account with the B.Tech or M.Sc. role, then return here.',
    }
  }

  if (await isSuperAdmin(admin, student.id)) {
    return {
      ok: false,
      message: 'A platform super administrator cannot be given an MTP.',
    }
  }

  const { data: guide } = await admin
    .from('profiles')
    .select('id, status, org_id')
    .eq('email', data.guideEmail)
    .maybeSingle()

  if (!guide || guide.status !== 'active' || !(await isLiveFaculty(admin, guide.id))) {
    return { ok: false, message: 'The guide must be an active CQST professor.' }
  }

  const orgId = await resolveOrg(admin, session, student.orgId)
  if (!orgId)
    return { ok: false, message: 'No organisation resolved for this assignment.' }

  // The MTP row is written into the student's org. An office of another org
  // must not create it (the service role would otherwise write across tenants).
  if (!mayManageAssignmentOrg(session, orgId)) {
    return { ok: false, message: OTHER_ORG_DENIAL }
  }

  // A guide from another org would put this student's name in that org's
  // advisee view, so the guide must share the assignment's org.
  if (guide.org_id && guide.org_id !== orgId) {
    return { ok: false, message: 'The guide belongs to another organisation.' }
  }

  const { count: liveCount } = await admin
    .from('mtp_students')
    .select('id', { count: 'exact', head: true })
    .eq('student_id', student.id)
    .eq('term', data.term)
    .eq('status', 'active')

  if ((liveCount ?? 0) > 0) {
    return {
      ok: false,
      message: `${student.fullName} already has an active MTP for ${data.term}. Extend or end it first.`,
    }
  }

  const roleError = await ensureCourseRole(admin, student.id, data.role, null, session.id)
  if (roleError) return failure('Could not grant the student role', roleError)

  const membershipError = await syncMembership(admin, {
    mode: 'extend',
    userId: student.id,
    orgId,
    memberType: 'scholar',
    startsOn: data.startsOn,
    endsOn: data.endsOn,
    today: todayIST(),
  })
  if (membershipError) return failure('Could not set the org membership', membershipError)

  const { data: created, error } = await admin
    .from('mtp_students')
    .insert({
      org_id: orgId,
      student_id: student.id,
      guide_id: guide.id,
      term: data.term,
      title: data.title,
      starts_on: data.startsOn,
      ends_on: data.endsOn,
      status: 'active',
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !created)
    return failure('Could not record the MTP', error?.message ?? null)

  audit(admin, session, 'student_access.mtp.create', 'mtp_student', created.id, orgId, {
    student_id: student.id,
    guide_id: guide.id,
    role: data.role,
    term: data.term,
    starts_on: data.startsOn,
    ends_on: data.endsOn,
  })

  revalidate()
  return {
    ok: true,
    message: `MTP recorded for ${student.fullName}. Access ends on ${data.endsOn}.`,
  }
}

export async function createInternship(input: unknown): Promise<StudentAccessResult> {
  const gate = await requireStudentAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }
  const { session } = gate

  const parsed = createInternshipSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }
  const data = parsed.data

  if (data.endsOn < data.startsOn) {
    return { ok: false, message: 'The end date cannot be before the start date.' }
  }

  const role: 'intern' | null = data.kind === 'external' ? 'intern' : null
  if (role && !canCreateRole(session.roles, role)) {
    return { ok: false, message: 'Your role cannot create an intern account type.' }
  }

  const admin = createAdminClient()
  let intern = await findActiveProfile(admin, data.email)
  let createdAccountUserId: string | null = null

  if (!intern) {
    // A genuine external intern (another university, a summer visitor) has no
    // IIT address, so the account cannot come from New account or the public
    // form. This is the one narrow path that creates an identity from a
    // non-institute address: `intern` only, through this office screen, with a
    // name, a home institution and the internship dates that end the access.
    const problem = externalInternAccountProblem({
      kind: data.kind,
      email: data.email,
      fullName: data.fullName,
      institution: data.institution,
    })
    if (problem) return { ok: false, message: problem }

    const { data: collision } = await admin
      .from('profiles')
      .select('id, status')
      .eq('email', data.email)
      .maybeSingle()

    if (collision) {
      return {
        ok: false,
        message: `That email already has a ${collision.status} account. Resolve it in Accounts before recording the internship.`,
      }
    }

    const orgId = await resolveOrg(admin, session, null)
    if (!orgId)
      return { ok: false, message: 'No organisation resolved for this assignment.' }
    if (!mayManageAssignmentOrg(session, orgId)) {
      return { ok: false, message: OTHER_ORG_DENIAL }
    }

    const fullName = data.fullName?.trim() ?? ''
    const institution = data.institution?.trim() ?? ''

    const { data: authUser, error: authError } = await admin.auth.admin.createUser({
      email: data.email,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    })

    if (authError || !authUser?.user) {
      return {
        ok: false,
        message: `The intern account could not be created: ${authError?.message ?? 'no account was returned'}`,
      }
    }

    createdAccountUserId = authUser.user.id

    // A portal identity and a profile, never a mailbox. The affiliation is
    // "other" with the institution in `affiliation_other`, because there is no
    // institute unit to derive it from; org authority is the membership below.
    const { error: profileError } = await admin.from('profiles').insert({
      id: createdAccountUserId,
      email: data.email,
      full_name: fullName,
      role_title: roleLabel('intern'),
      department: institution,
      affiliation: 'other',
      affiliation_other: institution,
      joined_on: data.startsOn,
      tenure_end: data.endsOn,
      org_id: orgId,
    })

    if (profileError) {
      await admin.auth.admin.deleteUser(createdAccountUserId).catch(() => {})
      return {
        ok: false,
        message: `The intern profile could not be created: ${profileError.message}`,
      }
    }

    intern = { id: createdAccountUserId, orgId, fullName }
  }

  // Every failure after the account exists removes it again, so a rejected
  // assignment never leaves a live profile on an external address.
  const fail = async (message: string): Promise<StudentAccessResult> => {
    if (createdAccountUserId) {
      await admin.auth.admin.deleteUser(createdAccountUserId).catch(() => {})
      createdAccountUserId = null
    }
    return { ok: false, message }
  }

  if (await isSuperAdmin(admin, intern.id)) {
    return fail('A platform super administrator cannot be given an internship.')
  }

  if (role === null) {
    // An internal internship sits on top of an existing CQST programme role.
    const { data: courseRole } = await admin
      .from('user_roles')
      .select('role_key, expires_at')
      .eq('user_id', intern.id)
      .in('role_key', [
        'btech',
        'msc',
        'mtech',
        'mtech_coursework',
        'phd',
        'iphd',
        'joint_phd',
      ])
    const now = Date.now()
    const live = (courseRole ?? []).some(
      (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
    )
    if (!live) {
      return fail(
        'An internal internship needs a live CQST student role. For an outside intern choose “External”.',
      )
    }
  }

  const { data: supervisor } = await admin
    .from('profiles')
    .select('id, status, org_id')
    .eq('email', data.supervisorEmail)
    .maybeSingle()

  if (
    !supervisor ||
    supervisor.status !== 'active' ||
    !(await isLiveFaculty(admin, supervisor.id))
  ) {
    return fail('The supervisor must be an active CQST professor.')
  }

  const orgId = await resolveOrg(admin, session, intern.orgId)
  if (!orgId) return fail('No organisation resolved for this assignment.')

  if (!mayManageAssignmentOrg(session, orgId)) {
    return fail(OTHER_ORG_DENIAL)
  }

  // Same rule as the MTP guide: the supervisor must share the intern's org.
  if (supervisor.org_id && supervisor.org_id !== orgId) {
    return fail('The supervisor belongs to another organisation.')
  }

  const { count: liveCount } = await admin
    .from('internships')
    .select('id', { count: 'exact', head: true })
    .eq('person_id', intern.id)
    .eq('status', 'active')

  if ((liveCount ?? 0) > 0) {
    return fail(
      `${intern.fullName} already has an active internship. Extend or end it first.`,
    )
  }

  if (role) {
    const roleError = await ensureCourseRole(
      admin,
      intern.id,
      role,
      data.endsOn,
      session.id,
    )
    if (roleError) return fail(`Could not grant the intern role: ${roleError}`)
  }

  const memberType: OrgMemberType = role === 'intern' ? 'intern' : 'scholar'
  const membershipError = await syncMembership(admin, {
    mode: 'extend',
    userId: intern.id,
    orgId,
    memberType,
    startsOn: data.startsOn,
    endsOn: data.endsOn,
    today: todayIST(),
  })
  if (membershipError) return fail(`Could not set the org membership: ${membershipError}`)

  const { data: created, error } = await admin
    .from('internships')
    .insert({
      org_id: orgId,
      person_id: intern.id,
      kind: data.kind as InternshipKind,
      supervisor_id: supervisor.id,
      title: data.title,
      starts_on: data.startsOn,
      ends_on: data.endsOn,
      status: 'active',
      stipend_amount: data.stipendAmount ?? null,
      notes: data.notes ?? null,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !created) {
    return fail(`Could not record the internship: ${error?.message ?? 'unknown error'}`)
  }

  audit(
    admin,
    session,
    'student_access.internship.create',
    'internship',
    created.id,
    orgId,
    {
      person_id: intern.id,
      kind: data.kind,
      supervisor_id: supervisor.id,
      starts_on: data.startsOn,
      ends_on: data.endsOn,
      email: data.email,
      created_account: createdAccountUserId !== null,
      institution: data.institution ?? null,
    },
  )

  revalidate()

  if (createdAccountUserId) {
    return {
      ok: true,
      message:
        `Internship recorded for ${intern.fullName}. An intern account was created on ${data.email} ` +
        `(no mailbox) and access ends on ${data.endsOn}. Send a password link from Accounts when the intern is ready to sign in.`,
    }
  }

  return {
    ok: true,
    message:
      data.kind === 'external'
        ? `Internship recorded for ${intern.fullName}. Intern access ends on ${data.endsOn}.`
        : `Internal internship recorded for ${intern.fullName}.`,
  }
}

// ── Extend / end ────────────────────────────────────────────────────────────

export async function extendAssignment(input: unknown): Promise<StudentAccessResult> {
  const gate = await requireStudentAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }
  const { session } = gate

  const parsed = extendSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }
  const data = parsed.data

  const admin = createAdminClient()
  const table = data.kind === 'mtp' ? 'mtp_students' : 'internships'

  if (data.kind === 'mtp') {
    const { data: row, error } = await admin
      .from('mtp_students')
      .select('id, student_id, org_id, starts_on, ends_on, status')
      .eq('id', data.id)
      .maybeSingle()

    if (error || !row) return { ok: false, message: 'That MTP record was not found.' }
    if (!mayManageAssignmentOrg(session, row.org_id)) {
      return { ok: false, message: OTHER_ORG_DENIAL }
    }
    if (row.status !== 'active') {
      return { ok: false, message: 'Only an active MTP can be extended.' }
    }
    if (data.endsOn < row.starts_on) {
      return { ok: false, message: 'The new end date cannot be before the start date.' }
    }

    const membershipError = await syncMembership(admin, {
      mode: 'extend',
      userId: row.student_id,
      orgId: row.org_id,
      memberType: 'scholar',
      startsOn: row.starts_on,
      endsOn: data.endsOn,
      today: todayIST(),
    })
    if (membershipError)
      return failure('Could not extend the org membership', membershipError)

    const { error: updateError } = await admin
      .from('mtp_students')
      .update({ ends_on: data.endsOn })
      .eq('id', row.id)
    if (updateError) return failure('Could not extend the MTP', updateError.message)

    audit(
      admin,
      session,
      'student_access.mtp.extend',
      'mtp_student',
      row.id,
      row.org_id,
      {
        previous_ends_on: row.ends_on,
        ends_on: data.endsOn,
      },
    )
  } else {
    const { data: row, error } = await admin
      .from('internships')
      .select('id, person_id, org_id, kind, starts_on, ends_on, status')
      .eq('id', data.id)
      .maybeSingle()

    if (error || !row)
      return { ok: false, message: 'That internship record was not found.' }
    if (!mayManageAssignmentOrg(session, row.org_id)) {
      return { ok: false, message: OTHER_ORG_DENIAL }
    }
    if (row.status !== 'active') {
      return { ok: false, message: 'Only an active internship can be extended.' }
    }
    if (data.endsOn < row.starts_on) {
      return { ok: false, message: 'The new end date cannot be before the start date.' }
    }

    const membershipError = await syncMembership(admin, {
      mode: 'extend',
      userId: row.person_id,
      orgId: row.org_id,
      memberType: row.kind === 'external' ? 'intern' : 'scholar',
      startsOn: row.starts_on,
      endsOn: data.endsOn,
      today: todayIST(),
    })
    if (membershipError)
      return failure('Could not extend the org membership', membershipError)

    const { error: updateError } = await admin
      .from('internships')
      .update({ ends_on: data.endsOn })
      .eq('id', row.id)
    if (updateError)
      return failure('Could not extend the internship', updateError.message)

    if (row.kind === 'external') {
      const roleError = await ensureCourseRole(
        admin,
        row.person_id,
        'intern',
        data.endsOn,
        session.id,
      )
      if (roleError) return failure('Could not extend the intern role', roleError)
    }

    audit(
      admin,
      session,
      'student_access.internship.extend',
      'internship',
      row.id,
      row.org_id,
      {
        previous_ends_on: row.ends_on,
        ends_on: data.endsOn,
      },
    )
  }

  revalidate()
  return { ok: true, message: `Access now ends on ${data.endsOn} (${table}).` }
}

export async function endAssignment(input: unknown): Promise<StudentAccessResult> {
  const gate = await requireStudentAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }
  const { session } = gate

  const parsed = endSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }
  const data = parsed.data

  const admin = createAdminClient()
  const today = todayIST()
  const status = data.outcome === 'cancel' ? 'cancelled' : 'completed'

  if (data.kind === 'mtp') {
    const { data: row, error } = await admin
      .from('mtp_students')
      .select('id, student_id, org_id, starts_on, ends_on, status')
      .eq('id', data.id)
      .maybeSingle()

    if (error || !row) return { ok: false, message: 'That MTP record was not found.' }
    if (!mayManageAssignmentOrg(session, row.org_id)) {
      return { ok: false, message: OTHER_ORG_DENIAL }
    }
    if (row.status !== 'active')
      return { ok: false, message: 'That MTP is already closed.' }

    const endsOn = row.ends_on < today ? row.ends_on : today

    // Recompute the membership from every *other* live assignment before the
    // row is closed, so a failure here leaves both the assignment and the
    // membership untouched (audit 04 M2).
    const live = await liveAssignmentRows(admin, row.student_id, row.org_id)
    if (live.error) return failure('Could not read the assignment window', live.error)
    const membershipError = await syncMembership(admin, {
      mode: 'end',
      userId: row.student_id,
      orgId: row.org_id,
      memberType: 'scholar',
      startsOn: row.starts_on,
      endsOn: null,
      today,
      remaining: summariseLiveAssignments(live.rows, today, row.id),
    })
    if (membershipError)
      return failure('Could not close the org membership', membershipError)

    const { error: updateError } = await admin
      .from('mtp_students')
      .update({ status, ends_on: endsOn })
      .eq('id', row.id)
    if (updateError) return failure('Could not close the MTP', updateError.message)

    audit(admin, session, 'student_access.mtp.end', 'mtp_student', row.id, row.org_id, {
      outcome: data.outcome,
      ends_on: endsOn,
    })
  } else {
    const { data: row, error } = await admin
      .from('internships')
      .select('id, person_id, org_id, kind, starts_on, ends_on, status')
      .eq('id', data.id)
      .maybeSingle()

    if (error || !row)
      return { ok: false, message: 'That internship record was not found.' }
    if (!mayManageAssignmentOrg(session, row.org_id)) {
      return { ok: false, message: OTHER_ORG_DENIAL }
    }
    if (row.status !== 'active') {
      return { ok: false, message: 'That internship is already closed.' }
    }

    const endsOn =
      row.ends_on === null ? today : row.ends_on < today ? row.ends_on : today

    const live = await liveAssignmentRows(admin, row.person_id, row.org_id)
    if (live.error) return failure('Could not read the assignment window', live.error)
    const membershipError = await syncMembership(admin, {
      mode: 'end',
      userId: row.person_id,
      orgId: row.org_id,
      memberType: row.kind === 'external' ? 'intern' : 'scholar',
      startsOn: row.starts_on,
      endsOn: null,
      today,
      remaining: summariseLiveAssignments(live.rows, today, row.id),
    })
    if (membershipError)
      return failure('Could not close the org membership', membershipError)

    const { error: updateError } = await admin
      .from('internships')
      .update({ status, ends_on: endsOn })
      .eq('id', row.id)
    if (updateError) return failure('Could not close the internship', updateError.message)

    if (row.kind === 'external') {
      // Expire the grant now; the assignment status already denies access today.
      const { error: roleError } = await admin
        .from('user_roles')
        .update({ expires_at: new Date().toISOString() })
        .eq('user_id', row.person_id)
        .eq('role_key', 'intern')
      if (roleError) return failure('Could not expire the intern role', roleError.message)
    }

    audit(
      admin,
      session,
      'student_access.internship.end',
      'internship',
      row.id,
      row.org_id,
      {
        outcome: data.outcome,
        ends_on: endsOn,
      },
    )
  }

  revalidate()
  return {
    ok: true,
    message:
      data.outcome === 'cancel'
        ? 'Access cancelled. The record and the account are kept.'
        : 'Assignment completed. Access ended; the record and the account are kept.',
  }
}
