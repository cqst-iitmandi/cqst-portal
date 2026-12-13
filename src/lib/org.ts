import 'server-only'

import { cache } from 'react'
import { cookies } from 'next/headers'

import { createClient } from '@/lib/supabase/server'
import {
  orgBranding,
  type OrgBranding,
  type BrandLogo,
} from '@/lib/branding'
import {
  ORG_CODE_PATTERN,
  ORG_COOKIE,
  pickActiveOrg,
} from '@/lib/org-context'
import type { OrgKind, OrgMemberType } from '@/types/database'

/**
 * Organisation context for the signed-in person.
 *
 * The active org is the org the person is **acting in**, and since 0061 it is a
 * request fact rather than a chrome preference: the cookie holds an org id, the
 * proxy re-validates that id against `org_memberships` and stamps `x-org-id` on
 * the request, and `app.active_org_id()` accepts the header only inside a live
 * active membership. `getActiveOrg()` resolves the same cookie against the same
 * membership rows, so the chrome, the write default and the RLS predicate agree.
 *
 * Nothing here grants access: the cookie is a choice, Postgres validates it and
 * falls back to the primary membership when it is missing or stale. A tampered
 * value can only ever name an org the person already belongs to.
 *
 * Only CQST is seeded today, so every helper below is deliberately a no-op for
 * a single-org member: `listMyOrgs()` returns one row and `getActiveOrg()`
 * always resolves to CQST.
 *
 * Reads use the request-scoped user client. No service-role read happens here.
 */

export { ORG_COOKIE }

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
 *   1. the `co_org` cookie's org id, but only when it names an org they are an
 *      active member of (Postgres validates the same id independently);
 *   2. their primary active membership;
 *   3. their first active membership (primary-first order from the query);
 *   4. CQST, when they have no membership rows at all.
 *
 * A cookie that names no membership — stale, hand-edited, or left over from the
 * pre-0061 code-valued format — is ignored, which is exactly where
 * `app.active_org_id()` falls back too.
 *
 * A platform `super_admin` with no membership stays org-less (`null`), matching
 * `app.active_org_id()`.
 */
export const getActiveOrg = cache(async (): Promise<OrgSummary | null> => {
  const orgs = await listMyOrgs()

  if (orgs.length > 0) {
    const cookieStore = await cookies()
    const requested = cookieStore.get(ORG_COOKIE)?.value ?? null
    return pickActiveOrg(orgs, requested)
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
 * re-resolved against the membership query rather than trusted from the form,
 * and the **id** is what is stored — the proxy and the browser client both
 * forward it as the `x-org-id` request header.
 *
 * The cookie is deliberately readable by scripts. It carries no secret (an org
 * id the person is a member of) and every consumer treats it as a hint: the
 * proxy re-validates it, and `app.active_org_id()` ignores an id the caller is
 * not a live member of.
 *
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
  cookieStore.set(ORG_COOKIE, match.id, {
    path: '/',
    httpOnly: false,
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
