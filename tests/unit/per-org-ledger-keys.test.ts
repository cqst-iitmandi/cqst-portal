import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { NOTIFICATION_ON_CONFLICT } from '@/lib/notification-policy'

/**
 * Per-org leave and notification keys (0072).
 *
 * `leave_balances` was keyed `(user_id, academic_year)` and `notifications`
 * `(user_id, event_key)`, so a person in two orgs shared one balance and one
 * dedupe namespace. 0072 puts `org_id` first in both keys.
 *
 * Two failure modes this pins:
 *
 *   1. a key change without a matching `ON CONFLICT` target is a runtime
 *      error ("no unique or exclusion constraint matching ..."), not a slow
 *      miss — every submission and every notification insert breaks;
 *   2. a balance read that still filters only `(user_id, academic_year)` takes
 *      an arbitrary row from `select ... into`, so the wrong org's quota is
 *      checked.
 *
 * The live proof (same person, two orgs, two rows, rolled back) is in the
 * migration hand-off; these are the contract checks that run in CI.
 */

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replace(
    /\r\n/g,
    '\n',
  )

const migration = read(
  '../../supabase/migrations/0072_per_org_leave_notification_keys.sql',
)

const SRC = fileURLToPath(new URL('../../src', import.meta.url))

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : []
  })
}

const sources = sourceFiles(SRC).map((path) => ({
  path,
  text: readFileSync(path, 'utf8'),
}))

describe('0072 leave_balances — one ledger per (org, person, year)', () => {
  it('drops the old constraint by name and creates the org-aware one', () => {
    expect(migration).toContain(
      'drop constraint leave_balances_user_id_academic_year_key',
    )
    expect(migration).toContain('add constraint leave_balances_org_user_year_key')
    expect(migration).toContain('unique (org_id, user_id, academic_year)')
    expect(migration).not.toMatch(/unique \(user_id, academic_year\)/)
  })

  it('backfills org_id and pins it NOT NULL before the key changes', () => {
    const backfillAt = migration.indexOf('update public.leave_balances b')
    const notNullAt = migration.indexOf(
      'alter table public.leave_balances\n  alter column org_id set not null',
    )
    const uniqueAt = migration.indexOf('add constraint leave_balances_org_user_year_key')

    expect(backfillAt).toBeGreaterThan(-1)
    expect(notNullAt).toBeGreaterThan(backfillAt)
    expect(uniqueAt).toBeGreaterThan(notNullAt)
    // The balance is attributed from the request that produced it first.
    expect(migration).toContain('from public.leave_requests r')
    expect(migration).toContain('app.default_org_id()')
  })

  it('names the new key at both write sites in the balance trigger', () => {
    expect(migration).toContain('create or replace function app.sync_leave_balance()')
    expect(migration).not.toContain('on conflict (user_id, academic_year)')

    const conflicts = migration.split('on conflict (org_id, user_id, academic_year)')
    // The INSERT branch and the UPDATE branch each initialise the row.
    expect(conflicts.length - 1).toBe(2)

    // The row is written into the request's own ledger, not the default org.
    expect(migration).toContain('values (v_new_org, new.applicant_id, v_year)')
    expect(migration).toContain('where org_id = v_new_org')
    expect(migration).toContain('where org_id = v_old_org')
  })
})

describe('0072 notifications — one dedupe namespace per org', () => {
  it('drops the old constraint by name and creates the org-aware one', () => {
    expect(migration).toContain('drop constraint notifications_event_unique')
    expect(migration).toContain('add constraint notifications_org_event_unique')
    expect(migration).toContain('unique (org_id, user_id, event_key)')
    expect(migration).not.toMatch(/unique \(user_id, event_key\)/)
    expect(migration).toContain(
      `unique (${NOTIFICATION_ON_CONFLICT.replace(/,/g, ', ')})`,
    )
  })

  it('keeps a platform (org-less) row org-less', () => {
    // The backfill must not stamp an org on a super_admin's platform row.
    expect(migration).toContain("ur.role_key = 'super_admin'")
    expect(migration).toContain('where n.org_id is null')
  })
})

describe('0072 balance reads follow the org, not just the person', () => {
  it('scopes the quota check in submission and in the final decision', () => {
    expect(migration).toContain(
      'create or replace function app.validate_leave_submission(p_request uuid)',
    )
    expect(migration).toContain('create or replace function public.decide_leave(')

    const scoped = migration.split(
      'and b.org_id = coalesce(r.org_id, app.default_org_id());',
    )
    expect(scoped.length - 1).toBe(2)
  })

  it('reads the balance of the caller’s active org and reports which org it is', () => {
    expect(migration).toContain('create or replace function public.leave_balance_for(')
    expect(migration).toContain('and b.org_id = v_org')
    expect(migration).toContain("'org_id', v_row.org_id")
    expect(migration).toContain('app.active_org_id()')
  })
})

describe('TypeScript names the same keys as Postgres', () => {
  it('exports the notification conflict target in the migration’s column order', () => {
    expect(NOTIFICATION_ON_CONFLICT).toBe('org_id,user_id,event_key')
  })

  it('uses it in every notification upsert', () => {
    const writers = sources.filter(
      (file) =>
        /\.upsert\([^)]*onConflict:|onConflict:/s.test(file.text) &&
        file.text.includes("from('notifications')"),
    )

    expect(writers.length).toBeGreaterThanOrEqual(2)

    for (const writer of writers) {
      expect(writer.text).toContain('onConflict: NOTIFICATION_ON_CONFLICT')
      expect(writer.text).not.toContain("onConflict: 'user_id,event_key'")
    }
  })

  it('leaves no stale (user_id, event_key) conflict target anywhere in src', () => {
    const stale = sources.filter(
      (file) =>
        file.text.includes("onConflict: 'user_id,event_key'") ||
        file.text.includes("onConflict: 'user_id, event_key'"),
    )

    expect(stale.map((file) => file.path)).toEqual([])
  })

  it('scopes every leave_balances read by org', () => {
    const readers = sources.filter((file) => file.text.includes("from('leave_balances')"))

    expect(readers.length).toBeGreaterThan(0)
    for (const reader of readers) {
      expect(reader.text).toContain(".eq('org_id'")
    }
  })

  it('lets the database trigger own balance creation on submission', () => {
    // `submitLeaveRequest` calls the `submit_leave` RPC; the trigger inserts the
    // row. An action-side upsert would need its own conflict target and drift.
    const action = read('../../src/server/actions/leave.ts')
    expect(action).toContain("rpc('submit_leave'")
    expect(action).not.toContain("from('leave_balances')")
  })
})
