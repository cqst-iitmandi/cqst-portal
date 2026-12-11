import 'server-only'

import { cache } from 'react'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { isPrivileged, isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import type { Json, ProfileStatus } from '@/types/database'

/**
 * The signed-in person, resolved once per request.
 *
 * `cache()` deduplicates the queries across the layout and the page that both
 * need them, so a route does not pay for the profile twice.
 */
export interface SessionUser {
  id: string
  email: string
  fullName: string
  status: ProfileStatus
  roles: RoleKey[]
  primaryRole: RoleKey
  roleLabel: string
  aal: 'aal1' | 'aal2' | null
  mfaEnrolled: boolean
  mfaRequired: boolean
  statusReason: string | null
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

function extractStatusReason(after: Json | null): string | null {
  if (after === null || typeof after !== 'object' || Array.isArray(after)) {
    return null
  }
  const reason = (after as Record<string, Json | undefined>).reason
  if (typeof reason !== 'string') return null
  const trimmed = reason.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const getSession = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) return null

  const [{ data: profile }, { data: roleRows }, aalResult, { data: mfaFlag }] =
    await Promise.all([
      supabase
        .from('profiles')
        .select('full_name, email, status')
        .eq('id', user.id)
        .maybeSingle(),
      supabase
        .from('user_roles')
        .select('role_key, expires_at')
        .eq('user_id', user.id),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => ({
        data: null,
        error: null,
      })),
      supabase
        .from('feature_flags')
        .select('enabled')
        .eq('key', 'policy.mfa_required')
        .maybeSingle(),
    ])

  let resolvedProfile = profile
  if (!resolvedProfile) {
    try {
      const admin = createAdminClient()
      const { data: adminProfile } = await admin
        .from('profiles')
        .select('full_name, email, status')
        .eq('id', user.id)
        .maybeSingle()
      resolvedProfile = adminProfile
    } catch {
      resolvedProfile = null
    }
  }

  if (!resolvedProfile) return null

  const roles: RoleKey[] = [
    ...new Set(
      (roleRows ?? [])
        .filter((row) => isLiveGrant(row.expires_at))
        .map((row) => row.role_key)
        .filter(isRoleKey),
    ),
  ].sort((a, b) => ROLES[b].rank - ROLES[a].rank)

  const primaryRole: RoleKey = roles[0] ?? 'phd'

  const aalData = aalResult.data
  const rawAal = aalData?.currentLevel
  const aal: 'aal1' | 'aal2' | null =
    rawAal === 'aal1' ? 'aal1' : rawAal === 'aal2' ? 'aal2' : null
  const mfaEnrolled = aalData?.nextLevel === 'aal2'
  const mfaFlagEnabled = mfaFlag ? Boolean(mfaFlag.enabled) : true
  const mfaRequired = (mfaFlagEnabled && isPrivileged(roles)) || mfaEnrolled

  let statusReason: string | null = null
  if (resolvedProfile.status === 'on_hold' || resolvedProfile.status === 'alumni') {
    try {
      const admin = createAdminClient()
      const { data: statusAudit } = await admin
        .from('audit_log')
        .select('after')
        .eq('action', 'account.status.change')
        .eq('entity_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      statusReason = extractStatusReason(statusAudit?.after ?? null)
    } catch {
      statusReason = null
    }
  }

  return {
    id: user.id,
    email: resolvedProfile.email,
    fullName: resolvedProfile.full_name,
    status: resolvedProfile.status,
    roles,
    primaryRole,
    roleLabel: roles.length > 0 ? ROLES[primaryRole].label : 'Awaiting role assignment',
    aal,
    mfaEnrolled,
    mfaRequired,
    statusReason,
  }
})
