import 'server-only'

import { cache } from 'react'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import {
  needsActiveStudentAssignment,
  resolveStudentAccess,
  type StudentAssignments,
} from '@/lib/access'
import { requiresMfa } from '@/lib/authority'
import { resolveDisplayName } from '@/lib/display-name'
import { getActiveOrg, listMyOrgs } from '@/lib/org'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { cacheKey, cachedJson } from '@/server/cache'
import { todayIST } from '@/server/services/leave-policy'
import type { Json, OrgMemberType, ProfileStatus } from '@/types/database'

/**
 * Office/chair authority for one org.
 *
 * Mirrors `app.has_org_role()`/`app.is_org_office()`/`app.is_org_chair()`: a live
 * seat wins; the legacy global `office`/`chair` role is honoured only while the
 * org has no live seat for that role. This is a UI hint — RLS is the authority.
 */
export interface OrgRoleFlags {
  office: boolean
  chair: boolean
}

export interface SessionOrg {
  id: string
  code: string
  name: string
  isPrimary: boolean
  memberType: OrgMemberType
  office: boolean
  chair: boolean
}

/**
 * The signed-in person, resolved once per request.
 *
 * `cache()` deduplicates the queries across the layout and the page that both
 * need them, so a route does not pay for the profile twice.
 */
