import 'server-only'

import { cache } from 'react'
import { cookies } from 'next/headers'

import { createClient } from '@/lib/supabase/server'
import {
  orgBranding,
  type OrgBranding,
  type BrandLogo,
} from '@/lib/branding'
import type { OrgKind, OrgMemberType } from '@/types/database'

/**
 * Organisation context for the signed-in person.
 *
 * The active org is a **UI/session** concept only: it picks which name and mark
 * the chrome prints and which org a person is looking at. Postgres remains the
 * authority — every read and write is scoped by RLS through
 * `app.is_org_member()`, `app.active_org_id()` and the org predicates added in
 * `supabase/migrations/0045_multi_org.sql`. Nothing here grants access.
 *
 * Only CQST is seeded today, so every helper below is deliberately a no-op for
 * a single-org member: `listMyOrgs()` returns one row and `getActiveOrg()`
 * always resolves to CQST.
 *
 * Reads use the request-scoped user client. No service-role read happens here.
 */

/** Cookie carrying the chosen org *code*. Never an id, never a grant. */
export const ORG_COOKIE = 'co_org'

/** Mirrors `org_units_code_shape`. */
const ORG_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/

/** Cookie lifetime: six months, a preference rather than a session fact. */
const ORG_COOKIE_MAX_AGE = 60 * 60 * 24 * 180

export interface OrgSummary {
  id: string
  code: string
  name: string
  kind: OrgKind
  logoPath: string | null
  timezone: string
  /** The member's primary org (at most one live primary per person). */
  isPrimary: boolean
  memberType: OrgMemberType
}

interface MembershipPick {
  org_id: string
  member_type: OrgMemberType
  is_primary: boolean
  effective_from: string
  effective_to: string | null
}

interface OrgUnitPick {
  id: string
  code: string
  name: string
  kind: OrgKind
  logo_path: string | null
  timezone: string
}

/** Today in the same plain `YYYY-MM-DD` form the database uses for `date`. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function isCoveringToday(row: MembershipPick, today: string): boolean {
  return row.effective_from <= today && (row.effective_to === null || row.effective_to >= today)
}

async function signedInUserId(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user?.id ?? null
}

/**
 * Every org the signed-in person actively belongs to, with the org fields the
 * chrome and letterheads print.
 *
 * The query is the membership table, not the cookie: a tampered cookie can only
 * ever match one of these rows. `effective_from`/`effective_to` are checked here
 * because the unique "one active membership" index is status-based, not
 * date-based (see `docs/MULTI_ORG_SCHEMA.md` §2.2).
 */
export const listMyOrgs = cache(async (): Promise<OrgSummary[]> => {
  const supabase = await createClient()
  const userId = await signedInUserId(supabase)
  if (!userId) return []

  const { data: memberships, error } = await supabase
    .from('org_memberships')
    .select('org_id, member_type, is_primary, effective_from, effective_to')
    .eq('user_id', userId)
    .eq('status', 'active')

  if (error || !memberships || memberships.length === 0) return []

  const today = todayIso()
  const live = (memberships as MembershipPick[]).filter((row) =>
    isCoveringToday(row, today),
  )
  if (live.length === 0) return []

  const orgIds = [...new Set(live.map((row) => row.org_id))]

  const { data: units, error: unitError } = await supabase
    .from('org_units')
    .select('id, code, name, kind, logo_path, timezone')
    .in('id', orgIds)
    .eq('active', true)

  if (unitError || !units) return []

  const byId = new Map((units as OrgUnitPick[]).map((unit) => [unit.id, unit]))
  const orgs: OrgSummary[] = []

  for (const membership of live) {
    const unit = byId.get(membership.org_id)
    // RLS may hide a unit the person has a membership row for; skip rather than
    // fabricate a name.
    if (!unit) continue
    orgs.push({
      id: unit.id,
      code: unit.code,
      name: unit.name,
      kind: unit.kind,
      logoPath: unit.logo_path,
      timezone: unit.timezone,
      isPrimary: membership.is_primary,
      memberType: membership.member_type,
    })
  }

  return orgs.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1
    return a.name.localeCompare(b.name)
  })
})

