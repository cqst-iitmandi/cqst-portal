'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { adminCopy } from '@/components/admin/copy'
import {
  canGrant,
  canRevoke,
  canSetStatus,
  canTransferChair,
  type AdminOrgAuthority,
} from '@/components/admin/permissions'
import type { AccountStatus, AdminActionResult } from '@/components/admin/types'
import { isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasRequiredAal } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'
import { loadOrgsForUsers } from '@/server/queries/org-context'
import type { Json, ProfileStatus } from '@/types/database'

/**
 * Administration console mutations.
 *
 * Business rules are enforced here, not only in the UI. The database is still
 * the authority: the hash-chained audit trigger, the last-super-admin guard,
 * `app.can_grant_role()`, `public.transfer_chair()` and the profile column
 * guard all run regardless of the client used.
 *
 * `office` retains status moderation (below `super_admin`) and, with `chair`,
 * `transferChair()` for its own org. Role grants and revokes are restricted to
 * `chair` (< chair) and `super_admin` and run strictly through the RLS-scoped
 * user client. Seat authority (§0045) decides who may act in an org; a stale
 * global grant does not.
 */

const statusSchema = z.object({
  userId: z.string().uuid(),
  status: z.enum(['active', 'on_hold', 'blocked']),
  reason: z.string().trim().max(500).optional(),
})

const roleSchema = z.object({
  userId: z.string().uuid(),
  roleKey: z.string().min(1).max(40),
})

const transferSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters.').max(500),
  /** The org whose chair seat moves. Omitted: the target's primary org. */
  orgId: z.string().uuid().optional(),
})

interface TargetAccount {
  id: string
  email: string
  fullName: string
  status: ProfileStatus
  roles: RoleKey[]
  /** Active org memberships; `undefined` when the org layer is unavailable. */
  orgIds?: readonly string[]
  primaryOrgId: string | null
}

function fail(message: string): AdminActionResult {
  return { ok: false, message }
}

function saved(audited: boolean): AdminActionResult {
  return audited ? { ok: true } : { ok: true, message: adminCopy.actions.auditWarning }
}

function isLive(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

function sortedRoles(roles: readonly RoleKey[]): RoleKey[] {
  return [...new Set(roles)]
}

/** The console only grants global roles; scoped grants are left to their module. */
function isEmptyScope(scope: Json): boolean {
  // `coalesce(scope, '{}')` is the unique-index key, so a NULL scope is the
  // global grant too.
  if (scope === null) return true
  if (typeof scope !== 'object' || Array.isArray(scope)) return false
  return Object.keys(scope).length === 0
}

function databaseMessage(error: { message: string }): string {
  if (error.message.includes('last active super_admin')) {
    return 'The last active super administrator cannot be demoted, held or blocked.'
  }
  return adminCopy.common.actionFailed
}

type ActorLoadResult =
  | { ok: true; actor: SessionUser }
  | { ok: false; message: string }

async function loadActor(): Promise<ActorLoadResult> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Your session is not allowed to change accounts.' }
  }

  // Seat authority, not rank: a stale global `chair`/`office` grant no longer
  // administers an org once that org has a live seat (`0045` §4). A platform
  // super_admin stays outside the org plane. When the org layer is entirely
  // absent (no rows and no resolvable org), the pre-org global grant still
  // works so a transitional database is not locked out.
  const orgAdmin = session.orgs.some((org) => org.office || org.chair)
  const platformAdmin = session.roles.includes('super_admin')
  const legacyAdmin =
    session.orgs.length === 0 &&
    session.orgId === null &&
    session.roles.some((role) => role === 'office' || role === 'chair')
  if (!orgAdmin && !platformAdmin && !legacyAdmin) {
    return { ok: false, message: 'Your session is not allowed to change accounts.' }
  }

  if (!hasRequiredAal(session)) {
    return {
      ok: false,
      message:
        'Complete two-factor authentication (AAL2) before performing administrative actions.',
    }
  }
  return { ok: true, actor: session }
}

