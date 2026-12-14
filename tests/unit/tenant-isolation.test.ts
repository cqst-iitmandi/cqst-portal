import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Tenant isolation (0081).
 *
 * The deep audit left two leaks in the org plane:
 *
 *  1. `prof_groups` had no `org_id` and `prof_groups_read` was `using (true)`, so
 *     any org's member could read CQST's research groups (and discover the tasks,
 *     chat channels and calendar targets that point at them).
 *  2. `org_units_select` exposed every active org - including the nullable
 *     `office_email` / `chair_email` mailboxes - to every signed-in member.
 *
 * This suite pins the migration contract and the call sites that have to agree
 * with it. It is database-free; `tests/rls/tenant-isolation.mjs` is the live
 * allow/deny gate and its fixture proves the same rules against Postgres.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const migration = repoFile('supabase/migrations/0081_tenant_isolation.sql')
const groupsActions = repoFile('src/server/actions/groups.ts')
const onboardingAdmin = repoFile('src/server/actions/onboarding-admin.ts')
const calendarQuery = repoFile('src/server/queries/calendar.ts')
const studentAccess = repoFile('src/server/queries/student-access.ts')
const academicCalendar = repoFile('src/server/actions/academic-calendar.ts')
const orgLib = repoFile('src/lib/org.ts')
const groupsPage = repoFile('src/app/(app)/admin/groups/page.tsx')
const groupDetailPage = repoFile('src/app/(app)/admin/groups/[id]/page.tsx')
const databaseTypes = repoFile('src/types/database.ts')

/** Collapse whitespace so a regex does not depend on SQL formatting. */
function flat(text: string): string {
  return text.replace(/\s+/g, ' ')
}

describe('0081 - research groups enter the org plane', () => {
  it('adds org_id with a default, FK, index, backfill and the update guard', () => {
    const sql = flat(migration)
    expect(sql).toMatch(
      /alter table public\.prof_groups add column if not exists org_id uuid/i,
    )
    expect(sql).toMatch(
      /alter column org_id set default coalesce\(app\.active_org_id\(\), app\.default_org_id\(\)\)/i,
    )
    expect(sql).toMatch(/prof_groups_org_id_fkey/i)
    expect(sql).toMatch(/prof_groups_org_id_idx/i)
    expect(sql).toMatch(
      /update public\.prof_groups set org_id = v_org where org_id is null/i,
    )
    expect(sql).toMatch(
      /alter table public\.prof_groups alter column org_id set not null/i,
    )
    expect(sql).toMatch(
      /create trigger prof_groups_org_guard before update on public\.prof_groups for each row execute function app\.guard_org_id\(\)/i,
    )
  })

  it('replaces the using(true) read with an org-scoped select', () => {
    const sql = flat(migration)
    expect(sql).toMatch(/drop policy if exists prof_groups_read on public\.prof_groups/i)
    expect(sql).toMatch(
      /create policy prof_groups_read on public\.prof_groups for select to authenticated using \( app\.has_role\('super_admin'\) or \(org_id is not null and app\.is_org_member\(org_id\)\) \)/i,
    )
    // The leaked predicate must not survive as a policy definition.
    expect(sql).not.toMatch(/create policy prof_groups_read[^;]*using \( true \)/i)
    expect(sql).not.toMatch(/create policy prof_groups[^;]*using \( true \)/i)
  })

  it('adds a restrictive boundary and keeps the advisor/office/chair write rules', () => {
    const sql = flat(migration)
    expect(sql).toMatch(
      /create policy prof_groups_org_scope on public\.prof_groups as restrictive for all to authenticated/i,
    )
    expect(sql).toMatch(/org_id is not null and app\.is_org_member\(org_id\)/i)
    expect(sql).toMatch(/app\.is_member\(\) and org_id = app\.active_org_id\(\)/i)
    expect(sql).toMatch(/advisor_id = auth\.uid\(\)/i)
    expect(sql).toMatch(/app\.is_org_office\(org_id\)/i)
    expect(sql).toMatch(/app\.is_org_chair\(org_id\)/i)
    // A foreign org's professor is not pulled into the caller's org.
    expect(sql).toMatch(/app\.user_org_id\(advisor_id\) = org_id/i)
  })

  it('rebuilds the group name key per org (a second org may reuse a name)', () => {
    const sql = flat(migration)
    expect(sql).toMatch(/drop constraint if exists prof_groups_name_key/i)
    expect(sql).toMatch(
      /create unique index if not exists prof_groups_org_name_idx on public\.prof_groups \(org_id, name\)/i,
    )
  })
})

