import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Seat-authority inventory contract (0070 + 0075).
 *
 * The problem these pin: after 0054, 0060 and 0068 a live office/chair **seat**
 * is the authority in Postgres, but a tail of permissive policies and the
 * SECURITY DEFINER RPCs the UI calls still asked the legacy global
 * `office`/`chair` role with no reference to the row. A transferred-out holder
 * kept the power (the role survives for the audit trail) and the seat-only
 * successor was denied.
 *
 * The live probes (two orgs, seat-only actor, stale role, other-org member) are
 * the real proof that Postgres agrees; these pin the source so a later migration
 * cannot silently reintroduce the global role on an org-scoped table or RPC.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const migrationPath = '../../supabase/migrations/0070_seat_authority_remaining.sql'
const migration = read(migrationPath)

/** Every table the 0070 inventory claims, and how the row's org is found. */
const INVENTORY_TABLES: ReadonlyArray<readonly [table: string, orgSource: string]> = [
  // Tables that carry org_id themselves.
  ['academic_calendar_items', 'org_id'],
  ['announcements', 'org_id'],
  ['booking_invites', 'org_id'],
  ['claims', 'org_id'],
  ['conference_budget_lines', 'org_id'],
  ['conference_requests', 'org_id'],
  ['digests', 'org_id'],
  ['email_action_tokens', 'org_id'],
  ['email_suppressions', 'org_id'],
  ['events', 'org_id'],
  ['hall_bookings', 'org_id'],
  ['invitations', 'org_id'],
  ['leave_balances', 'org_id'],
  ['leave_comments', 'org_id'],
  ['leave_delegations', 'org_id'],
  ['leave_requests', 'org_id'],
  ['meeting_minutes', 'org_id'],
  ['meetings', 'org_id'],
  ['office_requests', 'org_id'],
  ['project_members', 'org_id'],
  ['projects', 'org_id'],
  ['reimbursements', 'org_id'],
  ['resources', 'org_id'],
  ['scholar_committee_members', 'org_id'],
  ['scholar_committees', 'org_id'],
  ['ta_guide_history', 'org_id'],
  ['tickets', 'org_id'],
  ['travel_itineraries', 'org_id'],
  ['workspace_tasks', 'org_id'],
  // Tables without org_id: the row's org is resolved through a parent row.
  ['advisor_assignments', 'user_org_id'],
  ['auth_events', 'user_org_id'],
  ['compute_jobs', 'user_org_id'],
  ['consent_records', 'user_org_id'],
  ['prof_groups', 'user_org_id'],
  ['user_roles', 'user_org_id'],
  ['leave_approvals', 'leave_requests'],
  ['resource_requests', 'resources'],
]

/** Policies that authorise an office/chair action and must now follow the seat. */
const INVENTORY_POLICIES: readonly string[] = [
  'academic_calendar_items.academic_calendar_write',
  'advisor_assignments.advisor_assignments_select',
  'advisor_assignments.advisor_assignments_write',
  'announcements.announcements_insert',
  'announcements.announcements_update',
  'auth_events.auth_events_select',
  'booking_invites.booking_invites_insert',
  'booking_invites.booking_invites_select',
  'booking_invites.booking_invites_update',
  'claims.claims_insert',
  'compute_jobs.compute_jobs_select',
  'conference_budget_lines.conference_budget_lines_write',
  'conference_requests.conference_requests_update_decision',
  'consent_records.consent_records_select',
  'digests.digests_select',
  'email_action_tokens.email_action_tokens_select',
  'email_suppressions.email_suppressions_select',
  'events.events_insert',
  'events.events_update',
  'hall_bookings.hall_bookings_insert',
  'invitations.invitations_select',
  'invitations.invitations_update',
  'leave_approvals.leave_approvals_insert',
  'leave_approvals.leave_approvals_select',
  'leave_balances.leave_balances_select',
  'leave_comments.leave_comments_insert',
  'leave_comments.leave_comments_select',
  'leave_delegations.leave_delegations_select',
  'leave_delegations.leave_delegations_write',
  'leave_requests.leave_requests_insert',
  'meeting_minutes.meeting_minutes_insert',
  'meeting_minutes.meeting_minutes_select',
  'meeting_minutes.meeting_minutes_update',
  'meetings.meetings_insert',
  'meetings.meetings_update',
  'office_requests.office_requests_update',
  'prof_groups.prof_groups_write',
  'project_members.project_members_delete',
  'project_members.project_members_insert',
  'project_members.project_members_update',
  'projects.projects_insert',
  'projects.projects_update',
  'reimbursements.reimbursements_select',
  'reimbursements.reimbursements_update',
  'resource_requests.resource_requests_update',
  'resources.resources_select',
  'resources.resources_write',
  'scholar_committee_members.committee_members_write',
  'scholar_committees.committees_write',
  'ta_guide_history.ta_guide_read',
  'ta_guide_history.ta_guide_write',
  'tickets.tickets_select',
  'tickets.tickets_update',
  'travel_itineraries.travel_itineraries_write',
  'user_roles.user_roles_select',
  'workspace_tasks.workspace_tasks_insert',
  'workspace_tasks.workspace_tasks_select',
  'workspace_tasks.workspace_tasks_update',
]

