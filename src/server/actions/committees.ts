'use server'

import { randomBytes } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  committeeKindLabel,
  committeeMemberRoleLabel,
  kindForScholarRoles,
  scholarshipProgram,
} from '@/components/committees/format'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'

/**
 * Scholar committees (DC / APC) and TA-guide assignment.
 *
 * A committee belongs to one scholar and one kind; its members are either
 * internal accounts or external reviewers who never get an account. External
 * members read only approved progress reports through an unguessable token, and
 * every mutation mirrors the database policy before it is attempted.
 *
 * Reads and writes use the user client where RLS expresses the rule; the
 * service client is reached for only two things: role grants (hidden from the
 * office by `user_roles_select`) and `profiles.ta_guide_id` (the office cannot
 * update a profile through `profiles_update_admin`). Both are narrow and the
 * actor has been asserted first.
 */

export type CommitteeActionResult =
  | { ok: true; message: string; id?: string; token?: string }
  | { ok: false; message: string }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const
const MEMBER_ROLES = ['chair', 'member', 'co_guide', 'guide'] as const
const TOKEN_LIFETIME_DAYS = 180

type Client = Awaited<ReturnType<typeof createClient>>

function todayISO(): string {
  return new Date().toISOString().slice(0, 10)
}

function expiryISO(days = TOKEN_LIFETIME_DAYS): string {
  return new Date(Date.now() + days * 86_400_000).toISOString()
}

function newAccessToken(): string {
  return randomBytes(24).toString('hex')
}

function isCentre(roles: readonly RoleKey[]): boolean {
  return hasAnyRole(roles, CENTRE_ROLES)
}

function mfaPending(session: SessionUser): boolean {
  return session.mfaRequired && session.aal !== 'aal2'
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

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

/** Mirror of `app.is_advisor_of()`: an accepted assignment in force today. */
async function isAdvisorOf(actorId: string, scholarId: string): Promise<boolean> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('id, effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('advisor_id', actorId)
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  return (data ?? []).some(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
}

async function mayManageScholar(
  session: SessionUser,
  scholarId: string,
): Promise<boolean> {
  if (isCentre(session.roles)) return true
  if (!hasAnyRole(session.roles, FACULTY_ROLES)) return false
  return isAdvisorOf(session.id, scholarId)
}

function databaseMessage(
  error: { code?: string; message: string } | null,
  fallback: string,
): string {
  if (!error) return fallback
  if (error.code === '23505') return 'That record already exists.'
  if (error.code === '23503') return 'That person or committee no longer exists.'
  if (error.code === '23514') return 'The database rejected these values.'
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'Your role cannot make this change.'
  }
  return fallback
}

async function writeAudit(
  actor: SessionUser,
  action: string,
  entityType: 'committee' | 'profile',
  entityId: string,
  before: Record<string, string | null> | null,
  after: Record<string, string | null>,
) {
  const admin = createAdminClient()
  const { error } = await admin.from('audit_log').insert({
    actor_id: actor.id,
    actor_role: actor.primaryRole,
    action,
    entity_type: entityType,
    entity_id: entityId,
    before,
    after,
  })

  if (error) console.error(`${action} audit write failed:`, error.message)
}

async function loadScholar(scholarId: string) {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, full_name, email, status')
    .eq('id', scholarId)
    .maybeSingle()
  return data
}

/** The academic guide in force today, used to name them in invitations. */
async function currentGuide(
  scholarId: string,
): Promise<{ id: string; full_name: string } | null> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data: assignment } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  const active = (assignment ?? []).find(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  if (!active) return null

  const { data } = await admin
    .from('profiles')
    .select('id, full_name')
    .eq('id', active.advisor_id)
    .maybeSingle()
  return data ?? null
}

async function loadCommittee(supabase: Client, committeeId: string) {
  const { data } = await supabase
    .from('scholar_committees')
    .select('id, scholar_id, kind, status')
    .eq('id', committeeId)
    .maybeSingle()
  return data
}

