import {
  BookOpen,
  Bug,
  Building2,
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  DoorOpen,
  FileText,
  FlaskConical,
  FolderKanban,
  GraduationCap,
  KanbanSquare,
  LayoutDashboard,
  Megaphone,
  MessageSquare,
  Package,
  ReceiptIndianRupee,
  Server,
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
  | 'iphd'
  | 'joint_phd'
  | 'mtech'
  | 'mtech_coursework'
  | 'btech'
  | 'msc'
  | 'postdoc'
  | 'project_staff'
  | 'intern'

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
      { href: '/requests', label: 'Office requests', icon: ClipboardList, roles: EVERYONE },
      { href: '/bugs', label: 'Report a bug', icon: Bug, roles: EVERYONE },
      { href: '/progress', label: 'Progress reports', icon: FileText, roles: EVERYONE },
      { href: '/chat', label: 'Chat', icon: MessageSquare, roles: EVERYONE },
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
      { href: '/admin/committees', label: 'Committees', icon: UsersRound, roles: ['super_admin', 'chair', 'office', 'prof'] },
      { href: '/admin/advisees', label: 'Guides', icon: GraduationCap, roles: STAFF },
    ],
  },
  {
    id: 'accounts',
    label: 'Accounts',
    items: [
      { href: '/admin/users', label: 'Accounts', icon: Users, roles: STAFF },
      { href: '/admin/requests', label: 'Office requests', icon: ClipboardList, roles: STAFF },
      { href: '/admin/bugs', label: 'Bug reports', icon: Bug, roles: STAFF },
      { href: '/admin/onboarding', label: 'Onboarding', icon: UserPlus, roles: STAFF },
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
    items: [
      { href: '/guide', label: 'Roles & guide', icon: BookOpen, roles: EVERYONE },
      { href: '/guide/server', label: 'Server & HPC', icon: Server, roles: EVERYONE },
      {
        href: '/guide/server/jupyter',
        label: 'Jupyter notebooks',
        icon: FlaskConical,
        roles: EVERYONE,
      },
    ],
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
