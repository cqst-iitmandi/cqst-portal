import { describe, expect, it } from 'vitest'

import type { RoleKey } from '@/lib/rbac'

import {
  awaitingLabel,
  claimRouteFor,
  isFinalStage,
  isRelationshipStage,
  rolesMayDecideStage,
  routeLabel,
  stageCount,
  stageLabel,
  type ClaimRoute,
} from '@/components/claims/routing'

/**
 * Authority routing after 0046.
 *
 *   bill                -> office (1 stage)
 *   prof / office       -> office (1 stage)
 *   project_staff       -> guide (1 stage, decided by the project PI)
 *   department scholar  -> guide_chair (2 stages: primary guide recommends, chair is final)
 *
 * A `project_staff` claimant never reaches a chair stage, and a Co-guide never
 * decides the guide stage.
 */

const DEPARTMENT_SCHOLARS: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
]

describe('claimRouteFor — project members are a single PI stage', () => {
  it('routes project staff to one stage with no chair step', () => {
    const route = claimRouteFor('contingency', ['project_staff'])
    expect(route).toBe('guide')
    expect(stageCount(route)).toBe(1)
    expect(isFinalStage(route, 1)).toBe(true)
    expect(isFinalStage(route, 2)).toBe(true)
  })

  it('keeps the single PI stage for other non-scholar roles, and the office for an office holder', () => {
    expect(claimRouteFor('contingency', ['project_staff', 'resources_manager'])).toBe('guide')
    expect(claimRouteFor('contingency', ['project_staff', 'office'])).toBe('office')
  })

  it('lets a department-scholar role win over project funding', () => {
    for (const role of DEPARTMENT_SCHOLARS) {
      expect(claimRouteFor('contingency', ['project_staff', role]), role).toBe('guide_chair')
    }
  })
})

describe('claimRouteFor — department scholars keep guide then chair', () => {
  it('routes every department scholar to two stages', () => {
    for (const role of DEPARTMENT_SCHOLARS) {
      const route = claimRouteFor('contingency', [role])
      expect(route, role).toBe('guide_chair')
      expect(stageCount(route), role).toBe(2)
      expect(isFinalStage(route, 1), role).toBe(false)
      expect(isFinalStage(route, 2), role).toBe(true)
    }
  })

  it('routes faculty and office claims to the office', () => {
    expect(claimRouteFor('contingency', ['prof'])).toBe('office')
    expect(claimRouteFor('contingency', ['office'])).toBe('office')
    expect(claimRouteFor('contingency', ['prof', 'phd'])).toBe('office')
  })

  it('always answers with a known route and a sane stage count', () => {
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
      const route = claimRouteFor('contingency', [role])
      expect(known, role).toContain(route)
      expect(stageCount(route), role).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('claimRouteFor — bills always go to the office', () => {
  it('is office-only whatever the claimant holds', () => {
    for (const held of [
      ['prof'],
      ['office'],
      ['phd'],
      ['project_staff'],
      ['postdoc'],
      [],
    ] as readonly RoleKey[][]) {
      expect(claimRouteFor('bill', held), held.join(',')).toBe('office')
    }
  })
})

describe('relationship stages', () => {
  it('is a relationship stage at stage 1 of both supervised routes', () => {
    expect(isRelationshipStage('guide', 1)).toBe(true)
    expect(isRelationshipStage('guide_chair', 1)).toBe(true)
    expect(isRelationshipStage('guide_chair', 2)).toBe(false)
    expect(isRelationshipStage('office', 1)).toBe(false)
  })

  it('never decides a relationship stage from a role alone', () => {
    for (const roles of [
      ['prof'],
      ['chair'],
      ['office'],
      ['super_admin'],
      ['phd'],
    ] as const) {
      expect(rolesMayDecideStage('guide', 1, [...roles]), roles.join(',')).toBe(false)
      expect(rolesMayDecideStage('guide_chair', 1, [...roles]), roles.join(',')).toBe(false)
    }
  })

  it('reserves the chair stage for the chair', () => {
    expect(rolesMayDecideStage('guide_chair', 2, ['chair'])).toBe(true)
    expect(rolesMayDecideStage('guide_chair', 2, ['office'])).toBe(false)
    expect(rolesMayDecideStage('guide_chair', 2, ['prof'])).toBe(false)
  })

  it('labels the project stage without inventing a new route', () => {
    expect(routeLabel('guide')).toBe('Guide')
    expect(stageLabel('guide', 1)).toBe('Guide')
    expect(awaitingLabel('guide', 1)).toBe('the guide')
    expect(awaitingLabel('guide_chair', 2)).toBe('the Chairperson')
  })
})