export interface SessionUser {
  id: string
  email: string
  /** Legal full name; used on records and official documents. */
  fullName: string
  /** Name shown in chrome and the generic UI; office accounts use the full name. */
  displayName: string
  /** `profiles.avatar_path`; the layout turns it into a public URL. */
  avatarPath: string | null
  status: ProfileStatus
  roles: RoleKey[]
  primaryRole: RoleKey
  roleLabel: string
  aal: 'aal1' | 'aal2' | null
  mfaEnrolled: boolean
  mfaRequired: boolean
  statusReason: string | null
  /** Active org for the session; `null` for a platform super_admin. */
  orgId: string | null
  orgCode: string | null
  orgName: string | null
  /** `org_units.logo_path` for the active org, when one is stored. */
  orgLogoPath: string | null
  /** Every org the person actively belongs to. */
  orgs: SessionOrg[]
  /** Per-org office/chair flags, keyed by org code. */
  orgRoles: Record<string, OrgRoleFlags>
  /** Office/chair flags for the active org (false when there is none). */
  isOrgOffice: boolean
  isOrgChair: boolean
  /** Platform-global role, outside the org plane. */
  isSuperAdmin: boolean
  /**
   * Course-based student boundary (0049) and tenure boundary (0065). False for
   * a btech/msc/intern whose MTP or internship has ended or was cancelled, and
   * for a postdoc/project_staff whose recorded tenure_end is in the past unless
   * another live programme/staff role keeps it. Always true otherwise.
   * Mirrors `app.has_active_student_access()`; RLS stays the authority, this
   * only lets the shell and the guard explain the block.
   */
  hasActiveStudentAccess: boolean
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
  const today = new Date().toISOString().slice(0, 10)

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) return null

  const [
    { data: profile },
    { data: roleRows },
    { data: seatRows },
    aalResult,
    mfaEnabled,
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('full_name, display_name, email, avatar_path, status, tenure_end')
      .eq('id', user.id)
      .maybeSingle(),
    supabase.from('user_roles').select('role_key, expires_at').eq('user_id', user.id),
    // Live seats the caller may see: their own, plus every seat in an org they
    // belong to (the seat-wins bridge needs to know whether a seat exists).
    supabase
      .from('org_role_seats')
      .select('org_id, role_key, holder_id, starts_on, ends_on')
      .lte('starts_on', today)
      .or(`ends_on.is.null,ends_on.gt.${today}`),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => ({
      data: null,
      error: null,
    })),
    // A platform flag, not a person's row: share one cached value for 30 s
    // instead of reading it on every request of every session.
    cachedJson(cacheKey('feature-flag', 'policy.mfa_required'), 30, async () => {
      const { data } = await supabase
        .from('feature_flags')
        .select('enabled')
        .eq('key', 'policy.mfa_required')
        .maybeSingle()
      return data?.enabled ?? null
    }),
  ])

  let resolvedProfile = profile
  if (!resolvedProfile) {
    try {
      const admin = createAdminClient()
      const { data: adminProfile } = await admin
        .from('profiles')
        .select('full_name, display_name, email, avatar_path, status, tenure_end')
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
  const isSuperAdmin = roles.includes('super_admin')

  // Course-based student boundary. The two tables are read with the caller's
  // own client: the 0049 policies return the row only to the student, so an
  // empty result is the same answer as "no live assignment". No admin client is
  // needed and no row content leaves this function.
  let assignments: StudentAssignments = { mtp: [], internships: [] }
  if (needsActiveStudentAssignment(roles)) {
    const [{ data: mtpRows }, { data: internshipRows }] = await Promise.all([
      supabase
        .from('mtp_students')
        .select('status, starts_on, ends_on')
        .eq('student_id', user.id),
      supabase
        .from('internships')
        .select('status, starts_on, ends_on')
        .eq('person_id', user.id),
    ])

    assignments = {
      mtp: (mtpRows ?? []).map((row) => ({
        status: row.status,
        startsOn: row.starts_on,
        endsOn: row.ends_on,
      })),
      internships: (internshipRows ?? []).map((row) => ({
        status: row.status,
        startsOn: row.starts_on,
        endsOn: row.ends_on,
      })),
    }
  }

  const hasActiveStudentAccess = resolveStudentAccess(
    {
      roles,
      hasAnyGrant: (roleRows ?? []).length > 0,
      tenureEnd: resolvedProfile.tenure_end,
    },
    assignments,
    todayIST(),
  )

  // Org context. `getActiveOrg()` re-resolves the cookie against membership
  // rows, so the cookie never grants anything.
  const [orgs, activeOrg] = await Promise.all([listMyOrgs(), getActiveOrg()])

  const liveSeats = (seatRows ?? []).filter(
    (seat) => seat.starts_on <= today && (seat.ends_on === null || seat.ends_on > today),
  )

  const orgRoles: Record<string, OrgRoleFlags> = {}
  const sessionOrgs: SessionOrg[] = orgs.map((org) => {
    const seats = liveSeats.filter((seat) => seat.org_id === org.id)
    const holds = (role: 'office' | 'chair') =>
      seats.some((seat) => seat.role_key === role && seat.holder_id === user.id)
    const hasSeat = (role: 'office' | 'chair') =>
      seats.some((seat) => seat.role_key === role)

    // Transitional bridge (0045 §4, pinned by 0061 §3): the legacy global role
    // applies only while the org has no live seat for that role, and only in the
    // person's primary org. `app.is_org_office()`/`app.is_org_chair()` compare
    // against exactly this predicate, so the seat flags below are the same answer
    // Postgres gives for `org.isPrimary`.
    const legacyApplies = org.isPrimary

    const office =
      holds('office') || (legacyApplies && !hasSeat('office') && roles.includes('office'))
    const chair =
      holds('chair') || (legacyApplies && !hasSeat('chair') && roles.includes('chair'))

    orgRoles[org.code] = { office, chair }

    return {
      id: org.id,
      code: org.code,
      name: org.name,
      isPrimary: org.isPrimary,
      memberType: org.memberType,
      office,
      chair,
    }
  })

  const activeRoles = activeOrg ? orgRoles[activeOrg.code] : undefined

  const aalData = aalResult.data
  const rawAal = aalData?.currentLevel
  const aal: 'aal1' | 'aal2' | null =
    rawAal === 'aal1' ? 'aal1' : rawAal === 'aal2' ? 'aal2' : null
  const mfaEnrolled = aalData?.nextLevel === 'aal2'
  // Seat flags are part of the MFA rule (audit 01 H3): a live office/chair seat
  // carries operational authority in Postgres, so it must not be usable from a
  // password-only session just because the person's portal role is unprivileged.
  // Any org counts: the caller can switch the chrome to a seat-bearing org, and
  // the next request re-evaluates this.
  const mfaRequired = requiresMfa({
    roles,
    hasOrgSeat: sessionOrgs.some((org) => org.office || org.chair),
    mfaEnrolled,
    policyEnabled: mfaEnabled ?? true,
    disabled: process.env.MFA_DISABLED === 'true',
  })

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
    displayName: resolveDisplayName(
      resolvedProfile.full_name,
      resolvedProfile.display_name,
      { roles, isOffice: activeRoles?.office ?? false },
    ),
    avatarPath: resolvedProfile.avatar_path ?? null,
    status: resolvedProfile.status,
    roles,
    primaryRole,
    roleLabel: roles.length > 0 ? ROLES[primaryRole].label : 'Awaiting role assignment',
    aal,
    mfaEnrolled,
    mfaRequired,
    statusReason,
    orgId: activeOrg?.id ?? null,
    orgCode: activeOrg?.code ?? null,
    orgName: activeOrg?.name ?? null,
    orgLogoPath: activeOrg?.logoPath ?? null,
    orgs: sessionOrgs,
    orgRoles,
    isOrgOffice: activeRoles?.office ?? false,
    isOrgChair: activeRoles?.chair ?? false,
    isSuperAdmin,
    hasActiveStudentAccess,
  }
})
