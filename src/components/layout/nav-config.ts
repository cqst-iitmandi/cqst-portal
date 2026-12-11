import {
  BookOpen,
  Building2,
  CalendarDays,
  ClipboardCheck,
  Cpu,
  DoorOpen,
  FileText,
  FolderKanban,
  GraduationCap,
  KanbanSquare,
  LayoutDashboard,
  Megaphone,
  MessageSquare,
  Package,
  ReceiptIndianRupee,
  ShieldCheck,
  Ticket,
  UserPlus,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'

export type Role =
  | 'super_admin'
  | 'chair'
  | 'prof'
  | 'resources_manager'
  | 'office'
  | 'phd'
  | 'mtech'
  | 'postdoc'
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
  'resources_manager',
  'office',
  'phd',
  'mtech',
  'postdoc',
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
      { href: '/approvals', label: 'Approvals', icon: ClipboardCheck, roles: ['super_admin', 'chair', 'prof', 'office'] },
      { href: '/claims', label: 'Bills', icon: ReceiptIndianRupee, roles: EVERYONE },
    ],
  },
  {
    id: 'centre',
    label: 'Centre',
    items: [
      { href: '/calendar', label: 'Calendar', icon: CalendarDays, roles: EVERYONE },
      { href: '/calendar/academic', label: 'Academic calendar', icon: CalendarDays, roles: EVERYONE },
      { href: '/bookings', label: 'Hall booking', icon: DoorOpen, roles: EVERYONE },
      { href: '/meetings', label: 'Meetings', icon: Users, roles: EVERYONE },
      { href: '/tasks', label: 'Tasks & Kanban', icon: KanbanSquare, roles: EVERYONE },
      { href: '/chat', label: 'Chat & WhatsApp', icon: MessageSquare, roles: EVERYONE },
      { href: '/resources', label: 'Resources', icon: Package, roles: EVERYONE },
      { href: '/compute', label: 'Compute jobs', icon: Cpu, roles: EVERYONE },
      { href: '/tickets', label: 'Tickets', icon: Ticket, roles: EVERYONE },
      { href: '/announcements', label: 'Announcements', icon: Megaphone, roles: EVERYONE },
      { href: '/directory', label: 'Directory', icon: Building2, roles: EVERYONE },
    ],
  },
  {
    id: 'research',
    label: 'Research',
    items: [
      { href: '/projects', label: 'Projects', icon: FolderKanban, roles: ACADEMIC_STAFF },
      { href: '/admin/groups', label: 'Research groups', icon: UsersRound, roles: ACADEMIC_STAFF },
      { href: '/admin/advisees', label: 'Guides', icon: GraduationCap, roles: STAFF },
    ],
  },
  {
    id: 'accounts',
    label: 'Accounts',
    items: [
      { href: '/admin/users', label: 'Accounts', icon: Users, roles: STAFF },
      { href: '/admin/users/new', label: 'New account', icon: UserPlus, roles: STAFF },
    ],
  },
  {
    id: 'system',
    label: 'System',
    items: [{ href: '/admin', label: 'Administration', icon: ShieldCheck, roles: ['super_admin'] }],
  },
  {
    id: 'reference',
    label: 'Reference',
    items: [{ href: '/guide', label: 'Roles & guide', icon: BookOpen, roles: EVERYONE }],
  },
]

export function navForRoles(roles: readonly string[]): NavSection[] {
  const held = new Set(roles)
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => item.roles.some((role) => held.has(role))),
  })).filter((section) => section.items.length > 0)
}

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