/** Helpers these policies call; a policy is not seat-first while its helper is not. */
const SEAT_HELPERS: readonly string[] = [
  'can_view_event',
  'can_manage_event',
  'can_view_meeting',
  'can_manage_meeting',
  'can_view_project',
  'can_view_committee',
  'can_view_chat_channel',
  'can_manage_chat_channel',
  'can_view_conference',
  'can_approve_conference',
  'guard_announcement_fields',
  'guard_workspace_task_columns',
  'guard_leave_request_insert',
  'guard_profile_columns',
]

/**
 * The app-layer entry points 0075 rewrites. Each entry is the qualified name as
 * it appears in the migration plus a token that proves where the row's org comes
 * from.
 */
const APP_LAYER_FUNCTIONS: ReadonlyArray<readonly [qualified: string, orgToken: string]> = [
  ['public.assign_ta_guide', 'p.id = p_scholar'],
  ['public.leave_balance_for', 'app.user_org_id(v_user)'],
  ['public.leave_applicant_is_faculty', 'app.user_org_id(p_user)'],
  ['public.leave_faculty_ids', 'app.user_org_id(ur.user_id)'],
  ['public.dashboard_summary', 'app.user_org_id(v_user)'],
  ['app.create_meeting', 'app.is_org_office(v_org)'],
  ['app.update_meeting', 'coalesce(v_meeting.org_id, app.active_org_id())'],
  ['app.cancel_meeting', 'coalesce(v_meeting.org_id, app.active_org_id())'],
  ['app.complete_meeting', 'coalesce(v_meeting.org_id, app.active_org_id())'],
  ['app.complete_booking', 'coalesce(v_booking.org_id, app.active_org_id())'],
]

type Policy = { key: string; table: string; name: string; body: string }

function createdPolicies(source: string): Policy[] {
  const pattern = /create policy\s+(\w+)\s+on\s+public\.(\w+)([\s\S]*?);\n/g
  const policies: Policy[] = []
  for (const match of source.matchAll(pattern)) {
    const [, name, table, body] = match
    if (!name || !table || body === undefined) continue
    policies.push({ key: `${table}.${name}`, table, name, body })
  }
  return policies
}

