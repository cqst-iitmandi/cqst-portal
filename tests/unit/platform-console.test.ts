import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  canManagePlatform,
  changelogBody,
  changelogSlugBase,
  CHANGELOG_KIND,
  isPlatformFlagKey,
  isValidPublishedAt,
  ORG_CODE_PATTERN,
  PLATFORM_DENIAL,
  PLATFORM_FLAG_KEYS,
  validateOrgSetup,
  VERSION_PATTERN,
} from '@/server/services/platform-policy'

/**
 * Platform console (0053): the pure rules, plus a guard on the migration text
 * so the "no account / no mailbox / CQST only" promises cannot be edited away
 * silently.
 */

const MIGRATION = new URL(
  '../../supabase/migrations/0053_platform_console.sql',
  import.meta.url,
)
const SEED = new URL('../../supabase/seed.sql', import.meta.url)
const MULTI_ORG = new URL(
  '../../supabase/migrations/0045_multi_org.sql',
  import.meta.url,
)

function read(url: URL): string {
  return readFileSync(url, 'utf8')
}

function count(haystack: string, pattern: RegExp): number {
  return (haystack.match(pattern) ?? []).length
}

const ORG_SETUP = {
  code: 'SPACE',
  name: 'Centre for Space Systems',
  kind: 'centre',
  parentId: null,
  logoPath: null,
  officeHolderId: '11111111-1111-4111-8111-111111111111',
  chairHolderId: '22222222-2222-4222-8222-222222222222',
}

describe('platform console access (0053)', () => {
  it('allows only the platform super administrator', () => {
    expect(canManagePlatform(['super_admin'])).toBe(true)
    expect(canManagePlatform(['super_admin', 'office'])).toBe(true)
    expect(canManagePlatform(['office'])).toBe(false)
    expect(canManagePlatform(['chair'])).toBe(false)
    expect(canManagePlatform(['prof'])).toBe(false)
    expect(canManagePlatform([])).toBe(false)
    expect(canManagePlatform(null)).toBe(false)
  })

  it('ignores unknown role keys', () => {
    expect(canManagePlatform(['not_a_role'])).toBe(false)
    expect(canManagePlatform(['not_a_role', 'super_admin'])).toBe(true)
  })

  it('names the platform administrator in the denial', () => {
    expect(PLATFORM_DENIAL).toMatch(/platform super administrator/i)
  })

  it('allows only seeded keys to be toggled', () => {
    for (const key of PLATFORM_FLAG_KEYS) {
      expect(isPlatformFlagKey(key)).toBe(true)
    }
    expect(isPlatformFlagKey('policy.can_delete_audit')).toBe(false)
    expect(isPlatformFlagKey('module.')).toBe(false)
    expect(isPlatformFlagKey('onboarding')).toBe(false)
  })
})

describe('org setup validation', () => {
  it('accepts a well-formed setup and trims the values', () => {
    const result = validateOrgSetup({
      ...ORG_SETUP,
      code: '  SPACE ',
      name: '  Centre for Space Systems  ',
      logoPath: '   ',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toEqual({
      ...ORG_SETUP,
      code: 'SPACE',
      name: 'Centre for Space Systems',
      logoPath: null,
    })
  })

  it('rejects a code that does not match the database shape', () => {
    for (const code of ['', 'A', '-SPACE', 'SP ACE', 'SPACE!', 'a'.repeat(25)]) {
      const result = validateOrgSetup({ ...ORG_SETUP, code })
      expect(result.ok, `code ${JSON.stringify(code)}`).toBe(false)
    }

    expect(ORG_CODE_PATTERN.test('CQST')).toBe(true)
    expect(ORG_CODE_PATTERN.test('school-2')).toBe(true)
  })

  it('rejects a name outside 2–160 characters', () => {
    expect(validateOrgSetup({ ...ORG_SETUP, name: '' }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, name: 'X' }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, name: 'X'.repeat(161) }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, name: 'X'.repeat(160) }).ok).toBe(true)
  })

  it('rejects an unknown kind, a blank parent and an over-long logo path', () => {
    expect(validateOrgSetup({ ...ORG_SETUP, kind: 'department' }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, parentId: '   ' }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, logoPath: 'x'.repeat(401) }).ok).toBe(false)
  })

  it('requires both holders and refuses the same person twice', () => {
    expect(validateOrgSetup({ ...ORG_SETUP, officeHolderId: '' }).ok).toBe(false)
    expect(validateOrgSetup({ ...ORG_SETUP, chairHolderId: '' }).ok).toBe(false)

    const same = validateOrgSetup({
      ...ORG_SETUP,
      chairHolderId: ORG_SETUP.officeHolderId,
    })
    expect(same.ok).toBe(false)
    if (!same.ok) expect(same.message).toMatch(/different people/i)
  })
})

