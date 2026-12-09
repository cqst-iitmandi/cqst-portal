import {
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  DoorOpen,
  FileText,
  FolderKanban,
  LayoutDashboard,
  Megaphone,
  ReceiptIndianRupee,
  ShieldCheck,
  Users,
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
    ],
  },
  {
    id: 'centre',
    label: 'Centre',
    items: [
      {
        href: '/calendar',
        label: 'Calendar',
        icon: CalendarDays,
        roles: EVERYONE,
      },
      {
        href: '/bookings',
        label: 'Hall booking',
        icon: DoorOpen,
        roles: EVERYONE,
      },
      {
        href: '/meetings',
        label: 'Meetings',
        icon: CalendarClock,
        roles: EVERYONE,
      },
      {
        href: '/claims',
        label: 'Bills',
        icon: ReceiptIndianRupee,
        roles: EVERYONE,
      },
      {
        href: '/announcements',
        label: 'Announcements',
        icon: Megaphone,
        roles: EVERYONE,
      },
      {
        href: '/directory',
        label: 'Directory',
        icon: Users,
        roles: EVERYONE,
      },
    ],
  },
  {
    id: 'administration',
    label: 'Administration',
    items: [
      {
        href: '/projects',
        label: 'Projects',
        icon: FolderKanban,
        roles: ['super_admin', 'chair', 'prof', 'office'],
      },
      {
        href: '/admin',
        label: 'Administration',
        icon: ShieldCheck,
        roles: ['super_admin', 'chair', 'office'],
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