describe('0081 - org directory', () => {
  it('restricts org_units_select to the caller memberships or a super_admin', () => {
    const sql = flat(migration)
    expect(sql).toMatch(/drop policy if exists org_units_select on public\.org_units/i)
    expect(sql).toMatch(
      /create policy org_units_select on public\.org_units for select to authenticated using \( app\.can_access_portal\(\) and \( app\.has_role\('super_admin'\) or app\.is_org_member\(id\) \) \)/i,
    )
    expect(sql).not.toMatch(
      /active or app\.has_role\('super_admin'\) or app\.is_org_office\(id\)/i,
    )
  })

  it('adds a narrow definer view with no mailbox column', () => {
    const body = migration.match(
      /create or replace view public\.org_units_public[\s\S]*?;/i,
    )?.[0]
    expect(body, 'org_units_public view missing').toBeTruthy()
    const sql = flat(body ?? '')
    expect(sql).toMatch(/with \(security_invoker = false\)/i)
    expect(sql).toMatch(/o\.id, o\.code, o\.name, o\.kind, o\.logo_path/i)
    expect(sql).not.toMatch(/office_email/i)
    expect(sql).not.toMatch(/chair_email/i)
    expect(flat(migration)).toMatch(
      /grant select on public\.org_units_public to authenticated, service_role/i,
    )
    expect(migration).toMatch(/revoke all on public\.org_units_public from public, anon/i)
  })

  it('documents that setup_org copies no tenant data', () => {
    expect(flat(migration)).toMatch(/setup_org\(\)[\s\S]*copies no CQST/i)
  })
})

describe('call sites pin the org', () => {
  it('writes an explicit org_id on every service-role group insert', () => {
    expect(groupsActions).toMatch(/org_id: targetOrgId/)
    expect(groupsActions).toMatch(
      /advisor_id: advisor\.id, \.\.\.\(orgId \? \{ org_id: orgId \} : \{\}\)/,
    )
    expect(onboardingAdmin).toMatch(
      /advisor_id: userId,[\s\S]*?\.\.\.\(orgId \? \{ org_id: orgId \} : \{\}\)/,
    )
  })

  it('refuses to move a scholar into a group in another org', () => {
    expect(groupsActions).toMatch(/async function belongsToOrg\(/)
    expect(groupsActions).toMatch(
      /if \(!\(await belongsToOrg\(studentId, group\.org_id\)\)\) return \{ ok: false \}/,
    )
    expect(groupsActions).toMatch(
      /if \(!\(await belongsToOrg\(parsed\.data\.studentId, group\.org_id\)\)\)/,
    )
  })

  it('pins the group register and detail to the active org', () => {
    expect(groupsPage).toMatch(
      /session\.orgId \? groupQuery\.eq\('org_id', session\.orgId\) : groupQuery/,
    )
    expect(groupDetailPage).toMatch(/groupQuery\.eq\('org_id', session\.orgId\)/)
  })

  it('scopes the cached service-role group reference to the org', () => {
    expect(calendarQuery).toMatch(
      /admin\.from\('prof_groups'\)\.select\('id, name'\)\.eq\('org_id', orgId\)/,
    )
  })

  it('never notifies another org from an academic-calendar group target', () => {
    expect(academicCalendar).toMatch(/groupQuery\.eq\('org_id', orgId\)/)
    expect(academicCalendar).toMatch(/if \(!group\) return \[\]/)
    expect(academicCalendar).toMatch(
      /academicCalendarRecipients\(\s*parsed\.data\.targetGroupId \?\? null,\s*validRoles,\s*session\.orgId,/,
    )
  })

  it('resolves a cross-org display name through the public view', () => {
    expect(studentAccess).toMatch(/\.from\('org_units_public'\)/)
  })

  it('keeps the org switcher on the caller memberships, not the whole table', () => {
    const listMyOrgs = orgLib.match(/export const listMyOrgs = cache[\s\S]*?\n\}\)/)?.[0]
    expect(listMyOrgs, 'listMyOrgs missing').toBeTruthy()
    expect(listMyOrgs).toMatch(/\.from\('org_memberships'\)/)
    expect(listMyOrgs).toMatch(/\.from\('org_units'\)[\s\S]*?\.in\('id', orgIds\)/)
  })

  it('types the group org and the narrow view', () => {
    expect(databaseTypes).toMatch(/export type ProfGroupRow = \{[\s\S]*?org_id: string/)
    expect(databaseTypes).toMatch(
      /export type OrgUnitPublicRow = \{[\s\S]*?logo_path: string \| null/,
    )
    expect(databaseTypes).toMatch(/org_units_public: \{\s*Row: OrgUnitPublicRow/)
  })
})
