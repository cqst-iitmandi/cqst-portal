import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Live-suite fixes contract.
 *
 * `0067_live_suite_fixes.sql` and `0068_seat_authority_completion.sql` are the
 * database contracts the first real `npm run test:rls` run produced. The live
 * RLS suite proves Postgres agrees; these pin the source shape so a later
 * "cleanup" cannot quietly restore the defect:
 *
 *   * a directory that lists suspended people (0067 §1);
 *   * an announcement reader that lost `announcement_targets` (0067 §2);
 *   * a balance read that disagrees with the entitlement write (0067 §3);
 *   * a claim-approval read that still asks the legacy global role (0067 §4);
 *   * mail/provisioning/bug policies that go seat-blind again (0068 §1–2);
 *   * an org-wide sweep reachable from the wrong caller (0068 §3);
 *   * a leave RPC that leaves `app.leave_rpc = 'on'` set and disarms the
 *     direct-write guard for the rest of the transaction (0058).
 *
 * `tests/rls/seat-completion.mjs` is the live counterpart of the 0067/0068
 * assertions and needs a migrated database.
 */

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const liveFixes = read('../../supabase/migrations/0067_live_suite_fixes.sql')
const seatCompletion = read(
  '../../supabase/migrations/0068_seat_authority_completion.sql',
)
const leaveEnforcement = read(
  '../../supabase/migrations/0058_leave_enforcement.sql',
)
const onboardingAdmin = read('../../src/server/actions/onboarding-admin.ts')
const onboardingDetailPage = read(
  '../../src/app/(app)/admin/onboarding/[id]/page.tsx',
)

/** The body between `as $$` and the closing `$$;` of a function definition. */
function functionBody(source: string, signature: RegExp, label: string): string {
  const match = signature.exec(source)
  if (match === null) throw new Error(`${label} must exist in the migration`)
  const start = source.indexOf('as $$', match.index)
  expect(start, `${label} must be a dollar-quoted body`).toBeGreaterThan(-1)
  const end = source.indexOf('$$;', start)
  expect(end, `${label} must close its dollar quote`).toBeGreaterThan(start)
  return source.slice(start + 'as $$'.length, end)
}

/** One `create policy … ;` statement, located by name and table. */
function policyBlock(source: string, table: string, name: string): string {
  const marker = `create policy ${name} on public.${table}`
  const start = source.indexOf(marker)
  expect(start, `policy ${name} on ${table} must exist`).toBeGreaterThan(-1)
  const next = source.indexOf('create policy ', start + marker.length)
  const fallback = source.indexOf('\n\n', start + marker.length)
  const end = next === -1 || (fallback !== -1 && fallback < next) ? fallback : next
  return source.slice(start, end === -1 ? undefined : end)
}

describe('0067 — live-suite fixes', () => {
  it('lists only active people in the directory', () => {
    const start = liveFixes.indexOf('create or replace view public.directory')
    const end = liveFixes.indexOf('comment on view public.directory')
    expect(start).toBeGreaterThan(-1)
    const view = liveFixes.slice(start, end)

    expect(view).toMatch(/where p\.status = 'active'/)
    // Suspended-only was the original defect: the other lifecycle states were
    // still listed, so "not suspended" is not the contract.
    expect(view).not.toMatch(/status\s*<>\s*'suspended'/)
    expect(view).toContain('p.org_id is not null')
    expect(view).toContain('app.is_org_member(p.org_id)')
    expect(view).toContain('app.has_active_student_access(auth.uid())')
  })

  it('makes announcement targeting authoritative again', () => {
    const body = functionBody(
      liveFixes,
      /create or replace function app\.can_view_announcement\(p_announcement uuid\)/,
      'app.can_view_announcement',
    )

    expect(body).toContain('from public.announcement_targets t')
    expect(body).toContain('t.announcement_id = a.id')
    expect(body).toContain("t.target_type = 'all'")
    expect(body).toContain("t.target_type = 'role' and app.has_role(t.target_value)")
    expect(body).toContain("t.target_type = 'user' and t.target_value = auth.uid()::text")
    expect(body).toContain("t.target_type = 'advisor_group'")
    expect(body).toContain("t.target_type = 'project'")
    // `audience = 'all'` is the only untargeted published notice, and the org
    // gate from 0045/0060 must survive the restore.
    expect(body).toContain("a.audience = 'all'")
    expect(body).toContain('app.is_org_member(a.org_id)')
  })

  it('derives the no-row leave balance from the write-path entitlement', () => {
    const body = functionBody(
      liveFixes,
      /create or replace function public\.leave_balance_for\(\s*p_user uuid default null::uuid,\s*p_year text default null::text\s*\)/,
      'public.leave_balance_for',
    )

    expect(body).toContain('app.default_entitlement(v_user)')
    // 30 was the hard-coded default that disagreed with project staff (20).
    expect(body).not.toMatch(/v_days\s*:=\s*30/)
    expect(body).toContain("'had_record', false")
    expect(body).toContain("'available_days', v_days")
  })

  it('reads claim decisions through the live seat, not the global role', () => {
    const policy = policyBlock(liveFixes, 'claim_approvals', 'claim_approvals_read')

    expect(policy).toContain('app.is_org_member(c.org_id)')
    expect(policy).toContain('app.is_org_office(c.org_id)')
    expect(policy).toContain('app.is_org_chair(c.org_id)')
    expect(policy).toContain('c.claimant_id = auth.uid()')
    expect(policy).toContain('c.raised_by = auth.uid()')
    expect(policy).toContain('app.is_advisor_of(c.claimant_id)')
    // The legacy global grant is what made `insert ... returning` fail for a
    // seat-only reviewer while the insert policy admitted the row.
    expect(policy).not.toContain("app.has_role('office')")
    expect(policy).not.toContain("app.has_role('chair')")
  })

  it('keeps the 0067 migration forward-only and non-seeding', () => {
    expect(liveFixes).not.toContain('insert into public.org_units')
    expect(liveFixes).not.toContain('insert into public.profiles')
    expect(liveFixes).not.toContain('insert into auth.users')
    expect(liveFixes).not.toContain('delete from public.')
  })
})

