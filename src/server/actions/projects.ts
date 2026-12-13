'use server'

import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { getSession, type SessionUser } from '@/server/auth/session'

/**
 * Project administration.
 *
 * Postgres is the authority (PLAN §5.3): every statement below runs through the
 * request-scoped client, so the project policies in `0002_rls.sql` decide what
 * actually lands. The checks here exist to fail fast with a readable message and
 * to keep the UI honest, never to replace RLS.
 *
 * Membership is two-stage by design. The professor who owns a project makes a
 * final appointment (`status = 'active'`, approved by them at once); the office
 * files a nomination that the project lead still has to approve
 * (`status = 'pending'`, no approver).
 */

const CREATE_ROLES = [
  'super_admin',
  'chair',
  'prof',
  'office',
] as const satisfies readonly RoleKey[]

/** Roles acting for the centre rather than for one project. */
const CENTRE_ROLES = [
  'super_admin',
  'chair',
  'office',
] as const satisfies readonly RoleKey[]

/** Roles permitted to approve or end project memberships directly (office nominates only). */
const MEMBER_DECISION_ROLES = [
  'super_admin',
  'chair',
] as const satisfies readonly RoleKey[]

const MEMBER_ROLES = ['pi', 'co_pi', 'jrf', 'srf', 'ra', 'staff'] as const
const ENDED_STATUSES = ['inactive', 'rejected'] as const

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in YYYY-MM-DD form.')
  .refine(
    (value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)),
    'Use a real calendar date.',
  )

const createProjectSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2, 'Give the project a short code.')
      .max(40, 'The code is too long.')
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
        'Use letters, digits, dots, dashes or underscores; no spaces or slashes.',
      ),
    title: z.string().trim().min(3, 'Give the project a title.').max(200),
    agency: z.string().trim().max(200).optional(),
    sanctionedAmount: z.coerce
      .number()
      .finite()
      .nonnegative('The sanctioned amount cannot be negative.')
      .max(1_000_000_000_000)
      .optional(),
    startsOn: isoDate.optional(),
    endsOn: isoDate.optional(),
    description: z.string().trim().max(5000).optional(),
    piId: z.uuid('Choose a valid principal investigator.').optional(),
  })
  .refine((data) => !data.startsOn || !data.endsOn || data.endsOn >= data.startsOn, {
    message: 'The end date must be on or after the start date.',
    path: ['endsOn'],
  })

const addMemberSchema = z.object({
  projectId: z.uuid('Choose a valid project.'),
  userId: z.uuid('Choose a person to add.'),
  memberRole: z.enum(MEMBER_ROLES, 'Choose a valid member role.'),
  stipend: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
  joinedOn: isoDate.optional(),
})

const memberIdSchema = z.object({
  memberId: z.uuid('Choose a valid membership.'),
})

const endMemberSchema = z.object({
  memberId: z.uuid('Choose a valid membership.'),
  leftOn: isoDate.optional(),
})

export type CreateProjectResult =
  { ok: true; code: string } | { ok: false; message: string }

export type ProjectMemberResult = { ok: true } | { ok: false; message: string }

type Client = Awaited<ReturnType<typeof createClient>>

function todayISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/** Map Postgres failures to something a person can act on. */
function databaseMessage(
  error: { code?: string; message: string } | null,
  fallback: string,
): string {
  if (!error) return fallback
  if (error.code === '23505') return 'That record already exists.'
  if (error.code === '23503') return 'The project or person no longer exists.'
  if (error.code === '23514') {
    return 'The database rejected these values. Check the dates and the role.'
  }
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'Your role cannot make this change. Ask the intended approver.'
  }
  return fallback
}

function isCentre(roles: readonly RoleKey[]) {
  return hasAnyRole(roles, CENTRE_ROLES)
}

/**
 * A project belongs to a professor. `projects_insert` only checks the actor, so
 * the PI's faculty grant is verified here; `user_roles_select` excludes the
 * office, hence the service read for validation alone.
 */
async function hasFacultyRole(userId: string): Promise<boolean> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)
    .in('role_key', ['prof', 'chair'])

  return (data ?? []).some((row) => {
    if (!row.expires_at) return true
    const time = Date.parse(row.expires_at)
    return Number.isNaN(time) || time > Date.now()
  })
}

