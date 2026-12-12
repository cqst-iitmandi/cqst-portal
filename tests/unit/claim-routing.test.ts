import { describe, expect, it } from 'vitest'

import type { RoleKey } from '@/lib/rbac'

import {
  awaitingLabel,
  claimRouteFor,
  isFinalStage,
  rolesMayDecideStage,
  routeLabel,
  routeSummary,
  stageCount,
  stageLabel,
  type ClaimRoute,
} from '@/components/claims/routing'

/**
 * Claim routing is shared by the create action, the list page, the detail page
 * and the approvals queue. A wrong route is a claim that waits forever, so the
 * chain is pinned here rather than only in a screen test.
 *
 * Agreed chain (CQST standalone):
 *   bill               -> office (1 stage)
 *   prof / office      -> office (1 stage)
 *   project staff      -> guide (1 stage: the PI/guide is final)
 *   department scholar -> guide_chair (2 stages: guide recommends, chair is final)
 *   legacy rows        -> guide_chair (2 stages, kept for history)
 */

const SCHOLARS: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
]

describe('claimRouteFor — contingency', () => {
  it('routes department scholars to guide recommendation then chair decision', () => {
    for (const role of SCHOLARS) {
      const route = claimRouteFor('contingency', [role])
      expect(route, role).toBe('guide_chair')
      expect(stageCount(route), role).toBe(2)
      expect(isFinalStage(route, 1), role).toBe(false)
      expect(isFinalStage(route, 2), role).toBe(true)
    }
  })

  it('routes project staff to a single-stage PI/guide decision', () => {
    expect(claimRouteFor('contingency', ['project_staff'])).toBe('guide')
    // A department-scholar role outranks project funding (0046): a JRF who is
    // also a PhD keeps guide -> chair.
    expect(claimRouteFor('contingency', ['project_staff', 'phd'])).toBe('guide_chair')
  })

  it('routes faculty claims to the office regardless of other roles held', () => {
    expect(claimRouteFor('contingency', ['prof'])).toBe('office')
    expect(claimRouteFor('contingency', ['prof', 'phd'])).toBe('office')
    expect(claimRouteFor('contingency', ['prof', 'project_staff'])).toBe('office')
  })

  it('routes office claims to the office', () => {
    expect(claimRouteFor('contingency', ['office'])).toBe('office')
  })

  it('falls back to the office for a legacy row whose claimant holds no routing role', () => {
    expect(claimRouteFor('contingency', [])).toBe('office')
    expect(claimRouteFor('contingency', ['intern' as RoleKey])).toBe('office')
    expect(claimRouteFor('contingency', ['btech' as RoleKey])).toBe('office')
    expect(claimRouteFor('contingency', ['msc' as RoleKey])).toBe('office')
  })

  it('always answers with a known route for every role key', () => {
    const roles: readonly RoleKey[] = [
      'super_admin',
      'chair',
      'prof',
      'resources_manager',
      'office',
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'btech',
      'msc',
      'postdoc',
      'project_staff',
      'intern',
    ]
    const known: readonly ClaimRoute[] = ['office', 'guide', 'guide_chair']

    for (const role of roles) {
      expect(known, role).toContain(claimRouteFor('contingency', [role]))
    }
  })
})

describe('claimRouteFor — bills', () => {
  it('always sends a bill to the office, whatever the claimant holds', () => {
    const roles: readonly RoleKey[][] = [
      ['prof'],
      ['office'],
      ['phd'],
      ['project_staff'],
      ['postdoc'],
      ['btech' as RoleKey],
      [],
    ]

    for (const held of roles) {
      expect(claimRouteFor('bill', held), held.join(',')).toBe('office')
    }
  })
})

describe('stage helpers', () => {
  it('counts one stage for office and guide, two for the legacy chain', () => {
    expect(stageCount('office')).toBe(1)
    expect(stageCount('guide')).toBe(1)
    expect(stageCount('guide_chair')).toBe(2)
  })

  it('knows which stage closes a claim', () => {
    expect(isFinalStage('office', 1)).toBe(true)
    expect(isFinalStage('office', 2)).toBe(true)
    expect(isFinalStage('guide', 1)).toBe(true)
    expect(isFinalStage('guide', 2)).toBe(true)
    expect(isFinalStage('guide_chair', 1)).toBe(false)
    expect(isFinalStage('guide_chair', 2)).toBe(true)
    expect(isFinalStage('guide_chair', 3)).toBe(true)
  })

  it('labels the route', () => {
    expect(routeLabel('office')).toBe('Office')
    expect(routeLabel('guide')).toBe('Guide')
    expect(routeLabel('guide_chair')).toBe('Guide → Chair')
  })

  it('names the actor at each stage', () => {
    expect(stageLabel('office', 1)).toBe('Office')
    expect(stageLabel('guide', 1)).toBe('Guide')
    expect(stageLabel('guide_chair', 1)).toBe('Guide')
    expect(stageLabel('guide_chair', 2)).toBe('Chair')
    expect(stageLabel('guide_chair', 3)).toBe('Chair')
  })

  it('summarises a one-stage route without a stage number', () => {
    expect(routeSummary('office', 1)).toBe('Office decides')
    expect(routeSummary('guide', 1)).toBe('Guide decides')
  })

  it('summarises the legacy two-stage route with a clamped stage number', () => {
    expect(routeSummary('guide_chair', 1)).toBe('Guide → Chair · stage 1 of 2')
    expect(routeSummary('guide_chair', 2)).toBe('Guide → Chair · stage 2 of 2')
    expect(routeSummary('guide_chair', 3)).toBe('Guide → Chair · stage 2 of 2')
  })

  it('renders the "awaiting" copy used on list rows', () => {
    expect(awaitingLabel('office', 1)).toBe('the office')
    expect(awaitingLabel('guide', 1)).toBe('the guide')
    expect(awaitingLabel('guide_chair', 1)).toBe('the guide')
    expect(awaitingLabel('guide_chair', 2)).toBe('the Chairperson')
  })
})

describe('rolesMayDecideStage', () => {
  it('lets office and super admin decide an office-stage claim', () => {
    expect(rolesMayDecideStage('office', 1, ['office'])).toBe(true)
    expect(rolesMayDecideStage('office', 1, ['super_admin'])).toBe(true)
    expect(rolesMayDecideStage('office', 1, ['chair'])).toBe(false)
    expect(rolesMayDecideStage('office', 1, ['prof'])).toBe(false)
    expect(rolesMayDecideStage('office', 1, ['phd'])).toBe(false)
    expect(rolesMayDecideStage('office', 1, [])).toBe(false)
  })

  it('never decides the guide stage from a role alone', () => {
    for (const roles of [
      ['prof'],
      ['chair'],
      ['office'],
      ['super_admin'],
      ['phd'],
    ] as const) {
      expect(rolesMayDecideStage('guide', 1, [...roles]), roles.join(',')).toBe(false)
      expect(rolesMayDecideStage('guide_chair', 1, [...roles]), roles.join(',')).toBe(
        false,
      )
    }
  })

  it('reserves the chair stage of the legacy chain for chair and super admin', () => {
    expect(rolesMayDecideStage('guide_chair', 2, ['chair'])).toBe(true)
    expect(rolesMayDecideStage('guide_chair', 2, ['super_admin'])).toBe(true)
    expect(rolesMayDecideStage('guide_chair', 2, ['office'])).toBe(false)
    expect(rolesMayDecideStage('guide_chair', 2, ['prof'])).toBe(false)
    expect(rolesMayDecideStage('guide_chair', 2, ['phd'])).toBe(false)
  })
})