describe('0068 — mail ledger, provisioning and bug reports follow the seat', () => {
  const seatPolicies = [
    ['email_threads', 'email_threads_select'],
    ['email_triage', 'email_triage_select'],
    ['email_triage', 'email_triage_update'],
    ['email_outbox', 'email_outbox_select'],
    ['server_provisioning', 'provisioning_read'],
    ['server_provisioning', 'provisioning_write'],
    ['bug_reports', 'bug_reports_read'],
    ['bug_reports', 'bug_reports_update'],
  ] as const

  it.each(seatPolicies)('%s.%s asks the live seat', (table, name) => {
    const policy = policyBlock(seatCompletion, table, name)

    expect(policy).toContain('app.is_org_office(org_id)')
    expect(policy).toContain('app.is_org_chair(org_id)')
    expect(policy).not.toContain("app.has_role('office')")
    expect(policy).not.toContain("app.has_role('chair')")
  })

  it('keeps the unchanged reader predicates on the same policies', () => {
    expect(policyBlock(seatCompletion, 'server_provisioning', 'provisioning_read')).toContain(
      "app.has_role('resources_manager')",
    )
    expect(policyBlock(seatCompletion, 'bug_reports', 'bug_reports_read')).toContain(
      'created_by = auth.uid()',
    )
    expect(policyBlock(seatCompletion, 'bug_reports', 'bug_reports_read')).toContain(
      'assigned_to = auth.uid()',
    )
    expect(policyBlock(seatCompletion, 'email_triage', 'email_triage_update')).toContain(
      'app.is_member()',
    )
  })

  it('routes the mail-message reader through the seat helpers', () => {
    const body = functionBody(
      seatCompletion,
      /create or replace function app\.can_view_email\(p_message uuid\)/,
      'app.can_view_email',
    )

    expect(body).toContain('app.can_access_portal()')
    expect(body).toContain('app.is_org_office(m.org_id)')
    expect(body).toContain('app.is_org_chair(m.org_id)')
    expect(body).toContain('m.from_email = app.my_email()')
    expect(body).toContain('app.my_email() = any (m.to_emails)')
    expect(body).not.toContain("app.has_role('office')")
    expect(body).not.toContain("app.has_role('chair')")
  })

  it('filters the org-scoped onboarding sweep by a.org_id = p_org', () => {
    const body = functionBody(
      seatCompletion,
      /create or replace function public\.expire_abandoned_onboarding\(\s*p_older_than interval,\s*p_org uuid\s*\)/,
      'public.expire_abandoned_onboarding(interval, uuid)',
    )

    expect(body).toContain('where a.org_id = p_org')
    expect(body).toContain("a.status in ('draft', 'email_verification', 'guide_pending', 'office_review')")
    expect(body).toContain('a.created_at < now() - v_older_than')
    // The service role bypasses RLS, so the only tenant boundary is this filter.
    expect(body.indexOf('a.org_id = p_org')).toBeLessThan(
      body.indexOf("a.status in ('draft'"),
    )
    expect(seatCompletion).toContain(
      'revoke all on function public.expire_abandoned_onboarding(interval, uuid) from public, anon, authenticated',
    )
    expect(seatCompletion).toContain(
      'grant execute on function public.expire_abandoned_onboarding(interval, uuid) to service_role',
    )
  })
})

