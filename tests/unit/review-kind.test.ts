import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  committeeKindDescription,
  kindForScholarRoles,
  PROGRESS_SCHOLAR_ROLES,
} from '@/components/committees/format'
import type { RoleKey } from '@/lib/rbac'

/**
 * DC/APC parity (audit M8).
 *
 * The case study names the Departmental Committee (DC) as the doctoral body and
 * the Academic Progress Committee (APC) as the M.Tech (Research) / course-based
 * body. `kindForScholarRoles` used to say the opposite, so a scholar's committee
 * and the review window that gates their report (`app.review_kind_for`) could
 * disagree. Both sides are pinned here; the SQL half reads migration 0055.
 */

const migration = readFileSync(
  new URL('../../supabase/migrations/0055_claim_lifecycle.sql', import.meta.url),
  'utf8',
)

function reviewKindFunction(): string {
  const start = migration.indexOf('create or replace function app.review_kind_for')
  expect(start, '0055 must state app.review_kind_for').toBeGreaterThanOrEqual(0)
  const end = migration.indexOf('comment on function app.review_kind_for', start)
  expect(end).toBeGreaterThan(start)
  return migration.slice(start, end)
}

describe('kindForScholarRoles', () => {
  it('maps the doctoral degrees to DC', () => {
    expect(kindForScholarRoles(['phd'])).toBe('dc')
    expect(kindForScholarRoles(['iphd'])).toBe('dc')
    expect(kindForScholarRoles(['joint_phd'])).toBe('dc')
    expect(kindForScholarRoles(['phd', 'project_staff'])).toBe('dc')
  })

  it('maps M.Tech (Research) and course-based degrees to APC', () => {
    expect(kindForScholarRoles(['mtech'])).toBe('apc')
    expect(kindForScholarRoles(['mtech_coursework'])).toBe('apc')
  })

  it('returns null for a degree that has no committee', () => {
    expect(kindForScholarRoles(['prof'])).toBeNull()
    expect(kindForScholarRoles(['btech'])).toBeNull()
    expect(kindForScholarRoles([])).toBeNull()
  })

  it('describes each body the way the case study names it', () => {
    expect(committeeKindDescription('dc').toLowerCase()).toContain('phd')
    expect(committeeKindDescription('apc').toLowerCase()).toContain('m.tech')
  })
})

describe('app.review_kind_for parity with TypeScript', () => {
  const body = reviewKindFunction()

  it('sends PhD, iPhD and Joint PhD to DC', () => {
    expect(body).toMatch(/'phd', 'iphd', 'joint_phd'[\s\S]*?then 'dc'/)
  })

  it('sends M.Tech (R) and course-based degrees to APC', () => {
    expect(body).toMatch(
      /'mtech', 'mtech_coursework', 'msc', 'btech'[\s\S]*?then 'apc'/,
    )
  })

  it('covers every progress-submitting role', () => {
    for (const role of PROGRESS_SCHOLAR_ROLES) {
      const expected = kindForScholarRoles([role])
      expect(expected, role).not.toBeNull()
      expect(body, role).toContain(`'${role}'`)
    }
  })

  it('agrees with the TypeScript function for each scholar role', () => {
    const cases: ReadonlyArray<[RoleKey, 'dc' | 'apc']> = [
      ['phd', 'dc'],
      ['iphd', 'dc'],
      ['joint_phd', 'dc'],
      ['mtech', 'apc'],
      ['mtech_coursework', 'apc'],
    ]

    for (const [role, kind] of cases) {
      expect(kindForScholarRoles([role]), role).toBe(kind)
    }
  })
})
