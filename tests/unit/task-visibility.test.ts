import { describe, expect, it } from 'vitest'

import {
  isPersonalTaskVisibleTo,
  isSharedTask,
  sharedOrOwnedTaskFilter,
} from '@/lib/task-visibility'

/**
 * The board's narrowing rule (audit 08 §19): office, chair and super_admin may
 * select every task in the org, but another person's private todo must not
 * render. Shared work stays visible to staff.
 */

const VIEWER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const GROUP = '33333333-3333-4333-8333-333333333333'
const PROJECT = '44444444-4444-4444-8444-444444444444'

const row = (
  overrides: Partial<{
    group_id: string | null
    project_id: string | null
    created_by: string | null
    assigned_to: string | null
  }> = {},
) => ({
  group_id: null,
  project_id: null,
  created_by: OTHER,
  assigned_to: null,
  ...overrides,
})

describe('isSharedTask', () => {
  it('treats a group task as shared', () => {
    expect(isSharedTask(row({ group_id: GROUP }))).toBe(true)
  })

  it('treats a project task as shared', () => {
    expect(isSharedTask(row({ project_id: PROJECT }))).toBe(true)
  })

  it('treats a task with neither as personal', () => {
    expect(isSharedTask(row())).toBe(false)
  })
})

describe('isPersonalTaskVisibleTo', () => {
  it('shows a shared group task to a viewer who is not on it (RLS decides)', () => {
    expect(isPersonalTaskVisibleTo(row({ group_id: GROUP }), VIEWER)).toBe(true)
  })

  it('shows a shared project task to a viewer who is not on it (RLS decides)', () => {
    expect(isPersonalTaskVisibleTo(row({ project_id: PROJECT }), VIEWER)).toBe(true)
  })

  it('hides another person’s personal task from an office/chair viewer', () => {
    expect(isPersonalTaskVisibleTo(row({ created_by: OTHER }), VIEWER)).toBe(false)
  })

  it('shows the viewer their own personal task', () => {
    expect(isPersonalTaskVisibleTo(row({ created_by: VIEWER }), VIEWER)).toBe(true)
  })

  it('shows a personal task assigned to the viewer by someone else', () => {
    expect(
      isPersonalTaskVisibleTo(row({ created_by: OTHER, assigned_to: VIEWER }), VIEWER),
    ).toBe(true)
  })

  it('never shows a personal row with no author and no assignee', () => {
    expect(isPersonalTaskVisibleTo(row({ created_by: null }), VIEWER)).toBe(false)
  })
})

describe('sharedOrOwnedTaskFilter', () => {
  it('asks for shared rows plus the viewer’s own personal rows', () => {
    expect(sharedOrOwnedTaskFilter(VIEWER)).toBe(
      `group_id.not.is.null,project_id.not.is.null,created_by.eq.${VIEWER},assigned_to.eq.${VIEWER}`,
    )
  })

  it('refuses to interpolate a value that is not a user id', () => {
    expect(() => sharedOrOwnedTaskFilter('')).toThrow()
    expect(() => sharedOrOwnedTaskFilter("' or 1=1")).toThrow()
    expect(() => sharedOrOwnedTaskFilter('*')).toThrow()
  })
})
