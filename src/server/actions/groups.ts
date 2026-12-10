'use server'

import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { getSession, type SessionUser } from '@/server/auth/session'

/**
 * Research groups and guide allocation.
 *
 * A group belongs to exactly one professor (`prof_groups.advisor_id` is unique)
 * and scholars join it through `profiles.group_id`. Guide allocation is a
 * two-step flow: the office files a request (`advisor_assignments.status =
 * 'pending'`) and the named professor accepts or declines it. Only an accepted
 * assignment closes the scholar's previous guide.
 *
 * Postgres remains the authority. Two writes cannot be expressed by the current
 * policies and go through the service-role client after an explicit check:
 *
 *   1. `profiles_update_admin` admits the super admin and chair but not the
 *      office, yet the office must place a scholar in a group.
 *   2. `advisor_assignments_write` admits the office, chair and super admin but
 *      not the professor, yet only the named professor may accept or decline.
 *
 * In both cases the server asserts the actor first, then writes with the admin
 * client, so the service key never leaves a server-only module.
 */

export type GroupActionResult =
  | { ok: true; message: string; id?: string }
  | { ok: false; message: string }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const
const SCHOLAR_ROLES = ['phd', 'mtech', 'postdoc', 'project_staff'] as const

type Client = Awaited<ReturnType<typeof createClient>>

function todayISO() {
  return new Date().toISOString().slice(0, 10)
}

function isCentre(roles: readonly RoleKey[]) {
  return hasAnyRole(roles, CENTRE_ROLES)
}

function isFaculty(roles: readonly RoleKey[]) {
  return hasAnyRole(roles, FACULTY_ROLES)
}

function isScholar(roles: readonly RoleKey[]) {
  return hasAnyRole(roles, SCHOLAR_ROLES)
}

/** Block a sensitive mutation until the second factor is present. */
function mfaPending(session: SessionUser) {
  return session.mfaRequired && session.aal !== 'aal2'
}

function isLiveGrant(expiresAt: string | null) {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

/**
 * Live role keys for a person. `user_roles_select` excludes the office, so a
 * service read is used for validation only; nothing from it is returned.
 */
async function liveRolesOf(userId: string): Promise<RoleKey[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)

  const roles = new Set<RoleKey>()
  for (const row of data ?? []) {
    if (isLiveGrant(row.expires_at) && isRoleKey(row.role_key)) roles.add(row.role_key)
  }
  return [...roles]
}

function databaseMessage(
  error: { code?: string; message: string } | null,
  fallback: string,
): string {
  if (!error) return fallback
  if (error.code === '23505') {
    return 'That professor already has a group, or the group name is taken.'
  }
  if (error.code === '23503') return 'That person or group no longer exists.'
  if (error.code === '23514') return 'The database rejected these values.'
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'Your role cannot make this change.'
  }
  return fallback
}

async function writeAudit(
  actor: SessionUser,
  action: string,
  entityId: string,
  before: Record<string, string | null> | null,
  after: Record<string, string | null>,
) {
  const admin = createAdminClient()
  const { error } = await admin.from('audit_log').insert({
    actor_id: actor.id,
    actor_role: actor.primaryRole,
    action,
    entity_type: 'profile',
    entity_id: entityId,
    before,
    after,
  })

  if (error) console.error(`${action} audit write failed:`, error.message)
}

/** The group row plus the advisor, or null when RLS hides it. */
async function loadGroup(supabase: Client, groupId: string) {
  const { data } = await supabase
    .from('prof_groups')
    .select('id, name, advisor_id, description')
    .eq('id', groupId)
    .maybeSingle()

  return data
}

// ── Groups ──────────────────────────────────────────────────────────────────

const createGroupSchema = z.object({
  name: z.string().trim().min(2, 'Give the group a name.').max(120),
  /** Omitted by a professor creating their own group. */
  advisorId: z.uuid('Choose a valid professor.').optional(),
  description: z.string().trim().max(1000).optional(),
})

export async function createGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can create a group.' }
  }
  if (mfaPending(session)) {
    return { ok: false, message: 'Complete two-factor authentication before creating a group.' }
  }

  const parsed = createGroupSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const centre = isCentre(session.roles)
  const advisorId = data.advisorId ?? session.id

  if (advisorId !== session.id && !centre) {
    return { ok: false, message: 'Only the office, the chair or an administrator may create a group for someone else.' }
  }
  if (advisorId === session.id && !isFaculty(session.roles)) {
    return { ok: false, message: 'A group belongs to a professor. Ask the office to create one.' }
  }

  const advisorRoles = await liveRolesOf(advisorId)
  if (!isFaculty(advisorRoles)) {
    return { ok: false, message: 'The group advisor must hold an active professor or chair role.' }
  }

  const supabase = await createClient()
  const { data: advisor } = await supabase
    .from('profiles')
    .select('id, status')
    .eq('id', advisorId)
    .maybeSingle()

  if (!advisor || advisor.status !== 'active') {
    return { ok: false, message: 'The group advisor must be an active account.' }
  }

  // RLS (`prof_groups_write`) already permits the advisor or centre staff.
  const { data: created, error } = await supabase
    .from('prof_groups')
    .insert({
      name: data.name,
      advisor_id: advisorId,
      description: data.description && data.description.length > 0 ? data.description : null,
    })
    .select('id')
    .single()

  if (error || !created) {
    return { ok: false, message: databaseMessage(error, 'Could not create the group.') }
  }

  await writeAudit(session, 'group.create', advisorId, null, {
    group_id: created.id,
    name: data.name,
  })

  return {
    ok: true,
    message: centre && advisorId !== session.id ? 'Group created.' : 'Your group was created.',
    id: created.id,
  }
}

