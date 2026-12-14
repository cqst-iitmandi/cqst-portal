import { describe, expect, it } from 'vitest'

import { canAccessPath } from '@/lib/access'
import { NAV_SECTIONS, navForRoles, type Role } from '@/components/layout/nav-config'

/**
 * The sidebar is the only map of the portal. These tests pin the grouping and
 * ordering so a new link cannot quietly rebuild the 14-item "Centre" list the
 * rewrite replaced (2026-12-14).
 */
describe('navigation grouping', () => {
  it('keeps the task-based section order', () => {
    expect(NAV_SECTIONS.map((section) => section.id)).toEqual([
      'home',
      'academic',
      'collaborate',
      'schedule',
      'research',
      'services',
      'admin',
      'operations',
      'platform',
      'help',
    ])
  })

  it('keeps every group small enough to scan', () => {
    for (const section of NAV_SECTIONS) {
      expect(section.items.length, `${section.label} is too long`).toBeLessThanOrEqual(6)
    }
  })

  it('has one entry per href and no duplicate labels within a group', () => {
    const hrefs = NAV_SECTIONS.flatMap((section) =>
      section.items.map((item) => item.href),
    )
    expect(new Set(hrefs).size).toBe(hrefs.length)

    for (const section of NAV_SECTIONS) {
      const labels = section.items.map((item) => item.label)
      expect(new Set(labels).size, `${section.label} repeats a label`).toBe(labels.length)
    }
  })

  it('orders the groups by what a person opens first', () => {
    const academic = NAV_SECTIONS.find((section) => section.id === 'academic')
    expect(academic?.items.slice(0, 3).map((item) => item.label)).toEqual([
      'Leave',
      'Approvals',
      'Bills',
    ])

    const collaborate = NAV_SECTIONS.find((section) => section.id === 'collaborate')
    expect(collaborate?.items[0]?.label).toBe('Chat')
    expect(collaborate?.items.at(-1)?.label).toBe('Tasks & Kanban')

    const services = NAV_SECTIONS.find((section) => section.id === 'services')
    expect(services?.items[0]?.label).toBe('Resources')
  })

  it('shows a scholar the academic, collaboration and service groups only', () => {
    const ids = navForRoles(['phd']).map((section) => section.id)
    expect(ids).toEqual([
      'home',
      'academic',
      'collaborate',
      'schedule',
      'services',
      'help',
    ])
  })

  it('shows staff the administration and operations groups', () => {
    const ids = navForRoles(['office', 'prof']).map((section) => section.id)
    expect(ids).toContain('admin')
    expect(ids).toContain('operations')
    expect(ids).not.toContain('platform')
  })

  it('reserves the platform group for the super-admin', () => {
    expect(navForRoles(['super_admin']).map((section) => section.id)).toContain(
      'platform',
    )
    expect(navForRoles(['chair']).map((section) => section.id)).not.toContain('platform')
  })

  it('lets a seat-only office holder see the staff groups', () => {
    const ids = navForRoles([], { isOrgOffice: true }).map((section) => section.id)
    expect(ids).toContain('admin')
    expect(ids).toContain('operations')
  })

  it('hides the assignment link until the student has a live placement', () => {
    const without = navForRoles(['btech']).flatMap((section) => section.items)
    expect(without.some((item) => item.href === '/assignment')).toBe(false)

    const withAssignment = navForRoles(['btech'], { studentAssignment: true }).flatMap(
      (section) => section.items,
    )
    expect(withAssignment.some((item) => item.href === '/assignment')).toBe(true)
  })

  it('gives Help & guides exactly two entry points', () => {
    const help = NAV_SECTIONS.find((section) => section.id === 'help')
    expect(help?.items.map((item) => item.href)).toEqual(['/guide', '/guide/server'])

    // Server sub-pages are reached from `/guide/server`, never from the rail.
    expect(navForRoles(['phd']).flatMap((section) => section.items)).not.toContainEqual(
      expect.objectContaining({ href: '/guide/server/jupyter' }),
    )
  })

  it('never shows a link the route access table denies', () => {
    const roles: Role[] = [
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

    for (const role of roles) {
      const visible = navForRoles([role]).flatMap((section) => section.items)
      for (const item of visible) {
        expect(
          canAccessPath([role], item.href, {
            isSuperAdmin: role === 'super_admin',
          }),
          `${role} sees ${item.href} but cannot open it`,
        ).toBe(true)
      }
    }
  })
})