/** The positive legacy gate: a role test that grants rather than denies. */
function hasPositiveLegacyGate(body: string): boolean {
  const positive = body.replace(/not\s+app\.has_role\('chair'\)/gi, '')
  return (
    /has_role\('(office|chair)'\)/.test(positive) ||
    /has_any\(\s*array\[[\s\S]*?'(office|chair)'/.test(positive)
  )
}

const policies = createdPolicies(migration)
const byKey = new Map(policies.map((policy) => [policy.key, policy]))

describe('0070 — the inventory is complete and self-describing', () => {
  it('lists every policy it rewrites in the header inventory block', () => {
    const block = migration.match(/--\s+INVENTORY-BEGIN([\s\S]*?)--\s+INVENTORY-END/)
    expect(block).not.toBeNull()
    const listed = [...(block?.[1] ?? '').matchAll(/^--\s+([a-z_]+\.[a-z_]+)\s+(office\+chair|office|chair)\s*$/gm)].map(
      (match) => match[1],
    )
    expect(listed).toHaveLength(INVENTORY_POLICIES.length)
    expect(new Set(listed)).toEqual(new Set(INVENTORY_POLICIES))
  })

  it('covers exactly the expected tables, and every one appears in the inventory', () => {
    const listedTables = new Set(INVENTORY_POLICIES.map((key) => key.split('.')[0]))
    expect(new Set(listedTables)).toEqual(new Set(INVENTORY_TABLES.map(([table]) => table)))
  })

  it('rewrites every inventoried policy with drop + create on that table', () => {
    for (const key of INVENTORY_POLICIES) {
      const [table, name] = key.split('.')
      expect(migration, key).toContain(`drop policy if exists ${name} on public.${table};`)
      expect(byKey.has(key), `${key} has no create policy`).toBe(true)
    }
  })

  it('every rewritten policy is still `to authenticated` and still permissive', () => {
    for (const key of INVENTORY_POLICIES) {
      const body = byKey.get(key)?.body ?? ''
      expect(body, key).toMatch(/for (all|select|insert|update|delete) to authenticated/)
      expect(body, key).not.toContain('as restrictive')
    }
  })

  it('every rewritten policy gates on the live seat in the row org', () => {
    const orgSource = new Map(INVENTORY_TABLES)
    for (const key of INVENTORY_POLICIES) {
      const policy = byKey.get(key)
      const body = policy?.body ?? ''
      expect(body, key).toMatch(/app\.is_org_(office|chair)\(/)
      const source = orgSource.get(policy?.table ?? '')
      expect(source, key).toBeDefined()
      if (source === 'org_id') {
        // The suppression ledger keeps legacy NULL-org rows readable by the
        // caller's live seat in their own org; every other table scopes to the row.
        if (key === 'email_suppressions.email_suppressions_select') {
          expect(body, key).toMatch(/app\.is_org_(office|chair)\(coalesce\(org_id, app\.active_org_id\(\)\)\)/)
        } else if (key === 'meeting_minutes.meeting_minutes_insert') {
          // Minutes authority follows the meeting/event they document, not the
          // default org stamped on the new row.
          expect(body, key).toMatch(/app\.is_org_(office|chair)\(m\.org_id\)/)
          expect(body, key).toMatch(/app\.is_org_(office|chair)\(e\.org_id\)/)
        } else {
          expect(body, key).toMatch(/app\.is_org_(office|chair)\(org_id\)/)
        }
      } else {
        expect(body, key).toContain(source ?? '')
      }
      expect(body, key).toContain('app.has_role(\'super_admin\')')
    }
  })

  it('no rewritten policy still authorises through the global office/chair role', () => {
    for (const key of INVENTORY_POLICIES) {
      const body = byKey.get(key)?.body ?? ''
      expect(hasPositiveLegacyGate(body), key).toBe(false)
    }
  })

  it('keeps every deny the old bodies had, and only seat-first rewrites the rest', () => {
    // The one allowlisted deny: a chair may not raise their own leave.
    const leaveInsert = byKey.get('leave_requests.leave_requests_insert')?.body ?? ''
    expect(leaveInsert).toContain("not app.has_role('chair')")
    // Approver/claimant/creator separation is preserved.
    expect(byKey.get('claims.claims_insert')?.body ?? '').toContain('claimant_id <> auth.uid()')
    expect(byKey.get('reimbursements.reimbursements_update')?.body ?? '').toContain(
      'claimant_id <> auth.uid()',
    )
    expect(byKey.get('project_members.project_members_insert')?.body ?? '').toContain(
      "status = 'pending'",
    )
  })

  it('gates the tables that have no restrictive org-scope policy on membership', () => {
    // 0060 covered the tables it added, not these older ones.
    for (const key of [
      'announcements.announcements_insert',
      'announcements.announcements_update',
      'hall_bookings.hall_bookings_insert',
      'office_requests.office_requests_update',
      'resources.resources_write',
      'tickets.tickets_update',
      'workspace_tasks.workspace_tasks_insert',
      'workspace_tasks.workspace_tasks_update',
    ]) {
      expect(byKey.get(key)?.body ?? '', key).toContain('app.is_org_member(org_id)')
    }
  })
})

describe('0070 — the policy helpers follow the seat too', () => {
  it('rewrites every helper these policies call', () => {
    for (const name of SEAT_HELPERS) {
      expect(migration, name).toContain(`create or replace function app.${name}(`)
    }
  })

  it('gives each helper the seat test for the row it reads', () => {
    for (const name of SEAT_HELPERS) {
      const start = migration.indexOf(`create or replace function app.${name}(`)
      expect(start, name).toBeGreaterThan(-1)
      const end = migration.indexOf('$$;', start)
      const body = migration.slice(start, end)
      expect(body, name).toMatch(/app\.is_org_(office|chair)\(/)
      expect(hasPositiveLegacyGate(body), name).toBe(false)
    }
  })

  it('adds the read-only org resolver for tables without org_id', () => {
    expect(migration).toContain('create or replace function app.user_org_id(p_user uuid)')
    expect(migration).toContain('select p.org_id from public.profiles p where p.id = p_user;')
    expect(migration).toContain('revoke all on function app.user_org_id(uuid) from public, anon;')
  })
})

describe('0075 — the app-layer entry points follow the seat', () => {
  const appLayer = read('../../supabase/migrations/0075_app_layer_seat_authority.sql')

  const bodyOf = (source: string, qualified: string): string => {
    const start = source.indexOf(`function ${qualified}(`)
    if (start === -1) return ''
    const end = source.indexOf('$$;', start)
    return source.slice(start, end === -1 ? undefined : end)
  }

  it('rewrites each of the ten functions with create or replace', () => {
    for (const [qualified] of APP_LAYER_FUNCTIONS) {
      expect(appLayer, qualified).toContain(`create or replace function ${qualified}(`)
      expect(bodyOf(appLayer, qualified).length, qualified).toBeGreaterThan(0)
    }
    expect(appLayer).not.toContain('drop function')
  })

  it('asks the live seat, keeps super_admin, and never the global role', () => {
    for (const [qualified] of APP_LAYER_FUNCTIONS) {
      const body = bodyOf(appLayer, qualified)
      expect(body, qualified).toMatch(/app\.is_org_(office|chair)\(/)
      expect(body, qualified).toContain("app.has_role('super_admin')")
      expect(hasPositiveLegacyGate(body), qualified).toBe(false)
    }
  })

  it('resolves the org from the record the function acts on', () => {
    for (const [qualified, orgToken] of APP_LAYER_FUNCTIONS) {
      expect(bodyOf(appLayer, qualified), qualified).toContain(orgToken)
    }
  })

  it('keeps every personal branch', () => {
    const balance = bodyOf(appLayer, 'public.leave_balance_for')
    expect(balance).toContain('app.is_advisor_viewer_of(v_user)')
    expect(balance).toContain('app.is_advisor_delegate_for(v_user)')
    expect(balance).toContain('app.is_project_lead_of(v_uid, v_user)')

    const faculty = bodyOf(appLayer, 'public.leave_applicant_is_faculty')
    expect(faculty).toContain('app.is_advisor_viewer_of(p_user)')
    expect(faculty).toContain('app.is_advisor_delegate_for(p_user)')
    expect(faculty).toContain('app.is_project_lead_of(auth.uid(), p_user)')

    const create = bodyOf(appLayer, 'app.create_meeting')
    expect(create).toContain("app.has_role('prof')")

    for (const name of ['app.update_meeting', 'app.cancel_meeting', 'app.complete_meeting']) {
      expect(bodyOf(appLayer, name), name).toContain('v_meeting.called_by <> v_uid')
    }
    expect(bodyOf(appLayer, 'app.complete_booking')).toContain('v_booking.requested_by <> v_uid')
  })

  it('does not widen a member: the dashboard event count follows membership', () => {
    expect(bodyOf(appLayer, 'public.dashboard_summary')).toContain('app.is_org_member(e.org_id)')
  })

  it('scopes the faculty list to each candidate org', () => {
    const body = bodyOf(appLayer, 'public.leave_faculty_ids')
    expect(body).toContain(
      'app.is_org_office(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))',
    )
    expect(body).toContain(
      'app.is_org_chair(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))',
    )
  })

  it('stamps the audit row with the record org, not the actor active org', () => {
    const body = bodyOf(appLayer, 'public.assign_ta_guide')
    expect(body).toContain('org_id')
    expect(body).toContain('v_org')
    expect(body).toContain("when app.is_org_chair(v_org) then 'chair'")
  })

  it('seeds nothing and changes no table', () => {
    expect(appLayer).not.toContain('insert into public.org_units')
    expect(appLayer).not.toContain('auth.users')
    expect(appLayer).not.toContain('create policy')
    expect(appLayer).not.toContain('alter table')
  })
})

describe('0070 — forward guard against a reintroduced global role', () => {
  const migrationsDir = fileURLToPath(new URL('../../supabase/migrations', import.meta.url))
  // 0069 is unassigned in the tree today; include it so a migration authored
  // after this one is still checked.
  const later = readdirSync(migrationsDir)
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .filter((file) => Number.parseInt(file.slice(0, 4), 10) >= 69)

  it('finds this migration in the scan', () => {
    expect(later).toContain('0070_seat_authority_remaining.sql')
  })

  it('no migration from 0070 on authorises office/chair with the global role', () => {
    const offenders: string[] = []
    for (const file of later) {
      const source = read(`../../supabase/migrations/${file}`)
      for (const policy of createdPolicies(source)) {
        // The allowlisted deny in leave_requests_insert is not an authorisation.
        if (policy.key === 'leave_requests.leave_requests_insert') continue
        if (hasPositiveLegacyGate(policy.body)) offenders.push(`${file}: ${policy.key}`)
      }
      for (const name of SEAT_HELPERS) {
        const start = source.indexOf(`function app.${name}(`)
        if (start === -1) continue
        const end = source.indexOf('$$;', start)
        if (hasPositiveLegacyGate(source.slice(start, end))) offenders.push(`${file}: app.${name}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('no migration from 0075 on puts the global role back into an app-layer RPC', () => {
    const offenders: string[] = []
    const fromAppLayer = later.filter((file) => Number.parseInt(file.slice(0, 4), 10) >= 75)
    for (const file of fromAppLayer) {
      const source = read(`../../supabase/migrations/${file}`)
      for (const [qualified] of APP_LAYER_FUNCTIONS) {
        const start = source.indexOf(`function ${qualified}(`)
        if (start === -1) continue
        const end = source.indexOf('$$;', start)
        if (hasPositiveLegacyGate(source.slice(start, end))) offenders.push(`${file}: ${qualified}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('0070 — limits and hygiene', () => {
  it('seeds no org, account, password or mailbox', () => {
    expect(migration).not.toContain('insert into public.org_units')
    expect(migration).not.toContain('insert into public.roles')
    expect(migration).not.toContain('auth.admin')
    expect(migration).not.toContain('auth.users')
    expect(migration).not.toContain('office_email')
    expect(migration).not.toContain('chair_email')
  })

  it('keeps dollar quotes and parentheses balanced', () => {
    expect((migration.match(/\$\$/g) ?? []).length % 2).toBe(0)
    // Escaped parens belong to the regex literals in the self-check.
    const open = (migration.match(/\(/g) ?? []).length
    const close = (migration.match(/\)/g) ?? []).length
    const escaped = (migration.match(/\\[()]/g) ?? []).length
    expect(open - close).toBeLessThanOrEqual(escaped)
  })

  it('is idempotent: every create is preceded by a drop', () => {
    for (const policy of policies) {
      expect(policy.body.length).toBeGreaterThan(0)
      if (!INVENTORY_POLICIES.includes(policy.key)) continue
      const drop = `drop policy if exists ${policy.name} on public.${policy.table};`
      expect(migration.indexOf(drop)).toBeLessThan(migration.indexOf(`create policy ${policy.name} on public.${policy.table}`))
    }
  })
})