const updateGroupSchema = z.object({
  groupId: z.uuid('Choose a valid group.'),
  name: z.string().trim().min(2, 'Give the group a name.').max(120),
  description: z.string().trim().max(1000).optional(),
})

export async function updateGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') return { ok: false, message: 'Your account is not active.' }
  if (mfaPending(session)) {
    return { ok: false, message: 'Complete two-factor authentication before editing a group.' }
  }

  const parsed = updateGroupSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return { ok: false, message: 'Only the group advisor, the office or the chair may edit this group.' }
  }

  const { error } = await supabase
    .from('prof_groups')
    .update({
      name: parsed.data.name,
      description:
        parsed.data.description && parsed.data.description.length > 0
          ? parsed.data.description
          : null,
    })
    .eq('id', group.id)

  if (error) return { ok: false, message: databaseMessage(error, 'Could not save the group.') }

  await writeAudit(session, 'group.update', group.advisor_id, { name: group.name }, {
    group_id: group.id,
    name: parsed.data.name,
  })

  return { ok: true, message: 'Group updated.' }
}

// ── Group membership ────────────────────────────────────────────────────────

const memberSchema = z.object({
  groupId: z.uuid('Choose a valid group.'),
  studentId: z.uuid('Choose a valid scholar.'),
})

export async function assignScholarToGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') return { ok: false, message: 'Your account is not active.' }
  if (mfaPending(session)) {
    return { ok: false, message: 'Complete two-factor authentication before changing group membership.' }
  }

  const parsed = memberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return { ok: false, message: 'Only the group advisor, the office or the chair may add members.' }
  }

  if (parsed.data.studentId === group.advisor_id) {
    return { ok: false, message: 'The group advisor cannot also be a member of their own group.' }
  }

  const { data: scholar } = await supabase
    .from('profiles')
    .select('id, status, group_id')
    .eq('id', parsed.data.studentId)
    .maybeSingle()

  if (!scholar || scholar.status !== 'active') {
    return { ok: false, message: 'Choose an active scholar account.' }
  }

  const scholarRoles = await liveRolesOf(parsed.data.studentId)
  if (!isScholar(scholarRoles)) {
    return { ok: false, message: 'Only a scholar can join a research group.' }
  }

  // `profiles_update_admin` excludes the office, so the checked write below uses
  // the service-role client; the actor was asserted above.
  const admin = createAdminClient()
  const { data: updated, error } = await admin
    .from('profiles')
    .update({ group_id: group.id })
    .eq('id', parsed.data.studentId)
    .select('id')

  if (error) return { ok: false, message: databaseMessage(error, 'Could not add the scholar.') }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'That scholar could not be updated. Refresh and try again.' }
  }

  await writeAudit(session, 'group.member.add', parsed.data.studentId, {
    group_id: scholar.group_id,
  }, {
    group_id: group.id,
  })

  return { ok: true, message: 'Scholar added to the group.' }
}

const removeMemberSchema = z.object({
  groupId: z.uuid('Choose a valid group.'),
  studentId: z.uuid('Choose a valid scholar.'),
})

export async function removeScholarFromGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') return { ok: false, message: 'Your account is not active.' }

  const parsed = removeMemberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return { ok: false, message: 'Only the group advisor, the office or the chair may remove members.' }
  }

  const admin = createAdminClient()
  const { data: updated, error } = await admin
    .from('profiles')
    .update({ group_id: null })
    .eq('id', parsed.data.studentId)
    .eq('group_id', group.id)
    .select('id')

  if (error) return { ok: false, message: databaseMessage(error, 'Could not remove the scholar.') }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'That scholar is no longer in this group.' }
  }

  await writeAudit(session, 'group.member.remove', parsed.data.studentId, {
    group_id: group.id,
  }, {
    group_id: null,
  })

  return { ok: true, message: 'Scholar removed from the group.' }
}

// ── Guide allocation (office) and acceptance (professor) ────────────────────

const requestGuideSchema = z.object({
  studentId: z.uuid('Choose a scholar.'),
  advisorId: z.uuid('Choose a professor.'),
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters.').max(400),
})

/**
 * Office flow: file a guide request for a scholar.
 *
 * Any accepted primary assignment is closed first, but a still-pending request
 * is left alone so two nominations can be in flight and the professor decides.
 */
