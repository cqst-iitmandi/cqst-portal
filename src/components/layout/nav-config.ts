import {
  BookOpen,
  ClipboardCheck,
  FileText,
  LayoutDashboard,
  ReceiptIndianRupee,
  type LucideIcon,
} from 'lucide-react'

export type Role =
  | 'super_admin'
  | 'chair'
  | 'prof'
  | 'phd'
  | 'office'
  | 'project_staff'

export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
  roles: readonly Role[]
}

export interface NavSection {
  id: string
  label: string
  items: readonly NavItem[]
}

const EVERYONE: readonly Role[] = [
  'super_admin',
  'chair',
  'prof',
  'phd',
  'office',
  'project_staff',
]

/**
 * Only routes that exist are listed. A navigation item that 404s is worse than
 * one that is absent, and the guide explains what is coming.
 */
export const NAV_SECTIONS: readonly NavSection[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      {
        href: '/dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        roles: EVERYONE,
      },
      {
        href: '/leave',
        label: 'Leave',
        icon: FileText,
        roles: EVERYONE,
      },
      {
        href: '/approvals',
        label: 'Approvals',
        icon: ClipboardCheck,
        roles: ['super_admin', 'chair', 'prof', 'office'],
      },
      {
        href: '/claims',
        label: 'Bills',
        icon: ReceiptIndianRupee,
        roles: EVERYONE,
      },
    ],
  },
  {
    id: 'reference',
    label: 'Reference',
    items: [
      {
        href: '/guide',
        label: 'Roles & guide',
        icon: BookOpen,
        roles: EVERYONE,
      },
    ],
  },
]

/** Sections filtered to the roles a session actually holds, empty sections dropped. */
export function navForRoles(roles: readonly string[]): NavSection[] {
  const held = new Set(roles)
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) =>
      item.roles.some((role) => held.has(role)),
    ),
  })).filter((section) => section.items.length > 0)
}

/** Longest matching nav href for the current pathname, used by the topbar. */
export function navLabelForPath(pathname: string): string | undefined {
  let match: NavItem | undefined
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
        if (!match || item.href.length > match.href.length) match = item
      }
    }
  }
  return match?.label
}
