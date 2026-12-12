import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Contract checks for the 0046 authority migration.
 *
 * These are not a substitute for the RLS suite (which needs a live Postgres).
 * They pin the decisions that are easy to undo by accident:
 *   - PI is a single stage, with no chair stage for a project member;
 *   - only the primary guide decides; a Co-guide is a reader;
 *   - freeze/window enforcement is in RESTRICTIVE policies, so it can only deny;
 *   - deans stay a printed external authority, never a role/stage/queue;
 *   - no other org is seeded and no org UI is introduced here.
 */

const migrationPath = fileURLToPath(
  new URL('../../supabase/migrations/0046_authority_freeze.sql', import.meta.url),
)

const sql = readFileSync(migrationPath, 'utf8')

describe('0046 — project authority', () => {
  it('defines the PI helpers', () => {
    expect(sql).toContain('function app.is_project_lead_for(')
    expect(sql).toContain('function app.is_project_lead_of(')
    expect(sql).toContain('function app.project_lead_for(')
    expect(sql).toContain('function app.project_lead_of_project(')
  })

  it('lets a project member close at stage 1 and keeps the chair out of that chain', () => {
    expect(sql).toContain("if v_route = 'project_lead' then")
    expect(sql).toContain('project_lead = PI only')
    expect(sql).toContain('Only the project PI may close a project member')
  })

  it('keeps department scholars on guide then chair', () => {
    expect(sql).toContain(") then 'guide_chair'")
    expect(sql).toContain("'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc'")
  })
})

describe('0046 — guide outranks co-guide', () => {
  it('requires is_primary in the decision helper', () => {
    const primary = sql.slice(sql.indexOf('function app.is_primary_guide_of('))
    expect(primary).toContain('aa.is_primary')
    expect(sql).toContain('select app.is_primary_guide_of(p_student);')
  })

  it('keeps a read-only viewer helper for co-guides', () => {
    expect(sql).toContain('function app.is_advisor_viewer_of(')
    expect(sql).toContain('leave_requests_select_co_advisor')
    expect(sql).toContain('claims_select_co_advisor')
    expect(sql).toContain('progress_reports_read_co_advisor')
  })
})

describe('0046 — freeze and windows are enforced, not cosmetic', () => {
  it('denies writes through restrictive policies', () => {
    for (const policy of [
      'leave_requests_freeze_insert',
      'leave_requests_freeze_update',
      'leave_approvals_freeze_insert',
      'claims_window_insert',
      'claims_window_update',
      'claim_approvals_window_insert',
      'progress_reports_window_insert',
      'progress_reports_window_update',
    ]) {
      const at = sql.indexOf(`create policy ${policy}`)
      expect(at, policy).toBeGreaterThan(-1)
      const block = sql.slice(at, at + 400)
      expect(block, policy).toContain('as restrictive')
    }
  })

  it('honours the cycle frozen_at and resolves the scholar DC/APC kind', () => {
    expect(sql).toContain('c.frozen_at is not null then false')
    expect(sql).toContain('r.frozen_at is not null then false')
    expect(sql).toContain('function app.report_cycle_open(')
    expect(sql).toContain('function app.review_kind_for(')
  })
})

describe('0046 — scope', () => {
  it('adds no dean role, stage, queue or action', () => {
    expect(sql).not.toContain("'dean'")
    expect(sql).not.toContain('dean_academics')
    expect(sql).not.toMatch(/role_key\s*=\s*'dean/i)
    expect(sql).not.toMatch(/dean_(role|stage|queue|action)/i)
  })

  it('adds no org seed, seat or membership', () => {
    expect(sql).not.toContain('org_units')
    expect(sql).not.toContain('org_memberships')
    expect(sql).not.toContain('org_role_seats')
    expect(sql).not.toContain('insert into public.roles')
  })
})