/** The lead is the PI on the project record or an active co-PI. */
async function isProjectLead(
  supabase: Client,
  project: { id: string; pi_id: string | null },
  session: SessionUser,
): Promise<boolean> {
  if (project.pi_id === session.id) return true

  const { data: lead } = await supabase
    .from('project_members')
    .select('id')
    .eq('project_id', project.id)
    .eq('user_id', session.id)
    .eq('status', 'active')
    .in('member_role', ['pi', 'co_pi'])
    .maybeSingle()

  return Boolean(lead)
}

async function authoriseMemberChange(
  supabase: Client,
  projectId: string,
  session: SessionUser,
): Promise<
  | { ok: true; project: { id: string; pi_id: string | null }; centre: boolean }
  | { ok: false; message: string }
> {
  const { data: project } = await supabase
    .from('projects')
    .select('id, pi_id')
    .eq('id', projectId)
    .maybeSingle()

  if (!project) {
    return { ok: false, message: 'That project is not available to you.' }
  }

  const centre = isCentre(session.roles)
  if (centre || (await isProjectLead(supabase, project, session))) {
    return { ok: true, project, centre }
  }

  return {
    ok: false,
    message: 'Only the project lead, the chair or the office may change members.',
  }
}

async function authoriseMemberDecision(
  supabase: Client,
  projectId: string,
  session: SessionUser,
): Promise<
  | { ok: true; project: { id: string; pi_id: string | null } }
  | { ok: false; message: string }
> {
  const { data: project } = await supabase
    .from('projects')
    .select('id, pi_id')
    .eq('id', projectId)
    .maybeSingle()

  if (!project) {
    return { ok: false, message: 'That project is not available to you.' }
  }

  if (
    hasAnyRole(session.roles, MEMBER_DECISION_ROLES) ||
    (await isProjectLead(supabase, project, session))
  ) {
    return { ok: true, project }
  }

  return {
    ok: false,
    message: 'Only the project lead, the chair or an administrator can approve or end members.',
  }
}

/**
 * Create a project. The PI defaults to the creator; the office (and the super
 * admin) may nominate another active professor instead. A non-faculty creator
 * must nominate one: a project always belongs to a professor.
 */
export async function createProject(input: unknown): Promise<CreateProjectResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can create a project.' }
  }

  if (!hasAnyRole(session.roles, CREATE_ROLES)) {
    return { ok: false, message: 'Your role cannot create a project.' }
  }

  const parsed = createProjectSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const supabase = await createClient()

  const mayNominatePi = hasAnyRole(session.roles, ['office', 'super_admin'])
  const piId = mayNominatePi && data.piId ? data.piId : session.id

  if (piId !== session.id) {
    const { data: pi } = await supabase
      .from('profiles')
      .select('id, status')
      .eq('id', piId)
      .maybeSingle()

    if (!pi || pi.status !== 'active') {
      return { ok: false, message: 'Choose an active member as principal investigator.' }
    }
  }

  if (!(await hasFacultyRole(piId))) {
    return {
      ok: false,
      message:
        piId === session.id
          ? 'A project must be led by a professor. Choose the principal investigator.'
          : 'The principal investigator must hold an active professor or chair role.',
    }
  }

  const code = data.code.toUpperCase()

  // Codes are unique per org (0069), so the pre-check is scoped to the org the
  // insert will land in. A platform super admin has no active org; the column
  // default picks CQST for them, so the unique index is left to answer and the
  // 23505 branch below reports the duplicate.
  if (session.orgId) {
    const { data: duplicate } = await supabase
      .from('projects')
      .select('id')
      .eq('code', code)
      .eq('org_id', session.orgId)
      .maybeSingle()

    if (duplicate) {
      return { ok: false, message: `A project with the code ${code} already exists.` }
    }
  }

  // `projects_insert` (0015_rbac_and_ordinance_alignment.sql) admits centre staff
  // for any PI and a professor only for themselves; the faculty check above is
  // what keeps a project with a professor.
  const { data: created, error } = await supabase
    .from('projects')
    .insert({
      code,
      title: data.title,
      agency: data.agency && data.agency.length > 0 ? data.agency : null,
      sanctioned_amount: data.sanctionedAmount ?? null,
      starts_on: data.startsOn ?? null,
      ends_on: data.endsOn ?? null,
      status: 'active',
      pi_id: piId,
      description:
        data.description && data.description.length > 0 ? data.description : null,
    })
    .select('code')
    .single()

  if (error || !created) {
    if (error?.code === '23505') {
      return { ok: false, message: `A project with the code ${code} already exists.` }
    }
    return { ok: false, message: databaseMessage(error, 'Could not create the project.') }
  }

  return { ok: true, code: created.code }
}