async function loadMember(supabase: Client, memberId: string) {
  const { data } = await supabase
    .from('scholar_committee_members')
    .select(
      'id, committee_id, user_id, external_name, external_email, member_role, access_token',
    )
    .eq('id', memberId)
    .maybeSingle()
  return data
}

async function sendInviteEmail(args: {
  to: string
  memberName: string
  memberRole: string
  external: boolean
  scholarName: string
  program: string
  guideName: string | null
  token: string
  committeeId: string
}): Promise<boolean> {
  const role = committeeMemberRoleLabel(args.memberRole)
  const link = `${env.appUrl.replace(/\/+$/, '')}/committee/${args.token}`

  const guideLine = args.guideName
    ? `Academic guide: ${args.guideName}.`
    : 'Academic guide: not recorded.'

  const text = args.external
    ? [
        `Dear ${args.memberName},`,
        '',
        `You have been added as ${role} on the progress committee of ${args.scholarName} (${args.program}).`,
        guideLine,
        '',
        'Use the private link below to read the progress reports the guide has approved. It stops working when it expires or the committee is closed.',
        link,
        '',
        'This link is personal. Please do not forward it.',
        'CQST, IIT Mandi',
      ].join('\n')
    : [
        `Dear ${args.memberName},`,
        '',
        `You have been added as ${role} on the progress committee of ${args.scholarName} (${args.program}).`,
        guideLine,
        '',
        'Use the private link below to read the progress reports the guide has approved. You can also open the committee from the portal if your role allows.',
        link,
        '',
        'CQST, IIT Mandi',
      ].join('\n')

  const html = brandedEmail(
    `<p>Dear ${escapeHtml(args.memberName)},</p>
<p>You have been added as <strong>${escapeHtml(role)}</strong> on the progress committee of <strong>${escapeHtml(args.scholarName)}</strong> (${escapeHtml(args.program)}).</p>
<p>${escapeHtml(guideLine)}</p>
<p>${
      args.external
        ? 'Use the private link below to read the progress reports the guide has approved. It stops working when it expires or the committee is closed. This link is personal; please do not forward it.'
        : 'Use the private link below to read the progress reports the guide has approved. You can also open the committee from the portal if your role allows.'
    }</p>`,
    {
      eyebrow: 'Committee review',
      action: { label: 'Open review link', url: link },
    },
  )

  try {
    await queueAndSendEmail({
      to: [{ email: args.to, name: args.memberName }],
      subject: `CQST progress committee — ${args.scholarName}`,
      text,
      html,
      template: 'committee.invite',
      entityType: 'committee',
      entityId: args.committeeId,
    })
    return true
  } catch (error) {
    console.error('committee invite email failed:', error)
    return false
  }
}

// ── Committees ──────────────────────────────────────────────────────────────

const createCommitteeSchema = z.object({
  scholarId: z.uuid('Choose a valid scholar.'),
  kind: z.enum(['dc', 'apc'], 'Choose DC or APC.'),
})