async function loadTarget(
  userId: string,
  actor: SessionUser,
): Promise<TargetAccount | null> {
  const supabase = await createClient()

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, email, full_name, status')
    .eq('id', userId)
    .maybeSingle()

  if (error || !profile) return null

  // The office cannot read another person's grants under RLS, and every action
  // needs the complete role set to make a safe decision. Chair and super admin
  // already have the grant policy, so only the office needs the service role.
  const roleClient =
    actor.roles.includes('super_admin') || actor.roles.includes('chair')
      ? supabase
      : createAdminClient()

  const { data: roleRows } = await roleClient
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)

  const roles: RoleKey[] = []
  for (const row of roleRows ?? []) {
    if (!isLive(row.expires_at) || !isRoleKey(row.role_key)) continue
    if (!roles.includes(row.role_key)) roles.push(row.role_key)
  }

  // Org membership decides which console actions may touch this account. A
  // `null` map means the org layer is unreachable, so the legacy single-org
  // rules apply (`orgIds` stays undefined).
  const orgMap = await loadOrgsForUsers([userId])
  const targetOrgs = orgMap?.get(userId)

  return {
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    status: profile.status,
    roles,
    orgIds: targetOrgs?.orgIds,
    primaryOrgId: targetOrgs?.primaryOrgId ?? null,
  }
}

/**
 * The actor's org authority, from the session's membership/seat context.
 * `undefined` when the person has no org rows at all (platform super admin or a
 * database before 0045), which lets the pre-org rank rules apply.
 */
function orgAuthority(actor: SessionUser): AdminOrgAuthority | undefined {
  if (actor.orgs.length === 0) return undefined
  return {
    orgIds: actor.orgs.map((org) => org.id),
    officeOrgIds: actor.orgs.filter((org) => org.office).map((org) => org.id),
    chairOrgIds: actor.orgs.filter((org) => org.chair).map((org) => org.id),
  }
}

function actorShape(actor: SessionUser) {
  const orgs = orgAuthority(actor)
  // Only pass the seat flags when the org layer is resolvable. An empty org
  // plane keeps the pre-0045 global-role fallback (a platform super_admin is
  // handled before these flags are read).
  return {
    id: actor.id,
    roles: actor.roles,
    ...(orgs ? { isOrgOffice: actor.isOrgOffice, isOrgChair: actor.isOrgChair } : {}),
    orgs,
  }
}

function targetShape(target: TargetAccount) {
  return {
    id: target.id,
    status: target.status,
    roles: target.roles,
    orgIds: target.orgIds,
  }
}

async function writableClient(actor: SessionUser) {
  // The office writes `profiles.status` through the service role because
  // `profiles_update_admin` excludes it; everybody else stays under RLS. The
  // decision is made from the live seat, never the stale global grant.
  if (actor.isSuperAdmin || actor.isOrgChair) {
    return createClient()
  }
  return createAdminClient()
}

async function countOtherActiveSuperAdmins(excludeUserId: string): Promise<number> {
  // Only a super admin can reach this check, so the caller's RLS client sees
  // every grant. The office and chair cannot act on a super administrator.
  const supabase = await createClient()

  const { data: grants } = await supabase
    .from('user_roles')
    .select('user_id, expires_at')
    .eq('role_key', 'super_admin')

  const otherIds = [
    ...new Set(
      (grants ?? [])
        .filter((grant) => isLive(grant.expires_at))
        .map((grant) => grant.user_id)
        .filter((id) => id !== excludeUserId),
    ),
  ]

  if (otherIds.length === 0) return 0

  const { data: profiles } = await supabase
    .from('profiles')
    .select('id, status')
    .in('id', otherIds)
    .eq('status', 'active')

  return profiles?.length ?? 0
}

/** True when the target is the only active super administrator left. */
async function isLastActiveSuperAdmin(target: TargetAccount): Promise<boolean> {
  if (target.status !== 'active' || !target.roles.includes('super_admin')) {
    return false
  }
  return (await countOtherActiveSuperAdmins(target.id)) === 0
}

interface AuditEntry {
  actor: SessionUser
  action: string
  entityId: string
  before: Json
  after: Json
}

