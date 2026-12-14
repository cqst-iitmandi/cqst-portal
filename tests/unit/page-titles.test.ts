import { describe, expect, it } from 'vitest'

import { NAV_SECTIONS, navLabelForPath } from '@/components/layout/nav-config'
import { activeNavHref, pageTitleForPath } from '@/components/layout/page-titles'

const NAV_HREFS = NAV_SECTIONS.flatMap((section) =>
  section.items.map((item) => item.href),
)

describe('pageTitleForPath', () => {
  it('names the routes that used to fall back to "Dashboard"', () => {
    expect(pageTitleForPath('/notifications')?.label).toBe('Notifications')
    expect(pageTitleForPath('/settings')?.label).toBe('Settings')
    expect(pageTitleForPath('/profile')?.label).toBe('Profile')
    expect(pageTitleForPath('/install')?.label).toBe('Install the app')
    expect(pageTitleForPath('/claims/new')?.label).toBe('Submit a claim')
    expect(pageTitleForPath('/leave/new')?.label).toBe('New leave request')
    expect(pageTitleForPath('/meetings/8f1c0b6e')?.label).toBe('Meeting')
    expect(pageTitleForPath('/meetings/8f1c0b6e/edit')?.label).toBe('Edit meeting')
    expect(pageTitleForPath('/tickets/8f1c0b6e')?.label).toBe('Ticket')
    expect(pageTitleForPath('/calendar/annual-day')?.label).toBe('Event')
    expect(pageTitleForPath('/announcements/8f1c0b6e')?.label).toBe('Announcement')
    expect(pageTitleForPath('/projects/CQST-01')?.label).toBe('Project')
    expect(pageTitleForPath('/admin/onboarding/8f1c0b6e')?.label).toBe('Application')
  })

  it('prefers the deeper rule on nested detail routes', () => {
    expect(pageTitleForPath('/leave/abc/record')?.label).toBe('Leave record')
    expect(pageTitleForPath('/calendar/annual-day/edit')?.label).toBe('Edit event')
    expect(pageTitleForPath('/guide/server/files')?.label).toBe('Files and backups')
    // Jupyter left the rail but keeps its own heading (guide audit: one index).
    expect(pageTitleForPath('/guide/server/jupyter')?.label).toBe('Jupyter notebooks')
  })

  it('returns nothing for a route no rule describes', () => {
    expect(pageTitleForPath('/nowhere/at/all')).toBeUndefined()
  })
})

describe('navLabelForPath', () => {
  const APP_ROUTES = [
    '/admin',
    '/admin/advisees',
    '/admin/audit',
    '/admin/bugs',
    '/admin/committees',
    '/admin/committees/scholar',
    '/admin/groups',
    '/admin/groups/group',
    '/admin/onboarding',
    '/admin/onboarding/application',
    '/admin/operations',
    '/admin/org',
    '/admin/platform',
    '/admin/requests',
    '/admin/rooms',
    '/admin/settings',
    '/admin/students',
    '/admin/users',
    '/admin/users/new',
    '/admin/users/account',
    '/announcements',
    '/announcements/new',
    '/announcements/one',
    '/approvals',
    '/assignment',
    '/bookings',
    '/bookings/new',
    '/bookings/one',
    '/bugs',
    '/bugs/one',
    '/calendar',
    '/calendar/academic',
    '/calendar/new',
    '/calendar/new/event',
    '/calendar/annual-day',
    '/calendar/annual-day/edit',
    '/chat',
    '/claims',
    '/claims/new',
    '/claims/one',
    '/compute',
    '/dashboard',
    '/directory',
    '/guide',
    '/guide/server',
    '/guide/server/files',
    '/guide/server/gpu',
    '/guide/server/jupyter',
    '/guide/server/rules',
    '/guide/server/rustdesk',
    '/guide/server/specs',
    '/guide/server/ssh',
    '/guide/server/tmux',
    '/guide/server/troubleshooting',
    '/guide/server/vscode',
    '/leave',
    '/leave/new',
    '/leave/CQST-LV-2026-0042',
    '/leave/CQST-LV-2026-0042/record',
    '/meetings',
    '/meetings/new',
    '/meetings/one',
    '/notifications',
    '/profile',
    '/progress',
    '/projects',
    '/projects/new',
    '/projects/CQST-01',
    '/requests',
    '/requests/one',
    '/resources',
    '/settings',
    '/supervision',
    '/tasks',
    '/tickets',
    '/tickets/one',
  ] as const

  it('keeps nav labels for nav routes', () => {
    expect(navLabelForPath('/dashboard')).toBe('Dashboard')
    expect(navLabelForPath('/claims')).toBe('Bills')
    expect(navLabelForPath('/admin/users')).toBe('Accounts')
    expect(navLabelForPath('/admin/groups')).toBe('Research groups')
  })

  it('uses a deeper page title instead of the parent nav label', () => {
    expect(navLabelForPath('/claims/new')).toBe('Submit a claim')
    expect(navLabelForPath('/admin/groups/abc')).toBe('Research group')
    expect(navLabelForPath('/admin/users/abc')).toBe('Account')
    expect(navLabelForPath('/guide/server/jupyter')).toBe('Jupyter notebooks')
  })

  it('names every secondary page instead of "Dashboard"', () => {
    for (const path of [
      '/notifications',
      '/settings',
      '/profile',
      '/install',
      '/leave/new',
      '/meetings/new',
      '/tickets/abc',
      '/calendar/annual-day',
      '/announcements/abc',
      '/projects/abc',
    ]) {
      expect(navLabelForPath(path), path).toBeTruthy()
      expect(navLabelForPath(path), path).not.toBe('Dashboard')
    }
  })

  it('uses "Request queue" for the admin office-request list', () => {
    expect(navLabelForPath('/admin/requests')).toBe('Request queue')
  })

  it('never titles an app route "Dashboard" except the dashboard itself', () => {
    for (const path of APP_ROUTES) {
      const label = navLabelForPath(path)
      expect(label, path).toBeTruthy()
      if (path !== '/dashboard') expect(label, path).not.toBe('Dashboard')
    }
  })
})

describe('NAV_SECTIONS', () => {
  it('gives every destination a distinct label', () => {
    const labels = NAV_SECTIONS.flatMap((section) =>
      section.items.map((item) => item.label),
    )
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('gives every destination a distinct href', () => {
    expect(new Set(NAV_HREFS).size).toBe(NAV_HREFS.length)
  })
})

describe('activeNavHref', () => {
  it('marks only the longest match on an account page', () => {
    expect(activeNavHref('/admin/users', NAV_HREFS)).toBe('/admin/users')
    expect(activeNavHref('/admin/users/new', NAV_HREFS)).toBe('/admin/users/new')
    expect(activeNavHref('/admin', NAV_HREFS)).toBe('/admin')
  })

  it('separates the calendar from the academic calendar', () => {
    expect(activeNavHref('/calendar', NAV_HREFS)).toBe('/calendar')
    expect(activeNavHref('/calendar/academic', NAV_HREFS)).toBe('/calendar/academic')
  })

  it('keeps a detail route under its list entry', () => {
    expect(activeNavHref('/leave/CQST-LV-2026-0042', NAV_HREFS)).toBe('/leave')
    expect(activeNavHref('/chat/some-channel', NAV_HREFS)).toBe('/chat')
  })

  it('marks nothing on a route outside the rail', () => {
    expect(activeNavHref('/notifications', NAV_HREFS)).toBeUndefined()
    expect(activeNavHref('/', NAV_HREFS)).toBeUndefined()
  })
})