export async function createCommitteeAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can form a committee.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before forming a committee.',
    }
  }

  const parsed = createCommitteeSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const { scholarId, kind } = parsed.data
  if (!(await mayManageScholar(session, scholarId))) {
    return {
      ok: false,
      message:
        'Only the office, the chair, an administrator or the scholar’s guide may form a committee.',
    }
  }

  const scholar = await loadScholar(scholarId)
  if (!scholar || scholar.status !== 'active') {
    return { ok: false, message: 'Choose an active scholar account.' }
  }

  const roles = await liveRolesOf(scholarId)
  const inferred = kindForScholarRoles(roles)
  if (!inferred) {
    return {
      ok: false,
      message: 'This account does not carry a degree that uses a committee.',
    }
  }
  if (inferred !== kind && !isCentre(session.roles)) {
    return {
      ok: false,
      message: `A ${scholarshipProgram(roles)} is reviewed by the ${committeeKindLabel(inferred)}. Ask the office to override it.`,
    }
  }

  const supabase = await createClient()
  const { data: existing } = await supabase
    .from('scholar_committees')
    .select('id')
    .eq('scholar_id', scholarId)
    .eq('kind', kind)
    .maybeSingle()

  if (existing) {
    revalidatePath(`/admin/committees/${scholarId}`)
    return {
      ok: true,
      message: `The ${committeeKindLabel(kind)} is already formed.`,
      id: existing.id,
    }
  }

  const { data: created, error } = await supabase
    .from('scholar_committees')
    .insert({ scholar_id: scholarId, kind, created_by: session.id })
    .select('id')
    .single()

  if (error || !created) {
    // A concurrent create hits the unique (scholar_id, kind) index; re-read it
    // so a double click is idempotent rather than an error.
    if (error?.code === '23505') {
      const { data: raced } = await supabase
        .from('scholar_committees')
        .select('id')
        .eq('scholar_id', scholarId)
        .eq('kind', kind)
        .maybeSingle()
      if (raced) {
        revalidatePath(`/admin/committees/${scholarId}`)
        return { ok: true, message: 'The committee is already formed.', id: raced.id }
      }
    }
    return { ok: false, message: databaseMessage(error, 'Could not form the committee.') }
  }

  await writeAudit(session, 'committee.create', 'profile', scholarId, null, {
    committee_id: created.id,
    kind,
  })

  revalidatePath(`/admin/committees/${scholarId}`)
  revalidatePath('/admin/committees')

  return {
    ok: true,
    message: `${committeeKindLabel(kind)} formed. Add its members next.`,
    id: created.id,
  }
}

const blank = (value: unknown): unknown =>
  value === null || (typeof value === 'string' && value.trim() === '') ? undefined : value

const addMemberSchema = z.object({
  committeeId: z.uuid('Choose a valid committee.'),
  userId: z.preprocess(blank, z.uuid('Choose a valid member.').optional()),
  externalName: z.preprocess(blank, z.string().trim().min(2).max(160).optional()),
  externalEmail: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email('Use a valid email address.'))
      .optional(),
  ),
  externalAffiliation: z.preprocess(blank, z.string().trim().max(160).optional()),
  externalTitle: z.preprocess(blank, z.string().trim().max(160).optional()),
  memberRole: z.enum(MEMBER_ROLES, 'Choose the committee role.'),
})