describe('onboarding expiry action and detail page — org scope', () => {
  it('passes p_org for an org admin and reserves the global sweep for super admin', () => {
    expect(onboardingAdmin).toContain(
      'const orgId = gate.session.isSuperAdmin ? null : gate.session.orgId',
    )
    expect(onboardingAdmin).toContain('p_org: orgId')

    const calls = onboardingAdmin.match(/rpc\('expire_abandoned_onboarding'/g) ?? []
    expect(calls).toHaveLength(2)
    // Exactly one pair of p_org arguments; the other branch is the one-argument
    // (global) form that only a super admin may reach.
    expect((onboardingAdmin.match(/p_org:/g) ?? [])).toHaveLength(1)

    const start = onboardingAdmin.indexOf(
      'export async function expireAbandonedApplicationsAction',
    )
    expect(start).toBeGreaterThan(-1)
    const action = onboardingAdmin.slice(start)
    const guard = action.indexOf('orgId\n    ? await admin.rpc')
    const scoped = action.indexOf('p_org: orgId')
    const global = action.indexOf('p_older_than: `${olderThanDays} days`,\n      })')
    expect(guard).toBeGreaterThan(-1)
    expect(scoped).toBeGreaterThan(guard)
    expect(global).toBeGreaterThan(scoped)
  })

  it('lets office/chair run the scoped sweep but no other role form', () => {
    const start = onboardingAdmin.indexOf(
      'export async function expireAbandonedApplicationsAction',
    )
    const action = onboardingAdmin.slice(start, onboardingAdmin.indexOf('\n}', start))
    expect(action).toContain('const gate = await requireOnboardingStaff()')
    expect(action).not.toContain('superAdminOnly: true')
  })

  it('narrows the service-role detail read to the orgs the actor administers', () => {
    expect(onboardingDetailPage).toContain('loadOnboardingApplication(id, {')
    expect(onboardingDetailPage).toContain('orgIds:')
    expect(onboardingDetailPage).toContain('administeredOrgIds(session.orgs)')
    expect(onboardingDetailPage).toContain('session.isSuperAdmin')
  })
})

describe('0058 — the leave RPC flag is reset before returning', () => {
  const ON = "set_config('app.leave_rpc', 'on', true)"
  const OFF = "set_config('app.leave_rpc', '', true)"

  /** One chunk per `create or replace function` in the migration. */
  function functionChunks(source: string): Array<{ name: string; body: string }> {
    return source
      .split('create or replace function ')
      .slice(1)
      .map((chunk) => {
        const name = chunk.match(/^((?:public|app)\.[a-z_]+)/)?.[1] ?? 'unknown'
        const close = chunk.indexOf('$$;')
        return { name, body: close === -1 ? chunk : chunk.slice(0, close) }
      })
  }

  it('defines the guard the flag disarms', () => {
    expect(leaveEnforcement).toContain(
      "coalesce(current_setting('app.leave_rpc', true), '') = 'on'",
    )
  })

  it('leaves no RPC with the flag set when it returns', () => {
    const guarded = functionChunks(leaveEnforcement).filter((fn) => fn.body.includes(ON))

    // One entry per workflow RPC that opens the guard: submit, decide,
    // withdraw, exemption and concurrence.
    expect(guarded.map((fn) => fn.name).sort()).toEqual([
      'public.apply_leave_exemption',
      'public.decide_leave',
      'public.record_leave_concurrence',
      'public.submit_leave',
      'public.withdraw_leave',
    ])

    for (const { name, body } of guarded) {
      const lastOn = body.lastIndexOf(ON)
      const reset = body.indexOf(OFF, lastOn)
      const finalReturn = body.lastIndexOf('return')

      expect(lastOn, `${name} sets the flag`).toBeGreaterThan(-1)
      expect(reset, `${name} must reset the flag after the last set`).toBeGreaterThan(lastOn)
      expect(reset, `${name} must reset before it returns`).toBeLessThan(finalReturn)
      // A second `on` after the reset would re-arm the guard for the caller.
      expect(body.indexOf(ON, reset), `${name} must not re-arm after the reset`).toBe(-1)
    }
  })

  it('resets the flag on every exit path that sets it', () => {
    for (const { name, body } of functionChunks(leaveEnforcement)) {
      const onCount = (body.match(new RegExp(ON.replace(/[()]/g, '\\$&'), 'g')) ?? []).length
      if (onCount === 0) continue
      const offCount = (body.match(new RegExp(OFF.replace(/[()]/g, '\\$&'), 'g')) ?? []).length
      expect(offCount, `${name} needs at least one reset for each workflow`).toBeGreaterThan(0)
    }
  })
})
