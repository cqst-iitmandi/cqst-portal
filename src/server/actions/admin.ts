'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { adminCopy } from '@/components/admin/copy'
import {
  canGrant,
  canRevoke,
  canSetStatus,
  canTransferChair,
} from '@/components/admin/permissions'
import type { AccountStatus, AdminActionResult } from '@/components/admin/types'
import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import type { Json, ProfileStatus } from '@/types/database'

/**
 * Administration console mutations.
 *
 * Business rules are enforced here, not only in the UI. The database is still
 * the authority: the hash-chained audit trigger, the last-super-admin guard and
 * the profile column guard all run regardless of the client used.
 *
 * The office is special. `profiles_update_admin` and `app.can_grant_role()`
 * intentionally exclude it, but PLAN §3.2 gives it account management below the
 * super administrator. Those writes therefore use the service-role client after
 * the explicit checks below. Chair and super-admin writes go through RLS.
 */

const ADMIN_ROLES = ['super_admin', 'chair', 'office'] as const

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
})

interface TargetAccount {
  id: string
  email: string
  fullName: string
  status: ProfileStatus
  roles: RoleKey[]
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
  if (scope === null || typeof scope !== 'object' || Array.isArray(scope)) return false
  return Object.keys(scope).length === 0
}

function databaseMessage(error: { message: string }): string {
  if (error.message.includes('last active super_admin')) {
    return 'The last active super administrator cannot be demoted, held or blocked.'
  }
  return adminCopy.common.actionFailed
}

async function loadActor(): Promise<SessionUser | null> {
  const session = await getSession()
  if (!session || session.status !== 'active') return null
  if (!hasAnyRole(session.roles, ADMIN_ROLES)) return null
  return session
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

  return {
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    status: profile.status,
    roles,
  }
}

async function writableClient(actor: SessionUser) {
  if (actor.roles.includes('super_admin') || actor.roles.includes('chair')) {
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

  const actor = await loadActor()
  if (!actor) return fail('Your session is not allowed to change accounts.')

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canSetStatus(actor, target, parsed.data.status)) {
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

  const { data: updated, error } = await supabase
    .from('profiles')
    .update({ status: parsed.data.status })
    .eq('id', target.id)
    .select('id')

  if (error) return fail(databaseMessage(error))
  if (!updated || updated.length === 0) {
    return fail('The account could not be updated. Check your permission.')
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
  const actor = await loadActor()
  if (!actor) return fail('Your session is not allowed to change roles.')

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canGrant(actor, target, role)) {
    return fail('You cannot grant that role to this account.')
  }

  const supabase = await writableClient(actor)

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
  const actor = await loadActor()
  if (!actor) return fail('Your session is not allowed to change roles.')

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canRevoke(actor, target, role)) {
    return fail('You cannot revoke that role from this account.')
  }

  if (!target.roles.includes(role)) {
    return { ok: true, message: 'This account does not hold that role.' }
  }

  if (role === 'super_admin' && (await isLastActiveSuperAdmin(target))) {
    return fail('The last active super administrator cannot be demoted.')
  }

  const supabase = await writableClient(actor)

  const { data: deleted, error } = await supabase
    .from('user_roles')
    .delete()
    .eq('user_id', target.id)
    .eq('role_key', role)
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
    },
  })

  revalidateAccount(target.id)
  return saved(audited)
}

export async function transferChair(
  newUserId: string,
  reason: string,
): Promise<AdminActionResult> {
  const parsed = transferSchema.safeParse({ userId: newUserId, reason })
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? 'Check the request.')
  }

  const actor = await loadActor()
  if (!actor) return fail('Your session is not allowed to transfer the chair role.')

  const target = await loadTarget(parsed.data.userId, actor)
  if (!target) return fail('That account no longer exists.')

  if (target.id === actor.id) return fail(adminCopy.actions.selfProtected)
  if (!canTransferChair(actor, target)) {
    return fail('You cannot transfer the chair role to this account.')
  }

  const supabase = await writableClient(actor)

  const { data: chairRows, error: readError } = await supabase
    .from('user_roles')
    .select('id, user_id, scope, granted_at, expires_at')
    .eq('role_key', 'chair')
    .order('granted_at', { ascending: true })

  if (readError) return fail(databaseMessage(readError))

  const previousHolders = [
    ...new Set(
      (chairRows ?? []).filter((row) => isLive(row.expires_at)).map((row) => row.user_id),
    ),
  ]

  const targetRows = (chairRows ?? []).filter((row) => row.user_id === target.id)
  const grantedAt = new Date().toISOString()
  let keepId: string

  const existing = targetRows.find((row) => isEmptyScope(row.scope))
  if (existing) {
    const { error } = await supabase
      .from('user_roles')
      .update({ granted_by: actor.id, granted_at: grantedAt, expires_at: null })
      .eq('id', existing.id)

    if (error) return fail(databaseMessage(error))
    keepId = existing.id
  } else {
    const { data: inserted, error } = await supabase
      .from('user_roles')
      .insert({
        user_id: target.id,
        role_key: 'chair',
        scope: {},
        granted_by: actor.id,
      })
      .select('id')
      .single()

    if (error || !inserted) {
      if (error?.code === '23505') {
        return fail(
          'The chair role changed while this was being saved. Reload and try again.',
        )
      }
      return fail(databaseMessage(error ?? { message: 'insert failed' }))
    }
    keepId = inserted.id
  }

  // Insert-then-delete: at least one chair grant exists throughout, so a
  // failure can never leave the centre without a chair.
  const { error: deleteError } = await supabase
    .from('user_roles')
    .delete()
    .eq('role_key', 'chair')
    .neq('id', keepId)

  if (deleteError) return fail(databaseMessage(deleteError))

  const { data: remaining, error: verifyError } = await supabase
    .from('user_roles')
    .select('id, user_id, expires_at')
    .eq('role_key', 'chair')

  const liveChairs = (remaining ?? []).filter((row) => isLive(row.expires_at))

  if (verifyError || liveChairs.length !== 1 || liveChairs[0]?.user_id !== target.id) {
    return fail(
      'The transfer could not be verified. Exactly one chair must remain; reload and check the account.',
    )
  }

  const audited = await writeAudit({
    actor,
    action: 'account.chair.transfer',
    entityId: target.id,
    before: { chair_holders: previousHolders },
    after: {
      chair_holders: [target.id],
      chair_user_id: target.id,
      chair_user_name: target.fullName,
      reason: parsed.data.reason,
      target_email: target.email,
    },
  })

  revalidateAccount(target.id)
  return saved(audited)
}
