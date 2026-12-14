import { hasAnyRole, type RoleList } from '@/lib/rbac'

/**
 * Platform console policy.
 *
 * Pure predicates and validators shared by the super-administrator console,
 * its server actions and the unit tests. No database, React or environment:
 * Postgres remains the authority and the actions still re-check the caller.
 */

/** The only role that may use the platform console. */
export const PLATFORM_ADMIN_ROLES = ['super_admin'] as const

export const PLATFORM_DENIAL =
  'Only the platform super administrator may use the platform console.'

/** AAL2 is required before a privileged action; mirrors `hasRequiredAal`. */
export const PLATFORM_AAL_DENIAL =
  'Complete two-factor authentication (AAL2) before changing platform settings.'

export function canManagePlatform(roles: RoleList): boolean {
  return hasAnyRole(roles, [...PLATFORM_ADMIN_ROLES])
}

/**
 * Feature flags the console may write.
 *
 * An allowlist, not a prefix rule: a new flag is enabled for the console only
 * when it is added here deliberately. The keys match the values seeded by
 * `seed.sql`, 0026, 0033 and 0051.
 */
export const PLATFORM_FLAG_KEYS = [
  'module.leave',
  'module.events',
  'module.announcements',
  'module.directory',
  'module.conferences',
  'module.projects',
  'module.digests',
  'module.email_inbound',
  'policy.mfa_required',
  'onboarding.enabled',
  'platform.maintenance',
] as const

export type PlatformFlagKey = (typeof PLATFORM_FLAG_KEYS)[number]

export function isPlatformFlagKey(value: string): value is PlatformFlagKey {
  return (PLATFORM_FLAG_KEYS as readonly string[]).includes(value)
}

// ── Organisation setup ──────────────────────────────────────────────────────

export const ORG_KINDS = ['school', 'centre', 'institute'] as const
export type OrgKindValue = (typeof ORG_KINDS)[number]

/** Mirrors the `org_units_code_shape` check in 0045. */
export const ORG_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/

export const ORG_NAME_MIN = 2
export const ORG_NAME_MAX = 160
export const ORG_LOGO_MAX = 400

export interface OrgSetupInput {
  code: string
  name: string
  kind: string
  parentId: string | null
  logoPath: string | null
  officeHolderId: string
  chairHolderId: string
}

export interface OrgSetupValue {
  code: string
  name: string
  kind: OrgKindValue
  parentId: string | null
  logoPath: string | null
  officeHolderId: string
  chairHolderId: string
}

export type OrgSetupValidation =
  | { ok: true; value: OrgSetupValue }
  | { ok: false; message: string }

export function isOrgKind(value: string): value is OrgKindValue {
  return (ORG_KINDS as readonly string[]).includes(value)
}

/**
 * Semantic validation for a one-time org setup. Field shapes are checked here
 * as well as in the action's Zod schema so the rule is testable without a
 * request and cannot drift from the console's copy.
 */
export function validateOrgSetup(input: OrgSetupInput): OrgSetupValidation {
  const code = input.code.trim()
  const name = input.name.trim()
  const logo = input.logoPath?.trim() ?? ''

  if (!ORG_CODE_PATTERN.test(code)) {
    return {
      ok: false,
      message:
        'Use 2–24 letters, digits, hyphens or underscores, starting with a letter or digit.',
    }
  }

  if (name.length < ORG_NAME_MIN || name.length > ORG_NAME_MAX) {
    return {
      ok: false,
      message: `The organisation name must be between ${ORG_NAME_MIN} and ${ORG_NAME_MAX} characters.`,
    }
  }

  if (!isOrgKind(input.kind)) {
    return { ok: false, message: 'Choose school, centre or institute.' }
  }

  if (input.parentId !== null && input.parentId.trim().length === 0) {
    return { ok: false, message: 'Choose a parent organisation or leave it blank.' }
  }

  if (logo.length > ORG_LOGO_MAX) {
    return { ok: false, message: 'That logo path is too long.' }
  }

  if (!input.officeHolderId || !input.chairHolderId) {
    return { ok: false, message: 'Choose both an office holder and a chair holder.' }
  }

  if (input.officeHolderId === input.chairHolderId) {
    return {
      ok: false,
      message: 'The office and chair seats must be held by different people.',
    }
  }

  return {
    ok: true,
    value: {
      code,
      name,
      kind: input.kind,
      parentId: input.parentId,
      logoPath: logo.length > 0 ? logo : null,
      officeHolderId: input.officeHolderId,
      chairHolderId: input.chairHolderId,
    },
  }
}

// ── Platform changelog ──────────────────────────────────────────────────────

/** The `announcements.kind` reserved for the platform console (0053). */
export const CHANGELOG_KIND = 'changelog' as const

export const CHANGELOG_TITLE_MAX = 160
export const CHANGELOG_BODY_MAX = 20_000
export const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/

/** The slug's stable prefix; the action appends a short random suffix. */
export function changelogSlugBase(version: string): string {
  const base = version
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')

  return `changelog-${base.length > 0 ? base : 'release'}`
}

/**
 * The stored Markdown starts with the release marker so the announcement
 * reader shows which version a note belongs to. The preview uses this exact
 * function, so what is previewed is what is published.
 */
export function changelogBody(version: string, body: string): string {
  return `**Version ${version.trim()}**\n\n${body.trim()}`
}

export function isValidPublishedAt(value: string | null | undefined): boolean {
  if (value === null || value === undefined || value.trim().length === 0) return true
  return Number.isFinite(Date.parse(value))
}