describe('platform changelog', () => {
  it('uses the dedicated kind, not a user-selectable announcement kind', () => {
    expect(CHANGELOG_KIND).toBe('changelog')
  })

  it('builds a stable slug prefix without relying on the clock', () => {
    expect(changelogSlugBase('1.4.0')).toBe('changelog-1-4-0')
    expect(changelogSlugBase('2026-12')).toBe('changelog-2026-12')
    expect(changelogSlugBase('  ')).toBe('changelog-release')
  })

  it('prefixes the stored Markdown with the version', () => {
    expect(changelogBody('1.4.0', 'Search is faster.')).toBe(
      '**Version 1.4.0**\n\nSearch is faster.',
    )
  })

  it('validates the version shape and the optional publish time', () => {
    expect(VERSION_PATTERN.test('1.4.0')).toBe(true)
    expect(VERSION_PATTERN.test('2026-12')).toBe(true)
    expect(VERSION_PATTERN.test('v1.4.0-beta_1')).toBe(true)
    expect(VERSION_PATTERN.test('1.4 0')).toBe(false)
    expect(VERSION_PATTERN.test('1.4.0/beta')).toBe(false)
    expect(VERSION_PATTERN.test('1'.repeat(25))).toBe(false)

    expect(isValidPublishedAt(null)).toBe(true)
    expect(isValidPublishedAt('')).toBe(true)
    expect(isValidPublishedAt('2026-12-13T10:00:00Z')).toBe(true)
    expect(isValidPublishedAt('not-a-date')).toBe(false)
  })
})

describe('0053 migration promises', () => {
  const sql = read(MIGRATION)

  it('adds the setup bookkeeping columns', () => {
    expect(sql).toMatch(/add column if not exists setup_completed_at timestamptz/i)
    expect(sql).toMatch(
      /add column if not exists setup_by uuid references public\.profiles \(id\)/i,
    )
  })

  it('writes the audit row and refuses a second setup', () => {
    expect(sql).toMatch(/'org\.setup'/)
    expect(sql).toMatch(/setup_completed_at is not null/i)
    expect(sql).toMatch(/cannot be set up again/i)
  })

  it('inserts the org from parameters, never a seeded literal', () => {
    expect(sql).toMatch(
      /insert into public\.org_units \(code, name, kind, parent_id, logo_path\)\s*values \(v_code, v_name, p_kind, p_parent, v_logo\)/i,
    )
    // No org row with a hard-coded code is seeded by this migration.
    expect(sql).not.toMatch(/insert into public\.org_units[\s\S]{0,160}values\s*\(\s*'/i)
    expect(sql).not.toMatch(/'CQST'/)
  })

  it('never writes a mailbox column or creates an auth account', () => {
    expect(sql).not.toMatch(/office_email|chair_email/i)
    expect(sql).not.toMatch(/auth\.users|auth\.admin|encrypted_password/i)
    expect(sql).not.toMatch(/create user\b/i)
  })

  it('keeps setup_org callable only by a signed-in platform role', () => {
    expect(sql).toMatch(
      /revoke all on function public\.setup_org\([^)]*\)\s*from public, anon/i,
    )
    expect(sql).toMatch(
      /grant execute on function public\.setup_org\([^)]*\)\s*to authenticated, service_role/i,
    )
    expect(sql).toMatch(/if not app\.has_role\('super_admin'\)/i)
  })

  it('extends the announcement kinds without losing digest', () => {
    const constraint = sql.match(/check \(kind in \(([^)]*)\)\)/i)
    expect(constraint).not.toBeNull()
    const values = constraint?.[1] ?? ''
    expect(values).toContain("'changelog'")
    expect(values).toContain("'digest'")
    expect(values).toContain("'news'")
    expect(values).toContain("'notice'")
    expect(values).toContain("'urgent'")
  })

  it('adds super-admin-only changelog policies and no feature_flags change', () => {
    expect(sql).toMatch(/create policy announcements_changelog_insert/i)
    expect(sql).toMatch(/create policy announcements_changelog_update/i)
    expect(sql).toMatch(/create policy announcements_changelog_select/i)
    expect(sql).toMatch(/app\.has_role\('super_admin'\)\s*and kind = 'changelog'/i)
    // 0051 remains the only writer of feature_flags policy.
    expect(sql).not.toMatch(
      /alter table public\.feature_flags|insert into public\.feature_flags|policy feature_flags_/i,
    )
  })

  it('leaves CQST as the only seeded organisation on a fresh install', () => {
    const seed = read(SEED)
    const multiOrg = read(MULTI_ORG)

    expect(seed).not.toMatch(/insert into public\.org_units/i)
    // 0045 is the installer: exactly one org row, CQST.
    expect(count(multiOrg, /insert into public\.org_units\b/gi)).toBe(1)
    expect(multiOrg).toMatch(/'CQST'/)
  })
})