async function writeAudit(entry: AuditEntry): Promise<boolean> {
  const row = {
    actor_id: entry.actor.id,
    actor_role: entry.actor.primaryRole,
    action: entry.action,
    entity_type: 'profile',
    entity_id: entry.entityId,
    before: entry.before,
    after: entry.after,
  }

  try {
    const supabase = await createClient()
    const { error } = await supabase.from('audit_log').insert(row)
    if (!error) return true

    // The insert policy requires actor_id = auth.uid(); in practice the user
    // client succeeds. The service role is only a fallback for an audit write
    // the caller cannot forge (the hash chain still covers it).
    const admin = createAdminClient()
    const { error: adminError } = await admin.from('audit_log').insert(row)
    if (!adminError) return true

    console.error('admin audit write failed:', error.message, adminError.message)
    return false
  } catch (error) {
    console.error('admin audit write failed:', error)
    return false
  }
}

function revalidateAccount(userId: string): void {
  revalidatePath('/admin')
  revalidatePath('/admin/users')
  revalidatePath(`/admin/users/${userId}`)
}

export async function setAccountStatus(
  userId: string,
  status: AccountStatus,
  reason?: string,
): Promise<AdminActionResult> {
  const parsed = statusSchema.safeParse({ userId, status, reason })
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? 'Check the request.')
  }

  const actorResult = await loadActor()
  if (!actorResult.ok) return fail(actorResult.message)
  const actor = actorResult.actor

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canSetStatus(actorShape(actor), targetShape(target), parsed.data.status)) {
    return fail('You cannot change this account to that status.')
  }

  const trimmedReason = parsed.data.reason?.trim() ?? ''
  if (parsed.data.status !== 'active' && trimmedReason.length < 5) {
    return fail('A reason is required to hold or block an account.')
  }

  if (target.status === parsed.data.status) {
    return { ok: true, message: 'No change.' }
  }

  if (parsed.data.status !== 'active' && (await isLastActiveSuperAdmin(target))) {
    return fail('The last active super administrator cannot be held or blocked.')
  }

  const supabase = await writableClient(actor)

  // Compare-and-set: two staff members acting at once must not overwrite each
  // other or record an audit `before` that never existed.
  const { data: updated, error } = await supabase
    .from('profiles')
    .update({ status: parsed.data.status })
    .eq('id', target.id)
    .eq('status', target.status)
    .select('id')

  if (error) return fail(databaseMessage(error))
  if (!updated || updated.length === 0) {
    return fail('This account changed while you were editing it. Reload and try again.')
  }

  // Session revocation uses the ban flag: `auth.admin.signOut` takes a JWT, not
  // a user id, and silently returned `{error}` for every account id.
  const admin = createAdminClient()
  try {
    if (parsed.data.status === 'blocked') {
      const { error: banError } = await admin.auth.admin.updateUserById(target.id, {
        ban_duration: '876000h',
      })
      if (banError) console.error('ban after block failed:', banError.message)
    } else if (parsed.data.status === 'active') {
      const { error: unbanError } = await admin.auth.admin.updateUserById(target.id, {
        ban_duration: 'none',
      })
      if (unbanError) console.error('unban on activation failed:', unbanError.message)
    }
  } catch (authError) {
    console.error('auth ban update failed:', authError)
  }

  const audited = await writeAudit({
    actor,
    action: 'account.status.change',
    entityId: target.id,
    before: { status: target.status },
    after: {
      status: parsed.data.status,
      reason: trimmedReason.length > 0 ? trimmedReason : null,
      target_email: target.email,
    },
  })

  revalidateAccount(target.id)
  return saved(audited)
}

