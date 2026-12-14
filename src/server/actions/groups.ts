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
 * A guide and a group move together: accepting a guide ensures the professor
 * has their group and places the scholar in it, and creating a group backfills
 * the accepted advisees who are still unplaced. Both paths are idempotent so a
 * retry never duplicates a group or writes a second audit row.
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
  { ok: true; message: string; id?: string } | { ok: false; message: string }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const
const SCHOLAR_ROLES = ['phd', 'mtech', 'postdoc', 'project_staff'] as const

type Client = Awaited<ReturnType<typeof createClient>>

function todayISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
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
    .select('id, name, advisor_id, description, org_id')
    .eq('id', groupId)
    .maybeSingle()

  return data
}

// ── Guide ↔ group sync ──────────────────────────────────────────────────────

type PlaceOutcome = { ok: true; moved: boolean } | { ok: false }

function defaultGroupName(fullName: string): string {
  const base = `${fullName.trim() || 'Professor'} Research Group`
  return base.length > 120 ? base.slice(0, 120).trimEnd() : base
}

/**
 * `prof_groups.name` is unique, so a second professor with the same name would
 * collide on the derived name. The advisor id disambiguates the retry.
 */
function groupNameCandidates(fullName: string, advisorId: string): string[] {
  const base = defaultGroupName(fullName)
  const suffixed = `${base} (${advisorId.slice(0, 8)})`.slice(0, 120)
  return suffixed === base ? [base] : [base, suffixed]
}

/** A student may only join a group in an org they belong to. */
async function belongsToOrg(userId: string, orgId: string): Promise<boolean> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('org_memberships')
    .select('org_id')
    .eq('user_id', userId)
    .in('status', ['active', 'alumni'])
    .lte('effective_from', today)
    .or(`effective_to.is.null,effective_to.gte.${today}`)

  // A legacy account with no membership rows at all keeps the single-org
  // fallback `app.is_org_member()` already grants.
  if (!data || data.length === 0) return true
  return data.some((row) => row.org_id === orgId)
}

/**
 * The professor's group, created on demand as "<full name> Research Group".
 *
 * The service client is used because `prof_groups_write` shelves account
 * visibility behind roles this path has already asserted (the advisor themself,
 * or centre staff in `syncAdviseeGroup`). A unique violation is not an error
 * here: it means a concurrent accept or a name held by another professor, and
 * either is resolved by re-reading the advisor's row.
 *
 * `org_id` is written explicitly (0081): a service-role insert has no
 * `auth.uid()`, so the column default would drop a second org's group into CQST.
 */
async function ensureAdvisorGroup(
  actor: SessionUser,
  advisor: { id: string; fullName: string },
): Promise<string | null> {
  const admin = createAdminClient()

  const { data: advisorRow } = await admin
    .from('profiles')
    .select('org_id')
    .eq('id', advisor.id)
    .maybeSingle()

  const orgId = advisorRow?.org_id ?? actor.orgId

  const { data: existing } = await admin
    .from('prof_groups')
    .select('id')
    .eq('advisor_id', advisor.id)
    .maybeSingle()

  if (existing) return existing.id

  for (const name of groupNameCandidates(advisor.fullName, advisor.id)) {
    const { data: created, error } = await admin
      .from('prof_groups')
      .insert({ name, advisor_id: advisor.id, ...(orgId ? { org_id: orgId } : {}) })
      .select('id')
      .single()

    if (created) {
      await writeAudit(actor, 'group.auto_create', advisor.id, null, {
        group_id: created.id,
        name,
      })
      // Accepted advisees follow the guide, not only the scholar who triggered
      // the create (the acceptance itself was still pending at this point).
      await backfillAcceptedScholars(actor, advisor.id, created.id)
      return created.id
    }

    const { data: raced } = await admin
      .from('prof_groups')
      .select('id')
      .eq('advisor_id', advisor.id)
      .maybeSingle()

    if (raced) return raced.id
    if (error?.code !== '23505') {
      console.error('prof_groups auto create failed:', error?.message)
      return null
    }
  }

  return null
}

/**
 * Put a scholar in a group, moving them out of any other group first.
 * Returns `moved: false` when the scholar was already there, so callers can
 * stay idempotent and skip the audit write.
 */