export async function addCommitteeMemberAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change a committee.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before adding a member.',
    }
  }

  const parsed = addMemberSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const external = data.userId === undefined

  if (external && !data.externalEmail) {
    return {
      ok: false,
      message:
        'An external reviewer needs an email address. Choose a person from the directory for an internal member.',
    }
  }
  if (!external && data.externalEmail) {
    return {
      ok: false,
      message: 'Choose either a directory member or an external reviewer, not both.',
    }
  }

  const supabase = await createClient()
  const committee = await loadCommittee(supabase, data.committeeId)
  if (!committee) return { ok: false, message: 'That committee is not available to you.' }
  if (committee.status !== 'active') {
    return { ok: false, message: 'This committee is closed.' }
  }
  if (!(await mayManageScholar(session, committee.scholar_id))) {
    return {
      ok: false,
      message:
        'Only the office, the chair, an administrator or the scholar’s guide may add members.',
    }
  }

  const scholar = await loadScholar(committee.scholar_id)
  if (!scholar) return { ok: false, message: 'The scholar record could not be read.' }
  const scholarRoles = await liveRolesOf(committee.scholar_id)
  const program = scholarshipProgram(scholarRoles)
  const guide = await currentGuide(committee.scholar_id)

  let memberName = data.externalName ?? ''
  let memberEmail = data.externalEmail ?? ''

  if (data.userId) {
    const admin = createAdminClient()
    const { data: internal } = await admin
      .from('profiles')
      .select('id, full_name, email, status')
      .eq('id', data.userId)
      .maybeSingle()

    if (!internal || internal.status !== 'active') {
      return { ok: false, message: 'Choose an active directory member.' }
    }
    if (internal.id === committee.scholar_id) {
      return { ok: false, message: 'A scholar cannot sit on their own committee.' }
    }

    const { data: duplicate } = await supabase
      .from('scholar_committee_members')
      .select('id')
      .eq('committee_id', committee.id)
      .eq('user_id', internal.id)
      .maybeSingle()

    if (duplicate) {
      return { ok: false, message: `${internal.full_name} is already on this committee.` }
    }

    memberName = internal.full_name
    memberEmail = internal.email
  } else if (data.externalEmail) {
    const { data: duplicate } = await supabase
      .from('scholar_committee_members')
      .select('id')
      .eq('committee_id', committee.id)
      .eq('external_email', data.externalEmail)
      .maybeSingle()

    if (duplicate) {
      return {
        ok: false,
        message: 'That external reviewer is already on this committee.',
      }
    }
  }

  const token = newAccessToken()
  const { data: created, error } = await supabase
    .from('scholar_committee_members')
    .insert({
      committee_id: committee.id,
      user_id: data.userId ?? null,
      external_name: external ? (data.externalName ?? null) : null,
      external_email: external ? (data.externalEmail ?? null) : null,
      external_affiliation: external ? (data.externalAffiliation ?? null) : null,
      external_title: external ? (data.externalTitle ?? null) : null,
      member_role: data.memberRole,
      access_token: token,
      token_expires_at: expiryISO(),
      added_by: session.id,
    })
    .select('id')
    .single()

  if (error || !created) {
    return { ok: false, message: databaseMessage(error, 'Could not add the member.') }
  }

  const emailed = await sendInviteEmail({
    to: memberEmail,
    memberName,
    memberRole: data.memberRole,
    external,
    scholarName: scholar.full_name,
    program,
    guideName: guide?.full_name ?? null,
    token,
    committeeId: committee.id,
  })

  await writeAudit(session, 'committee.member.add', 'committee', committee.id, null, {
    member_id: created.id,
    member_role: data.memberRole,
    external: String(external),
  })

  revalidatePath(`/admin/committees/${committee.scholar_id}`)

  return {
    ok: true,
    message: emailed
      ? `Member added. An invitation was sent to ${memberEmail}.`
      : 'Member added. The invitation email could not be queued; copy the review link below.',
    id: created.id,
    token,
  }
}

const memberIdSchema = z.preprocess(
  (value) => (typeof value === 'string' ? { memberId: value } : value),
  z.object({ memberId: z.uuid('Choose a valid member.') }),
)

export async function removeCommitteeMemberAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change a committee.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before removing a member.',
    }
  }

  const parsed = memberIdSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const member = await loadMember(supabase, parsed.data.memberId)
  if (!member) return { ok: false, message: 'That member is not available to you.' }

  const committee = await loadCommittee(supabase, member.committee_id)
  if (!committee) return { ok: false, message: 'That committee is not available to you.' }
  if (!(await mayManageScholar(session, committee.scholar_id))) {
    return {
      ok: false,
      message:
        'Only the office, the chair, an administrator or the scholar’s guide may remove members.',
    }
  }

  const { error } = await supabase
    .from('scholar_committee_members')
    .delete()
    .eq('id', member.id)

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not remove the member.') }
  }

  await writeAudit(
    session,
    'committee.member.remove',
    'committee',
    committee.id,
    {
      member_id: member.id,
      member_role: member.member_role,
    },
    {},
  )

  revalidatePath(`/admin/committees/${committee.scholar_id}`)
  return { ok: true, message: 'Member removed.' }
}

export async function rotateCommitteeTokenAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can rotate a link.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before rotating a link.',
    }
  }

  const parsed = memberIdSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const member = await loadMember(supabase, parsed.data.memberId)
  if (!member) return { ok: false, message: 'That member is not available to you.' }

  const committee = await loadCommittee(supabase, member.committee_id)
  if (!committee) return { ok: false, message: 'That committee is not available to you.' }
  if (!(await mayManageScholar(session, committee.scholar_id))) {
    return {
      ok: false,
      message:
        'Only the office, the chair, an administrator or the scholar’s guide may rotate a link.',
    }
  }

  const token = newAccessToken()
  const { error } = await supabase
    .from('scholar_committee_members')
    .update({ access_token: token, token_expires_at: expiryISO() })
    .eq('id', member.id)

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not rotate the link.') }
  }

  await writeAudit(session, 'committee.member.rotate', 'committee', committee.id, null, {
    member_id: member.id,
  })

  revalidatePath(`/admin/committees/${committee.scholar_id}`)
  return { ok: true, message: 'A new review link was issued.', token }
}