export async function grantRole(
  userId: string,
  roleKey: string,
): Promise<AdminActionResult> {
  const parsed = roleSchema.safeParse({ userId, roleKey })
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? 'Check the request.')
  }
  if (!isRoleKey(parsed.data.roleKey)) return fail('Unknown role.')

  const role = parsed.data.roleKey
  const actorResult = await loadActor()
  if (!actorResult.ok) return fail(actorResult.message)
  const actor = actorResult.actor

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canGrant(actorShape(actor), targetShape(target), role)) {
    return fail('You cannot grant that role to this account.')
  }

  // Role grants are restricted to chair and super_admin; always enforce via RLS.
  const supabase = await createClient()

  const { data: existing, error: existingError } = await supabase
    .from('user_roles')
    .select('id, scope, expires_at')
    .eq('user_id', target.id)
    .eq('role_key', role)
    .order('granted_at', { ascending: false })

  if (existingError) return fail(databaseMessage(existingError))

  const rows = existing ?? []
  const live = rows.find((row) => isLive(row.expires_at))
  if (live) {
    return { ok: true, message: 'This account already holds that role.' }
  }

  const expired = rows.find((row) => isEmptyScope(row.scope))
  const grantedAt = new Date().toISOString()

  if (expired) {
    const { data: renewed, error } = await supabase
      .from('user_roles')
      .update({ granted_by: actor.id, granted_at: grantedAt, expires_at: null })
      .eq('id', expired.id)
      .select('id')

    if (error) {
      if (error.code === '23505') {
        return { ok: true, message: 'This account already holds that role.' }
      }
      return fail(databaseMessage(error))
    }
    if (!renewed || renewed.length === 0) {
      return fail('The role could not be granted. Check your permission.')
    }
  } else {
    const { data: inserted, error } = await supabase
      .from('user_roles')
      .insert({ user_id: target.id, role_key: role, granted_by: actor.id })
      .select('id')

    if (error) {
      if (error.code === '23505') {
        return { ok: true, message: 'This account already holds that role.' }
      }
      return fail(databaseMessage(error))
    }
    if (!inserted || inserted.length === 0) {
      return fail('The role could not be granted. Check your permission.')
    }
  }

  const audited = await writeAudit({
    actor,
    action: 'account.role.grant',
    entityId: target.id,
    before: { roles: sortedRoles(target.roles) },
    after: {
      roles: sortedRoles([...target.roles, role]),
      role_key: role,
      target_email: target.email,
    },
  })

  revalidateAccount(target.id)
  return saved(audited)
}

export async function revokeRole(
  userId: string,
  roleKey: string,
): Promise<AdminActionResult> {
  const parsed = roleSchema.safeParse({ userId, roleKey })
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? 'Check the request.')
  }
  if (!isRoleKey(parsed.data.roleKey)) return fail('Unknown role.')

  const role = parsed.data.roleKey
  const actorResult = await loadActor()
  if (!actorResult.ok) return fail(actorResult.message)
  const actor = actorResult.actor

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canRevoke(actorShape(actor), targetShape(target), role)) {
    return fail('You cannot revoke that role from this account.')
  }

  if (!target.roles.includes(role)) {
    return { ok: true, message: 'This account does not hold that role.' }
  }

  if (role === 'super_admin' && (await isLastActiveSuperAdmin(target))) {
    return fail('The last active super administrator cannot be demoted.')
  }

  // Role revokes are restricted to chair and super_admin; always enforce via RLS.
  // The console manages global grants only. A scoped grant of the same role
  // (e.g. a project-scoped `prof`) is a distinct row and must survive.
  const supabase = await createClient()

  const { data: grantRows, error: readError } = await supabase
    .from('user_roles')
    .select('id, scope, expires_at')
    .eq('user_id', target.id)
    .eq('role_key', role)

  if (readError) return fail(databaseMessage(readError))

  const rows = grantRows ?? []
  const globalRows = rows.filter((row) => isEmptyScope(row.scope))
  const scopedRemaining = rows.length - globalRows.length

  if (globalRows.length === 0) {
    return {
      ok: true,
      message: 'This role exists only as a scoped grant; the console left it in place.',
    }
  }

  const { data: deleted, error } = await supabase
    .from('user_roles')
    .delete()
    .in(
      'id',
      globalRows.map((row) => row.id),
    )
    .select('id')

  if (error) return fail(databaseMessage(error))
  if (!deleted || deleted.length === 0) {
    return fail('The role could not be revoked. Check your permission.')
  }

  const audited = await writeAudit({
    actor,
    action: 'account.role.revoke',
    entityId: target.id,
    before: { roles: sortedRoles(target.roles) },
    after: {
      roles: sortedRoles(target.roles.filter((held) => held !== role)),
      role_key: role,
      target_email: target.email,
      scoped_grants_left: scopedRemaining,
    },
  })

  revalidateAccount(target.id)

  if (scopedRemaining > 0) {
    const warning = audited ? null : adminCopy.actions.auditWarning
    return {
      ok: true,
      message: [
        warning,
        `${scopedRemaining} scoped grant${scopedRemaining === 1 ? '' : 's'} of this role were left in place.`,
      ]
        .filter(Boolean)
        .join(' '),
    }
  }

  return saved(audited)
}