async function placeScholarInGroup(
  actor: SessionUser,
  studentId: string,
  groupId: string,
): Promise<PlaceOutcome> {
  const admin = createAdminClient()

  // A group belongs to one org (0081); a scholar from another org must not be
  // placed into it even though the service client could write the row.
  const { data: group } = await admin
    .from('prof_groups')
    .select('org_id')
    .eq('id', groupId)
    .maybeSingle()

  if (!group) return { ok: false }
  if (!(await belongsToOrg(studentId, group.org_id))) return { ok: false }

  const { data: current, error: readError } = await admin
    .from('profiles')
    .select('group_id')
    .eq('id', studentId)
    .maybeSingle()

  if (readError || !current) {
    if (readError) console.error('scholar group read failed:', readError.message)
    return { ok: false }
  }

  if (current.group_id === groupId) return { ok: true, moved: false }

  const { error } = await admin
    .from('profiles')
    .update({ group_id: groupId })
    .eq('id', studentId)

  if (error) {
    console.error('scholar group update failed:', error.message)
    return { ok: false }
  }

  await writeAudit(
    actor,
    'group.member.sync',
    studentId,
    {
      group_id: current.group_id,
    },
    {
      group_id: groupId,
    },
  )

  return { ok: true, moved: true }
}

/** Accepted primary advisees of an advisor, as ids only. */
async function acceptedAdviseeIds(advisorId: string): Promise<string[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id')
    .eq('advisor_id', advisorId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .is('effective_to', null)

  return [...new Set((data ?? []).map((row) => row.student_id))]
}

/**
 * A newly created group adopts the advisor's accepted advisees. This matters
 * for the office flow, where a guide may have been accepted before the
 * professor had a group.
 */
async function backfillAcceptedScholars(
  actor: SessionUser,
  advisorId: string,
  groupId: string,
): Promise<number> {
  const studentIds = await acceptedAdviseeIds(advisorId)
  if (studentIds.length === 0) return 0

  let moved = 0
  for (const studentId of studentIds) {
    if (studentId === advisorId) continue
    const outcome = await placeScholarInGroup(actor, studentId, groupId)
    if (outcome.ok && outcome.moved) moved += 1
  }
  return moved
}

// ── Groups ──────────────────────────────────────────────────────────────────

const groupCodeSchema = z
  .string()
  .trim()
  .min(2, 'Give the group a short code.')
  .max(16, 'Keep the code to 16 characters.')
  .regex(/^[A-Za-z0-9-]+$/, 'Use letters, digits and hyphens only.')
  .transform((value) => value.toUpperCase())

const createGroupSchema = z.object({
  name: z.string().trim().min(2, 'Give the group a name.').max(120),
  code: groupCodeSchema.optional(),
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
    return {
      ok: false,
      message: 'Complete two-factor authentication before creating a group.',
    }
  }

  const parsed = createGroupSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const centre = isCentre(session.roles)
  const advisorId = data.advisorId ?? session.id

  if (advisorId !== session.id && !centre) {
    return {
      ok: false,
      message:
        'Only the office, the chair or an administrator may create a group for someone else.',
    }
  }
  if (advisorId === session.id && !isFaculty(session.roles)) {
    return {
      ok: false,
      message: 'A group belongs to a professor. Ask the office to create one.',
    }
  }

  const advisorRoles = await liveRolesOf(advisorId)
  if (!isFaculty(advisorRoles)) {
    return {
      ok: false,
      message: 'The group advisor must hold an active professor or chair role.',
    }
  }

  const supabase = await createClient()
  const { data: advisor } = await supabase
    .from('profiles')
    .select('id, status, org_id')
    .eq('id', advisorId)
    .maybeSingle()

  if (!advisor || advisor.status !== 'active') {
    return { ok: false, message: 'The group advisor must be an active account.' }
  }

  // A group belongs to the advisor's org (0081). A centre person acting in
  // another org must not pull a professor into it; the RLS write policy would
  // refuse, but the message is clearer here.
  const targetOrgId = advisor.org_id ?? session.orgId
  if (
    !session.roles.includes('super_admin') &&
    targetOrgId !== null &&
    targetOrgId !== session.orgId
  ) {
    return {
      ok: false,
      message: 'That professor belongs to another organisation.',
    }
  }

  // RLS (`prof_groups_write`) already permits the advisor or centre staff.
  const { data: created, error } = await supabase
    .from('prof_groups')
    .insert({
      name: data.name,
      code: data.code ?? null,
      advisor_id: advisorId,
      description:
        data.description && data.description.length > 0 ? data.description : null,
      ...(targetOrgId ? { org_id: targetOrgId } : {}),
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

  // An already-accepted advisee follows their guide into the new group.
  const moved = await backfillAcceptedScholars(session, advisorId, created.id)
  const baseMessage =
    centre && advisorId !== session.id ? 'Group created.' : 'Your group was created.'
  const movedMessage =
    moved > 0
      ? ` ${moved} ${moved === 1 ? 'scholar was' : 'scholars were'} moved into it.`
      : ''

  return {
    ok: true,
    message: `${baseMessage}${movedMessage}`,
    id: created.id,
  }
}

const updateGroupSchema = z.object({
  groupId: z.uuid('Choose a valid group.'),
  name: z.string().trim().min(2, 'Give the group a name.').max(120),
  code: groupCodeSchema.optional(),
  description: z.string().trim().max(1000).optional(),
})

export async function updateGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before editing a group.',
    }
  }

  const parsed = updateGroupSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return {
      ok: false,
      message: 'Only the group advisor, the office or the chair may edit this group.',
    }
  }

  const { error } = await supabase
    .from('prof_groups')
    .update({
      name: parsed.data.name,
      code: parsed.data.code ?? null,
      description:
        parsed.data.description && parsed.data.description.length > 0
          ? parsed.data.description
          : null,
    })
    .eq('id', group.id)

  if (error)
    return { ok: false, message: databaseMessage(error, 'Could not save the group.') }

  await writeAudit(
    session,
    'group.update',
    group.advisor_id,
    { name: group.name },
    {
      group_id: group.id,
      name: parsed.data.name,
    },
  )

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
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before changing group membership.',
    }
  }

  const parsed = memberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return {
      ok: false,
      message: 'Only the group advisor, the office or the chair may add members.',
    }
  }

  if (parsed.data.studentId === group.advisor_id) {
    return {
      ok: false,
      message: 'The group advisor cannot also be a member of their own group.',
    }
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

  // A group and its members share one org (0081). The write below uses the
  // service client, so this is the check that keeps it inside the tenant.
  if (!(await belongsToOrg(parsed.data.studentId, group.org_id))) {
    return { ok: false, message: 'That scholar belongs to another organisation.' }
  }

  // `profiles_update_admin` excludes the office, so the checked write below uses
  // the service-role client; the actor was asserted above.
  const admin = createAdminClient()
  const { data: updated, error } = await admin
    .from('profiles')
    .update({ group_id: group.id })
    .eq('id', parsed.data.studentId)
    .select('id')

  if (error)
    return { ok: false, message: databaseMessage(error, 'Could not add the scholar.') }
  if (!updated || updated.length === 0) {
    return {
      ok: false,
      message: 'That scholar could not be updated. Refresh and try again.',
    }
  }

  await writeAudit(
    session,
    'group.member.add',
    parsed.data.studentId,
    {
      group_id: scholar.group_id,
    },
    {
      group_id: group.id,
    },
  )

  return { ok: true, message: 'Scholar added to the group.' }
}