/**
 * Add a member. A project lead's nomination is final. The office files a
 * pending request that the lead approves on the project page.
 */
export async function addProjectMember(input: unknown): Promise<ProjectMemberResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  const parsed = addMemberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const supabase = await createClient()

  const permission = await authoriseMemberChange(supabase, data.projectId, session)
  if (!permission.ok) return permission

  // The directory view is readable by every member, so a lead can name a person
  // whose profile row the profile policy would otherwise hide from them.
  const { data: person } = await supabase
    .from('directory')
    .select('id')
    .eq('id', data.userId)
    .maybeSingle()

  if (!person) {
    return { ok: false, message: 'That person is not in the directory.' }
  }

  const { data: existing } = await supabase
    .from('project_members')
    .select('id, status')
    .eq('project_id', permission.project.id)
    .eq('user_id', data.userId)
    .maybeSingle()

  if (existing) {
    return {
      ok: false,
      message:
        existing.status === 'pending'
          ? 'That person already has a pending membership on this project.'
          : 'That person is already on this project.',
    }
  }

  // The office files a nomination the lead must approve; the chair, the super
  // admin and a project lead appoint directly.
  const final =
    !permission.centre || hasAnyRole(session.roles, ['super_admin', 'chair'])
  const now = new Date().toISOString()

  const { error } = await supabase.from('project_members').insert({
    project_id: permission.project.id,
    user_id: data.userId,
    member_role: data.memberRole,
    stipend: data.stipend ?? null,
    joined_on: data.joinedOn ?? todayISO(),
    status: final ? 'active' : 'pending',
    approved_by: final ? session.id : null,
    approved_at: final ? now : null,
  })

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not add the member.') }
  }

  return { ok: true }
}

/** Approve a pending membership. Only the project lead, chair or super admin may do this. */
export async function approveProjectMember(input: unknown): Promise<ProjectMemberResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  const parsed = memberIdSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()

  const { data: member } = await supabase
    .from('project_members')
    .select('id, project_id, status')
    .eq('id', parsed.data.memberId)
    .maybeSingle()

  if (!member) {
    return { ok: false, message: 'That membership is not available to you.' }
  }

  if (member.status !== 'pending') {
    return { ok: false, message: 'Only a pending membership can be approved.' }
  }

  const permission = await authoriseMemberDecision(supabase, member.project_id, session)
  if (!permission.ok) return permission

  const { data: updated, error } = await supabase
    .from('project_members')
    .update({
      status: 'active',
      approved_by: session.id,
      approved_at: new Date().toISOString(),
    })
    .eq('id', member.id)
    .eq('status', 'pending')
    .select('id')

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not approve the member.') }
  }

  if (!updated || updated.length === 0) {
    return {
      ok: false,
      message: 'That membership changed while you were looking. Refresh.',
    }
  }

  return { ok: true }
}

/** Close a membership. The record stays for history; `left_on` is set. */
export async function endProjectMember(input: unknown): Promise<ProjectMemberResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }

  const parsed = endMemberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()

  const { data: member } = await supabase
    .from('project_members')
    .select('id, project_id, status, joined_on')
    .eq('id', parsed.data.memberId)
    .maybeSingle()

  if (!member) {
    return { ok: false, message: 'That membership is not available to you.' }
  }

  if (ENDED_STATUSES.some((status) => status === member.status)) {
    return { ok: false, message: 'That membership has already ended.' }
  }

  const permission = await authoriseMemberDecision(supabase, member.project_id, session)
  if (!permission.ok) return permission

  const leftOn = parsed.data.leftOn ?? todayISO()

  if (member.joined_on && leftOn < member.joined_on) {
    return { ok: false, message: 'The end date cannot precede the joining date.' }
  }

  const { data: updated, error } = await supabase
    .from('project_members')
    .update({ status: 'inactive', left_on: leftOn })
    .eq('id', member.id)
    .neq('status', 'inactive')
    .neq('status', 'rejected')
    .select('id')

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not end the membership.') }
  }

  if (!updated || updated.length === 0) {
    return {
      ok: false,
      message: 'That membership changed while you were looking. Refresh.',
    }
  }

  return { ok: true }
}
