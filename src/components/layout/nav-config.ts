import {
  BookOpen,
  Building2,
  CalendarDays,
  ClipboardCheck,
  DoorOpen,
  FileText,
  FolderKanban,
  GraduationCap,
  LayoutDashboard,
  Megaphone,
  ReceiptIndianRupee,
  ShieldCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react'

export type Role =
  | 'super_admin'
  | 'chair'
  | 'prof'
  | 'office'
  | 'phd'
  | 'mtech'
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
  'office',
  'phd',
  'mtech',
  'project_staff',
]

const STAFF: readonly Role[] = ['super_admin', 'chair', 'office']
const ACADEMIC_STAFF: readonly Role[] = ['super_admin', 'chair', 'prof', 'office']

export const NAV_SECTIONS: readonly NavSection[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: EVERYONE },
      { href: '/leave', label: 'Leave', icon: FileText, roles: EVERYONE },
      { href: '/approvals', label: 'Approvals', icon: ClipboardCheck, roles: STAFF.concat('prof') },
      { href: '/claims', label: 'Bills', icon: ReceiptIndianRupee, roles: EVERYONE },
    ],
  },
  {
    id: 'centre',
    label: 'Centre',
    items: [
      { href: '/calendar', label: 'Calendar', icon: CalendarDays, roles: EVERYONE },
      { href: '/bookings', label: 'Hall booking', icon: DoorOpen, roles: EVERYONE },
      { href: '/meetings', label: 'Meetings', icon: Users, roles: EVERYONE },
      { href: '/announcements', label: 'Announcements', icon: Megaphone, roles: EVERYONE },
      { href: '/directory', label: 'Directory', icon: Building2, roles: EVERYONE },
    ],
  },
  {
    id: 'administration',
    label: 'Administration',
    items: [
      { href: '/projects', label: 'Projects', icon: FolderKanban, roles: ACADEMIC_STAFF },
      { href: '/admin/users', label: 'Accounts', icon: Users, roles: STAFF },
      { href: '/admin/users/new', label: 'New account', icon: UserPlus, roles: STAFF },
      { href: '/admin/advisees', label: 'Advisors', icon: GraduationCap, roles: STAFF },
      { href: '/admin', label: 'Administration', icon: ShieldCheck, roles: STAFF },
    ],
  },
  {
    id: 'reference',
    label: 'Reference',
    items: [{ href: '/guide', label: 'Roles & guide', icon: BookOpen, roles: EVERYONE }],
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