const committeeIdSchema = z.preprocess(
  (value) => (typeof value === 'string' ? { committeeId: value } : value),
  z.object({ committeeId: z.uuid('Choose a valid committee.') }),
)

export async function closeCommitteeAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can close a committee.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before closing a committee.',
    }
  }

  const parsed = committeeIdSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const committee = await loadCommittee(supabase, parsed.data.committeeId)
  if (!committee) return { ok: false, message: 'That committee is not available to you.' }
  if (!(await mayManageScholar(session, committee.scholar_id))) {
    return {
      ok: false,
      message:
        'Only the office, the chair, an administrator or the scholar’s guide may close a committee.',
    }
  }
  if (committee.status === 'closed') {
    return { ok: true, message: 'This committee is already closed.' }
  }

  const { error } = await supabase
    .from('scholar_committees')
    .update({ status: 'closed' })
    .eq('id', committee.id)

  if (error) {
    return {
      ok: false,
      message: databaseMessage(error, 'Could not close the committee.'),
    }
  }

  // Closing ends every external review link. Leaving them live would let a
  // reviewer keep reading reports after the committee has been disbanded.
  const { error: revokeError } = await supabase
    .from('scholar_committee_members')
    .update({ token_expires_at: new Date().toISOString() })
    .eq('committee_id', committee.id)

  if (revokeError) {
    console.error('committee token revoke failed:', revokeError.message)
  }

  await writeAudit(
    session,
    'committee.close',
    'committee',
    committee.id,
    {
      status: committee.status,
    },
    { status: 'closed' },
  )

  revalidatePath(`/admin/committees/${committee.scholar_id}`)
  revalidatePath('/admin/committees')
  return { ok: true, message: 'Committee closed and review links revoked.' }
}

// ── TA guide ────────────────────────────────────────────────────────────────

const assignTaSchema = z.object({
  scholarId: z.uuid('Choose a valid scholar.'),
  taGuideId: z.uuid('Choose a professor.'),
  reason: z.preprocess(blank, z.string().trim().max(400).optional()),
})