export async function requestGuide(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') return { ok: false, message: 'Your account is not active.' }
  if (!isCentre(session.roles)) {
    return { ok: false, message: 'Only the office, the chair or an administrator may allocate a guide.' }
  }
  if (mfaPending(session)) {
    return { ok: false, message: 'Complete two-factor authentication before allocating a guide.' }
  }

  const parsed = requestGuideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  if (data.studentId === data.advisorId) {
    return { ok: false, message: 'A scholar cannot be their own guide.' }
  }

  const supabase = await createClient()

  const [{ data: student }, { data: advisor }] = await Promise.all([
    supabase.from('profiles').select('id, full_name, status').eq('id', data.studentId).maybeSingle(),
    supabase.from('profiles').select('id, full_name, status').eq('id', data.advisorId).maybeSingle(),
  ])

  if (!student || student.status !== 'active') {
    return { ok: false, message: 'Choose an active scholar account.' }
  }
  if (!advisor || advisor.status !== 'active') {
    return { ok: false, message: 'Choose an active professor account.' }
  }

  const [studentRoles, advisorRoles] = await Promise.all([
    liveRolesOf(data.studentId),
    liveRolesOf(data.advisorId),
  ])

  if (!isScholar(studentRoles)) {
    return { ok: false, message: 'Guide allocation applies to PhD, M.Tech or project staff accounts.' }
  }
  if (!isFaculty(advisorRoles)) {
    return { ok: false, message: 'The guide must hold an active professor or chair role.' }
  }

  const { data: pending } = await supabase
    .from('advisor_assignments')
    .select('id')
    .eq('student_id', data.studentId)
    .eq('advisor_id', data.advisorId)
    .eq('status', 'pending')
    .maybeSingle()

  if (pending) {
    return { ok: false, message: `A request to ${advisor.full_name} is already awaiting a response.` }
  }

  const today = todayISO()

  const { error: closeError } = await supabase
    .from('advisor_assignments')
    .update({ effective_to: today })
    .eq('student_id', data.studentId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .is('effective_to', null)

  if (closeError) {
    return { ok: false, message: databaseMessage(closeError, 'Could not close the existing guide record.') }
  }

  const { data: created, error: insertError } = await supabase
    .from('advisor_assignments')
    .insert({
      student_id: data.studentId,
      advisor_id: data.advisorId,
      is_primary: true,
      effective_from: today,
      status: 'pending',
      requested_by: session.id,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (insertError || !created) {
    return { ok: false, message: databaseMessage(insertError, 'Could not file the guide request.') }
  }

  await writeAudit(session, 'guide.request', data.studentId, null, {
    assignment_id: created.id,
    advisor_id: data.advisorId,
    reason: data.reason,
  })

  return {
    ok: true,
    message: `Request sent to ${advisor.full_name}. The guide is assigned when they accept.`,
    id: created.id,
  }
}

const respondGuideSchema = z.object({
  assignmentId: z.uuid('Choose a valid request.'),
  decision: z.enum(['accept', 'decline'], 'Choose accept or decline.'),
})

/** Only the named professor may answer a pending guide request. */
export async function respondToGuideRequest(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') return { ok: false, message: 'Your account is not active.' }

  const parsed = respondGuideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  // The select policy exposes an assignment to its student and its advisor.
  const { data: assignment } = await supabase
    .from('advisor_assignments')
    .select('id, student_id, advisor_id, status, effective_from')
    .eq('id', parsed.data.assignmentId)
    .maybeSingle()

  if (!assignment) return { ok: false, message: 'That request is not available to you.' }
  if (assignment.advisor_id !== session.id) {
    return { ok: false, message: 'Only the named guide may respond to this request.' }
  }
  if (assignment.status !== 'pending') {
    return { ok: false, message: 'That request has already been answered.' }
  }

  const today = todayISO()
  const respondedAt = new Date().toISOString()

  // `advisor_assignments_write` does not admit the professor, so the checked
  // update below runs with the service-role client. Authorship is asserted above
  // and `status = 'pending'` is part of the filter, so a double answer is safe.
  const admin = createAdminClient()

  if (parsed.data.decision === 'accept') {
    const { error: closeError } = await admin
      .from('advisor_assignments')
      .update({ effective_to: today })
      .eq('student_id', assignment.student_id)
      .eq('is_primary', true)
      .eq('status', 'accepted')
      .is('effective_to', null)
      .neq('id', assignment.id)

    if (closeError) {
      return { ok: false, message: databaseMessage(closeError, 'Could not close the previous guide.') }
    }
  }

  const { data: updated, error } = await admin
    .from('advisor_assignments')
    .update(
      parsed.data.decision === 'accept'
        ? {
            status: 'accepted',
            responded_at: respondedAt,
            effective_from: today,
            effective_to: null,
          }
        : {
            status: 'declined',
            responded_at: respondedAt,
            effective_to: today,
          },
    )
    .eq('id', assignment.id)
    .eq('status', 'pending')
    .select('id')

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not record your response.') }
  }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'That request changed while you were looking. Refresh.' }
  }

  await writeAudit(
    session,
    parsed.data.decision === 'accept' ? 'guide.accept' : 'guide.decline',
    assignment.student_id,
    null,
    { assignment_id: assignment.id, advisor_id: session.id },
  )

  return {
    ok: true,
    message: parsed.data.decision === 'accept' ? 'Guide request accepted.' : 'Guide request declined.',
  }
}