const removeMemberSchema = z.object({
  groupId: z.uuid('Choose a valid group.'),
  studentId: z.uuid('Choose a valid scholar.'),
})

export async function removeScholarFromGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }

  const parsed = removeMemberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const group = await loadGroup(supabase, parsed.data.groupId)
  if (!group) return { ok: false, message: 'That group is not available to you.' }

  if (group.advisor_id !== session.id && !isCentre(session.roles)) {
    return {
      ok: false,
      message: 'Only the group advisor, the office or the chair may remove members.',
    }
  }

  const admin = createAdminClient()
  const { data: updated, error } = await admin
    .from('profiles')
    .update({ group_id: null })
    .eq('id', parsed.data.studentId)
    .eq('group_id', group.id)
    .select('id')

  if (error)
    return { ok: false, message: databaseMessage(error, 'Could not remove the scholar.') }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'That scholar is no longer in this group.' }
  }

  await writeAudit(
    session,
    'group.member.remove',
    parsed.data.studentId,
    {
      group_id: group.id,
    },
    {
      group_id: null,
    },
  )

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
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }
  if (!isCentre(session.roles)) {
    return {
      ok: false,
      message: 'Only the office, the chair or an administrator may allocate a guide.',
    }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before allocating a guide.',
    }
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
    supabase
      .from('profiles')
      .select('id, full_name, status')
      .eq('id', data.studentId)
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('id, full_name, status')
      .eq('id', data.advisorId)
      .maybeSingle(),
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
    return {
      ok: false,
      message: 'Guide allocation applies to PhD, M.Tech or project staff accounts.',
    }
  }
  if (!isFaculty(advisorRoles)) {
    return {
      ok: false,
      message: 'The guide must hold an active professor or chair role.',
    }
  }

  const { data: pending } = await supabase
    .from('advisor_assignments')
    .select('id')
    .eq('student_id', data.studentId)
    .eq('advisor_id', data.advisorId)
    .eq('status', 'pending')
    .maybeSingle()

  if (pending) {
    return {
      ok: false,
      message: `A request to ${advisor.full_name} is already awaiting a response.`,
    }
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
    return {
      ok: false,
      message: databaseMessage(closeError, 'Could not close the existing guide record.'),
    }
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
    return {
      ok: false,
      message: databaseMessage(insertError, 'Could not file the guide request.'),
    }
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
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }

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

  // Acceptance also joins the professor's research group. The group is prepared
  // first so a failed create cannot leave an accepted guide without one.
  let groupId: string | null = null
  if (parsed.data.decision === 'accept' && assignment.student_id !== session.id) {
    groupId = await ensureAdvisorGroup(session, {
      id: session.id,
      fullName: session.fullName,
    })
    if (!groupId) {
      return {
        ok: false,
        message:
          'Your research group could not be prepared. Try again, or ask the office.',
      }
    }
  }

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
      return {
        ok: false,
        message: databaseMessage(closeError, 'Could not close the previous guide.'),
      }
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
    return {
      ok: false,
      message: databaseMessage(error, 'Could not record your response.'),
    }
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

  if (groupId) {
    const placed = await placeScholarInGroup(session, assignment.student_id, groupId)
    if (!placed.ok) {
      return {
        ok: false,
        message:
          'Guide accepted, but the scholar could not join your group. Add them from Research groups.',
      }
    }
  }

  return {
    ok: true,
    message:
      parsed.data.decision === 'accept'
        ? 'Guide request accepted.'
        : 'Guide request declined.',
  }
}