export async function assignTaGuideAction(
  input: unknown,
): Promise<CommitteeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can assign a TA guide.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before assigning a TA guide.',
    }
  }

  const parsed = assignTaSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const { scholarId, taGuideId } = parsed.data

  if (!hasAnyRole(session.roles, ['office', 'chair', 'prof', 'super_admin'])) {
    return {
      ok: false,
      message:
        'Only the office, the chair, the guide or an administrator may assign a TA guide.',
    }
  }
  if (!isCentre(session.roles) && session.roles.includes('prof')) {
    if (!(await isAdvisorOf(session.id, scholarId))) {
      return {
        ok: false,
        message: 'A professor may assign a TA guide only for their own advisee.',
      }
    }
  }
  if (scholarId === taGuideId) {
    return { ok: false, message: 'A scholar cannot be their own TA guide.' }
  }

  const scholar = await loadScholar(scholarId)
  if (!scholar || scholar.status !== 'active') {
    return { ok: false, message: 'Choose an active scholar account.' }
  }

  const guide = await loadScholar(taGuideId)
  if (!guide || guide.status !== 'active') {
    return { ok: false, message: 'Choose an active professor account.' }
  }
  const guideRoles = await liveRolesOf(taGuideId)
  if (!hasAnyRole(guideRoles, FACULTY_ROLES)) {
    return {
      ok: false,
      message: 'The TA guide must hold an active professor or chair role.',
    }
  }

  const admin = createAdminClient()
  const { data: current } = await admin
    .from('profiles')
    .select('ta_guide_id')
    .eq('id', scholarId)
    .maybeSingle()

  if (current?.ta_guide_id === taGuideId) {
    return {
      ok: true,
      message: `${guide.full_name} is already the TA guide for ${scholar.full_name}.`,
    }
  }

  const supabase = await createClient()
  const today = todayISO()

  const { error: closeError } = await supabase
    .from('ta_guide_history')
    .update({ effective_to: today })
    .eq('scholar_id', scholarId)
    .is('effective_to', null)

  if (closeError) {
    return {
      ok: false,
      message: databaseMessage(
        closeError,
        'Could not close the previous TA-guide record.',
      ),
    }
  }

  const { data: created, error } = await supabase
    .from('ta_guide_history')
    .insert({
      scholar_id: scholarId,
      ta_guide_id: taGuideId,
      effective_from: today,
      changed_by: session.id,
      reason: parsed.data.reason ?? null,
    })
    .select('id')
    .single()

  if (error || !created) {
    return {
      ok: false,
      message: databaseMessage(error, 'Could not record the TA-guide assignment.'),
    }
  }

  // `profiles_update_admin` admits the super admin and the chair but not the
  // office, yet the office runs this allocation. The actor is asserted above.
  const { error: profileError } = await admin
    .from('profiles')
    .update({ ta_guide_id: taGuideId })
    .eq('id', scholarId)

  if (profileError) {
    return {
      ok: false,
      message:
        'The history was recorded but the profile could not be updated. Refresh and correct it.',
    }
  }

  await writeAudit(
    session,
    'ta.guide.assign',
    'profile',
    scholarId,
    {
      ta_guide_id: current?.ta_guide_id ?? null,
    },
    {
      ta_guide_id: taGuideId,
      history_id: created.id,
    },
  )

  const scholarLink = `${env.appUrl.replace(/\/+$/, '')}/progress`
  const guideText = [
    `Dear ${scholar.full_name},`,
    '',
    `${guide.full_name} is now your TA guide.`,
    '',
    'Open your progress page in the portal to see your committee and reports.',
    scholarLink,
    '',
    'CQST, IIT Mandi',
  ].join('\n')

  const guideHtml = brandedEmail(
    `<p>Dear ${escapeHtml(scholar.full_name)},</p>
<p><strong>${escapeHtml(guide.full_name)}</strong> is now your TA guide.</p>
<p>Open your progress page in the portal to see your committee and reports.</p>`,
    {
      eyebrow: 'TA guide',
      action: { label: 'Open progress reports', url: scholarLink },
    },
  )

  const taLink = `${env.appUrl.replace(/\/+$/, '')}/progress`
  const taText = [
    `Dear ${guide.full_name},`,
    '',
    `You are now the TA guide for ${scholar.full_name}.`,
    '',
    'The assignment is recorded in the portal.',
    taLink,
    '',
    'CQST, IIT Mandi',
  ].join('\n')

  const taHtml = brandedEmail(
    `<p>Dear ${escapeHtml(guide.full_name)},</p>
<p>You are now the TA guide for <strong>${escapeHtml(scholar.full_name)}</strong>.</p>
<p>The assignment is recorded in the portal.</p>`,
    {
      eyebrow: 'TA guide',
      action: { label: 'Open the portal', url: taLink },
    },
  )

  await Promise.all([
    queueAndSendEmail({
      to: [{ email: scholar.email, name: scholar.full_name }],
      subject: `CQST — ${guide.full_name} is your TA guide`,
      text: guideText,
      html: guideHtml,
      template: 'ta.guide.assign.scholar',
      entityType: 'profile',
      entityId: scholarId,
    }).catch((error: unknown) => {
      console.error('TA guide scholar email failed:', error)
    }),
    queueAndSendEmail({
      to: [{ email: guide.email, name: guide.full_name }],
      subject: `CQST — TA guide for ${scholar.full_name}`,
      text: taText,
      html: taHtml,
      template: 'ta.guide.assign.guide',
      entityType: 'profile',
      entityId: taGuideId,
    }).catch((error: unknown) => {
      console.error('TA guide professor email failed:', error)
    }),
  ])

  revalidatePath(`/admin/committees/${scholarId}`)
  revalidatePath('/progress')

  return {
    ok: true,
    message: `${guide.full_name} is now the TA guide for ${scholar.full_name}.`,
    id: created.id,
  }
}
