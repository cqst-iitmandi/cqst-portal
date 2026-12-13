import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

/**
 * Static guards for migration 0055.
 *
 * The RLS changes are the actual authority, and the unit suite cannot reach a
 * database. These assertions read the migration text so a later edit cannot
 * quietly restore the proxy-raiser exemption, make the yearly window block
 * decisions again, or drop the approval-evidence trigger.
 */

const sql = readFileSync(
  new URL('../../supabase/migrations/0055_claim_lifecycle.sql', import.meta.url),
  'utf8',
)

function policy(name: string): string {
  const start = sql.indexOf(`create policy ${name}`)
  expect(start, `policy ${name} must exist`).toBeGreaterThanOrEqual(0)
  const end = sql.indexOf(';', start)
  return sql.slice(start, end)
}

function guardFunction(): string {
  const start = sql.indexOf('create or replace function app.guard_claim_columns()')
  expect(start, '0055 must redefine app.guard_claim_columns').toBeGreaterThanOrEqual(0)
  const end = sql.indexOf('comment on function app.guard_claim_columns', start)
  expect(end).toBeGreaterThan(start)
  return sql.slice(start, end)
}

describe('claim lifecycle migration — seat authority (0054) preserved', () => {
  // 0055 runs after 0054 and redefines the same trigger function. Dropping the
  // seat branches would undo 0054's P0 fix for a seat-only office/chair.
  // The runtime allow/deny cases live in `tests/rls/rls-suite.mjs`
  // ('a seat-only office/chair can update; a stale global office cannot').
  it('asks the org seat helpers for reviewer authority', () => {
    const guard = guardFunction()
    expect(guard).toContain('app.is_org_office(old.org_id)')
    expect(guard).toContain('app.is_org_chair(old.org_id)')
    expect(guard).toContain("app.has_role('super_admin')")
  })

  it('does not reintroduce a global office/chair check in the guard', () => {
    const guard = guardFunction()
    expect(guard).not.toContain("has_any(array['office'")
    expect(guard).not.toContain("has_any(array['chair'")
    expect(guard).not.toContain("has_any(array['super_admin', 'chair', 'office'")
    expect(guard).not.toContain("has_any(array['office', 'chair', 'super_admin']")
  })

  it('keeps the 0043/0046 rules and the new proxy block', () => {
    const guard = guardFunction()
    expect(guard).toContain('new.claimant_id <> old.claimant_id')
    expect(guard).toContain('new.total_amount <> old.total_amount')
    expect(guard).toContain('Claim routing cannot be changed after submission')
    expect(guard).toContain('The chair must decide a guide-then-chair claim')
    expect(guard).toContain('Only an authorised reviewer may set claim decision fields')
    expect(guard).toContain('cannot advance or decide it')
  })

  it('lets the actual relationship decider set decision fields', () => {
    const guard = guardFunction()
    expect(guard).toContain("old.route in ('guide', 'guide_chair')")
    expect(guard).toContain('app.is_advisor_of(old.claimant_id)')
    expect(guard).toContain('app.is_project_lead_of(auth.uid(), old.claimant_id)')
  })

  it('keeps global roles out of the relationship-stage policy', () => {
    const stageOne = policy('claims_stage_one_relationship_only')
    expect(stageOne).not.toContain('has_any')
    expect(stageOne).not.toContain("has_role('office')")
    expect(stageOne).not.toContain("has_role('chair')")
  })

  it('keeps global roles out of the claim-item policies', () => {
    for (const name of [
      'claim_items_freeze_insert',
      'claim_items_freeze_update',
      'claim_items_freeze_delete',
    ]) {
      const itemPolicy = policy(name)
      expect(itemPolicy, name).not.toContain('has_role(')
      expect(itemPolicy, name).not.toContain('has_any(')
      expect(itemPolicy, name).toContain("app.is_frozen('claims', c.claimant_id)")
    }
  })
})

describe('claim lifecycle migration — proxy raiser', () => {
  it('does not exempt the raiser from the relationship-stage guard', () => {
    const stageOne = policy('claims_stage_one_relationship_only')
    expect(stageOne).not.toContain('raised_by is distinct from auth.uid()')
    expect(stageOne).toContain('app.claim_awaiting_correction(id)')
  })

  it('refuses a proxy raiser any stage or status change in the column guard', () => {
    expect(sql).toContain('old.raised_by = auth.uid()')
    expect(sql).toContain('cannot advance or decide it')
    expect(sql).toMatch(/new\.stage is distinct from old\.stage[\s\S]*?new\.status is distinct from old\.status/)
  })
})

describe('claim lifecycle migration — approval evidence', () => {
  it('creates the evidence trigger and its function', () => {
    expect(sql).toContain('create or replace function app.require_claim_approval_evidence()')
    expect(sql).toContain('create trigger claims_require_approval_evidence')
    expect(sql).toContain("v_decision is distinct from 'approve'")
  })
})

describe('claim lifecycle migration — window versus decision', () => {
  it('leaves the insert-time cycle gate in place', () => {
    // `claims_window_insert` (0046) is the submission gate and is deliberately
    // untouched by 0055; only the update policies change.
    expect(sql).not.toContain('create policy claims_window_insert')
  })

  it('makes the update and approval policies freeze-only', () => {
    const update = policy('claims_window_update')
    expect(update).toContain("not app.is_frozen('claims', claimant_id)")
    expect(update).not.toContain('claim_window_open')

    const approvals = policy('claim_approvals_window_insert')
    expect(approvals).toContain("not app.is_frozen('claims', c.claimant_id)")
    expect(approvals).not.toContain('claim_window_open')
  })

  it('lets a submitted progress report be decided after its cycle closes', () => {
    const reports = policy('progress_reports_window_update')
    expect(reports).toContain("not app.is_frozen('reports', scholar_id)")
    expect(reports).not.toContain('report_cycle_open')
  })
})

describe('claim lifecycle migration — progress attribution', () => {
  it('adds the decision columns and the append-only trail', () => {
    expect(sql).toContain('add column if not exists decided_by uuid')
    expect(sql).toContain('add column if not exists decided_at timestamptz')
    expect(sql).toContain('create table if not exists public.progress_report_decisions')
    expect(sql).toContain('force row level security')
  })

  it('adds the scholar correction path limited to a returned report', () => {
    const correction = policy('progress_reports_update_scholar_returned')
    expect(correction).toContain("scholar_id = auth.uid() and status = 'returned'")
    expect(correction).toContain("status in ('returned', 'submitted')")
  })
})