export async function transferChair(
  newUserId: string,
  reason: string,
  orgId?: string,
): Promise<AdminActionResult> {
  const parsed = transferSchema.safeParse({ userId: newUserId, reason, orgId })
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? 'Check the request.')
  }

  const actorResult = await loadActor()
  if (!actorResult.ok) return fail(actorResult.message)
  const actor = actorResult.actor

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)

  // The chair seat belongs to one org. Default to the target's primary org,
  // then an org the actor can actually manage, then the target's first org, then
  // the actor's active org. An explicit org must belong to the target.
  const authority = orgAuthority(actor)
  const managedOrgs = new Set([
    ...(authority?.officeOrgIds ?? []),
    ...(authority?.chairOrgIds ?? []),
  ])
  const sharedManaged = target.orgIds?.find((org) => managedOrgs.has(org)) ?? null
  const resolvedOrg =
    parsed.data.orgId ??
    target.primaryOrgId ??
    sharedManaged ??
    target.orgIds?.[0] ??
    actor.orgId ??
    null

  if (parsed.data.orgId && target.orgIds && !target.orgIds.includes(parsed.data.orgId)) {
    return fail('That account is not a member of that organisation.')
  }

  // Check authority in the org being changed, not across the platform.
  const checkTarget = {
    ...targetShape(target),
    orgIds: resolvedOrg ? [resolvedOrg] : target.orgIds,
  }
  if (!canTransferChair(actorShape(actor), checkTarget)) {
    return fail('You cannot transfer the chair role to this account.')
  }

  const admin = createAdminClient()
  const previousHolders = new Set<string>()

  if (resolvedOrg) {
    const { data: seatRows } = await admin
      .from('org_role_seats')
      .select('holder_id, starts_on, ends_on')
      .eq('org_id', resolvedOrg)
      .eq('role_key', 'chair')

    const today = new Date().toISOString().slice(0, 10)
    for (const seat of seatRows ?? []) {
      if (!seat.holder_id) continue
      if (seat.starts_on > today) continue
      if (seat.ends_on !== null && seat.ends_on <= today) continue
      previousHolders.add(seat.holder_id)
    }
  } else {
    // No org context (pre-0045): fall back to the legacy global grant read.
    const { data: chairRows } = await admin
      .from('user_roles')
      .select('user_id, expires_at')
      .eq('role_key', 'chair')

    for (const row of chairRows ?? []) {
      if (isLive(row.expires_at)) previousHolders.add(row.user_id)
    }
  }

  const supabase = await createClient()
  const { error: rpcError } = await supabase.rpc('transfer_chair', {
    p_target: target.id,
    p_reason: parsed.data.reason,
    p_org: resolvedOrg,
  })

  if (rpcError) {
    return fail(rpcError.message || databaseMessage(rpcError))
  }

  // Seat authority is re-evaluated by RLS on every request, so the transfer
  // takes effect immediately without editing auth sessions. `admin.signOut`
  // requires a JWT, not a user id; calling it with an id was a silent no-op
  // (audit M1). Revalidate so the affected consoles re-read the seat.
  const affectedUsers = [...new Set([...previousHolders, target.id])]
  for (const uid of affectedUsers) {
    revalidateAccount(uid)
  }

  return { ok: true }
}