const syncAdviseeSchema = z.object({
  studentId: z.uuid('Choose a valid scholar.'),
})

/**
 * Office confirmation of an accepted assignment.
 *
 * Acceptance normally joins the group by itself; this action exists for
 * assignments accepted before the two were wired together, and for an office
 * that needs to repair one. Idempotent: a scholar already in the guide's group
 * is reported unchanged and no audit row is written.
 */
export async function syncAdviseeGroup(input: unknown): Promise<GroupActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active')
    return { ok: false, message: 'Your account is not active.' }
  if (!isCentre(session.roles)) {
    return {
      ok: false,
      message:
        'Only the office, the chair or an administrator may confirm a guide group.',
    }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before placing a scholar.',
    }
  }

  const parsed = syncAdviseeSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const admin = createAdminClient()
  const { data: assignment } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_from')
    .eq('student_id', parsed.data.studentId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .is('effective_to', null)
    .order('effective_from', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!assignment) {
    return { ok: false, message: 'That scholar has no accepted guide.' }
  }
  if (assignment.advisor_id === parsed.data.studentId) {
    return { ok: false, message: 'A guide cannot be a member of their own group.' }
  }

  const { data: advisor } = await admin
    .from('profiles')
    .select('full_name, status')
    .eq('id', assignment.advisor_id)
    .maybeSingle()

  if (!advisor || advisor.status !== 'active') {
    return { ok: false, message: 'The guide account is not active.' }
  }

  const groupId = await ensureAdvisorGroup(session, {
    id: assignment.advisor_id,
    fullName: advisor.full_name,
  })
  if (!groupId) {
    return { ok: false, message: "The guide's group could not be created. Try again." }
  }

  const placed = await placeScholarInGroup(session, parsed.data.studentId, groupId)
  if (!placed.ok) {
    return {
      ok: false,
      message: 'Could not place the scholar in the group. Refresh and try again.',
    }
  }

  return {
    ok: true,
    message: placed.moved
      ? `Scholar placed in ${advisor.full_name}'s research group.`
      : `That scholar is in ${advisor.full_name}'s research group.`,
  }
}