async function isLiveSuperAdmin(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<boolean> {
  const { data: grants } = await supabase
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)
    .eq('role_key', 'super_admin')

  const now = Date.now()
  return (grants ?? []).some(
    (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
  )
}

/**
 * CQST, for a signed-in person with no membership rows at all.
 *
 * This mirrors `app.active_org_id()` and `app.is_org_member()`'s legacy branch:
 * only a person with no membership rows falls back, and never a platform
 * `super_admin`.
 */
async function fallbackOrg(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<OrgSummary | null> {
  const { data: unit } = await supabase
    .from('org_units')
    .select('id, code, name, kind, logo_path, timezone')
    .eq('code', 'CQST')
    .eq('active', true)
    .maybeSingle()

  if (!unit) return null

  return {
    id: unit.id,
    code: unit.code,
    name: unit.name,
    kind: unit.kind,
    logoPath: unit.logo_path,
    timezone: unit.timezone,
    isPrimary: true,
    memberType: 'staff',
  }
}

/**
 * The org the person is looking at.
 *
 * Resolution order:
 *   1. the `co_org` cookie, but only when it names an org they are an active
 *      member of (postgres validates membership, the cookie never does);
 *   2. their primary active membership;
 *   3. their first active membership (oldest/locale order from the query);
 *   4. CQST, when they have no membership rows at all.
 *
 * A platform `super_admin` with no membership stays org-less (`null`), matching
 * `app.active_org_id()`.
 */
export const getActiveOrg = cache(async (): Promise<OrgSummary | null> => {
  const orgs = await listMyOrgs()

  if (orgs.length > 0) {
    const cookieStore = await cookies()
    const requested = cookieStore.get(ORG_COOKIE)?.value.trim().toUpperCase()

    if (requested) {
      const match = orgs.find((org) => org.code.trim().toUpperCase() === requested)
      if (match) return match
    }

    return orgs.find((org) => org.isPrimary) ?? orgs[0] ?? null
  }

  const supabase = await createClient()
  const userId = await signedInUserId(supabase)
  if (!userId) return null
  if (await isLiveSuperAdmin(supabase, userId)) return null

  return fallbackOrg(supabase)
})

/**
 * Persist the active org for this browser.
 *
 * Only an org the person actively belongs to is accepted; the code is
 * re-resolved against the membership query rather than trusted from the form.
 * Returns a result instead of throwing so the action can report a friendly
 * error without leaking whether an org exists.
 */
export async function setActiveOrg(
  code: string,
): Promise<{ ok: true; code: string } | { ok: false; message: string }> {
  const requested = code.trim()

  if (!ORG_CODE_PATTERN.test(requested)) {
    return { ok: false, message: 'Choose a valid organisation.' }
  }

  const orgs = await listMyOrgs()
  const match = orgs.find(
    (org) => org.code.trim().toUpperCase() === requested.toUpperCase(),
  )

  if (!match) {
    return { ok: false, message: 'You are not an active member of that organisation.' }
  }

  const cookieStore = await cookies()
  cookieStore.set(ORG_COOKIE, match.code, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: ORG_COOKIE_MAX_AGE,
  })

  return { ok: true, code: match.code }
}

/**
 * Public path of an org's operational mark.
 *
 * `org_units.logo_path` wins when set; otherwise the registry in
 * `src/lib/branding.ts` is used. A stored path may be absolute (`/brand/...`) or
 * a bare asset name, which is resolved under `/brand/orgs/`.
 */
export function orgLogoPath(
  logoPath: string | null | undefined,
  fallback: BrandLogo = orgBranding().logo,
): string {
  const raw = logoPath?.trim()
  if (!raw) return fallback.src
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/')) return raw
  return `/brand/orgs/${raw.replace(/^\/+/, '')}`
}

/**
 * Branding for an org row: registry name/short name, with the wordmark replaced
 * by `org_units.logo_path` when the unit carries one.
 *
 * The registry's intrinsic dimensions are kept for layout; the mark is always
 * rendered `object-contain` at a fixed height, so a different aspect ratio is
 * never stretched.
 */
export function orgBrandingFor(org: OrgSummary | null | undefined): OrgBranding {
  const base = orgBranding(org?.code)
  const src = orgLogoPath(org?.logoPath, base.logo)
  if (src === base.logo.src) return base
  return { ...base, logo: { ...base.logo, src } }
}

/** Branding when only a code is known (no `logo_path` row at hand). */
export function orgBrandingByCode(code?: string | null): OrgBranding {
  return orgBranding(code)
}
