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

import { canAccessPath } from '@/lib/access'
import { isCqstOrg } from '@/lib/org-features'
import type { RoleKey } from '@/lib/rbac'
import { pageTitleForPath } from './page-titles'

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
  /**
   * A second gate for an item that is only useful while the person has an
   * assignment (0049). `roles` alone would give every professor an empty
   * supervision page; the shell resolves the flag from the session.
   */
  when?: NavCondition
  /**
   * A live count the shell renders on the item (0078 §7). The value comes from
   * the layout and is refreshed client-side by the item's own component, never
   * from this config.
   */
  badge?: NavBadge
}

/** Badge slots the sidebar knows how to render. */
export type NavBadge = 'chat-unread'

/** Session facts the shell resolves once and passes to the nav. */
export type NavCondition = 'student-assignment' | 'supervision' | 'cqst-server'

export interface NavFlags {
  /** A live MTP or internship for the signed-in course-based student. */
  studentAssignment?: boolean
  /** At least one MTP/internship row names the signed-in person as guide/supervisor. */
  supervision?: boolean
  /** Live org seat flags, so a seat-only officer still sees the staff links. */
  isOrgOffice?: boolean
  isOrgChair?: boolean
  isSuperAdmin?: boolean
  /**
   * Active org code. Only the CQST branch shows the Server & HPC guide: it
   * documents one tenant's machine, addresses and fair-use limits.
   */
  orgCode?: string | null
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
    id: 'home',
    label: 'Home',
    items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: EVERYONE },
    ],
  },
  {
    id: 'academic',
    label: 'Academic',
    items: [
      { href: '/leave', label: 'Leave', icon: FileText, roles: EVERYONE },
      {
        href: '/approvals',
        label: 'Approvals',
        icon: ClipboardCheck,
        roles: ['super_admin', 'chair', 'prof', 'office'],
      },
      { href: '/claims', label: 'Bills', icon: ReceiptIndianRupee, roles: EVERYONE },
      { href: '/progress', label: 'Progress reports', icon: FileText, roles: EVERYONE },
      {
        href: '/assignment',
        label: 'My MTP & internship',
        icon: GraduationCap,
        roles: ['btech', 'msc', 'intern'],
        when: 'student-assignment',
      },
    ],
  },
  {
    id: 'collaborate',
    label: 'Collaborate',
    items: [
      { href: '/chat', label: 'Chat', icon: MessageSquare, roles: EVERYONE, badge: 'chat-unread' },
      { href: '/announcements', label: 'Announcements', icon: Megaphone, roles: EVERYONE },
      { href: '/directory', label: 'Directory', icon: Building2, roles: EVERYONE },
      { href: '/tasks', label: 'Tasks & Kanban', icon: KanbanSquare, roles: EVERYONE },
    ],
  },
  {
    id: 'schedule',
    label: 'Schedule',
    items: [
      { href: '/calendar', label: 'Calendar', icon: CalendarDays, roles: EVERYONE },
      { href: '/calendar/academic', label: 'Academic calendar', icon: CalendarDays, roles: EVERYONE },
      { href: '/bookings', label: 'Hall booking', icon: DoorOpen, roles: EVERYONE },
      { href: '/meetings', label: 'Meetings', icon: Users, roles: EVERYONE },
    ],
  },
  {
    id: 'research',
    label: 'Research',
    items: [
      { href: '/projects', label: 'Projects', icon: FolderKanban, roles: ACADEMIC_STAFF },
      {
        href: '/supervision',
        label: 'Supervision',
        icon: UsersRound,
        roles: ['super_admin', 'chair', 'prof', 'office'],
        when: 'supervision',
      },
      { href: '/admin/groups', label: 'Research groups', icon: UsersRound, roles: ACADEMIC_STAFF },
      { href: '/admin/committees', label: 'Committees', icon: UsersRound, roles: ['super_admin', 'chair', 'office', 'prof'] },
      { href: '/admin/advisees', label: 'Guides', icon: GraduationCap, roles: STAFF },
    ],
  },
  {
    id: 'services',
    label: 'Services',
    items: [
      { href: '/resources', label: 'Resources', icon: Package, roles: EVERYONE },
      { href: '/compute', label: 'Compute jobs', icon: Cpu, roles: EVERYONE },
      { href: '/requests', label: 'Office requests', icon: ClipboardList, roles: EVERYONE },
      { href: '/tickets', label: 'Tickets', icon: Ticket, roles: EVERYONE },
      { href: '/bugs', label: 'Report a bug', icon: Bug, roles: EVERYONE },
    ],
  },
  {
    id: 'admin',
    label: 'Administration',
    items: [
      { href: '/admin/users', label: 'Accounts', icon: Users, roles: STAFF },
      { href: '/admin/users/new', label: 'New account', icon: UserPlus, roles: STAFF },
      { href: '/admin/students', label: 'Student access', icon: GraduationCap, roles: STAFF },
      { href: '/admin/onboarding', label: 'Onboarding', icon: UserPlus, roles: STAFF },
      { href: '/admin/org', label: 'Seats & organisation', icon: Building2, roles: STAFF },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { href: '/admin/operations', label: 'Operations', icon: ClipboardCheck, roles: STAFF },
      { href: '/admin/requests', label: 'Request queue', icon: ClipboardList, roles: STAFF },
      { href: '/admin/bugs', label: 'Bug reports', icon: Bug, roles: STAFF },
      { href: '/admin/audit', label: 'Audit log', icon: ShieldCheck, roles: STAFF },
    ],
  },
  {
    id: 'platform',
    label: 'Platform',
    items: [
      { href: '/admin', label: 'Admin overview', icon: ShieldCheck, roles: ['super_admin'] },
      {
        href: '/admin/platform',
        label: 'Platform console',
        icon: Building2,
        roles: ['super_admin'],
      },
    ],
  },
  {
    id: 'help',
    label: 'Help & guides',
    // Two entry points only: the guide index and the server guide. Every
    // server sub-page (Jupyter included) is reached from `/guide/server`
    // instead of competing with it in the rail (audit: duplicate guides).
    items: [
      { href: '/guide', label: 'Roles & guide', icon: BookOpen, roles: EVERYONE },
      {
        href: '/guide/server',
        label: 'Server & HPC',
        icon: Server,
        roles: EVERYONE,
        when: 'cqst-server',
      },
    ],
  },
]

export function navForRoles(
  roles: readonly string[],
  flags: NavFlags = {},
): NavSection[] {
  const held = new Set(roles)
  const holds = (role: Role) =>
    held.has(role) ||
    (role === 'office' && flags.isOrgOffice === true) ||
    (role === 'chair' && flags.isOrgChair === true) ||
    (role === 'super_admin' && flags.isSuperAdmin === true)
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) =>
        item.roles.some(holds) &&
        navConditionMet(item.when, flags) &&
        // The route table is the authority. This closes the gaps where an item
        // listed a role the route deliberately excludes (for example the
        // platform super-admin on Projects or Committees).
        canAccessPath(roles as readonly RoleKey[], item.href, {
          isSuperAdmin: flags.isSuperAdmin,
          isOrgOffice: flags.isOrgOffice,
          isOrgChair: flags.isOrgChair,
        }),
    ),
  })).filter((section) => section.items.length > 0)
}

function navConditionMet(
  condition: NavCondition | undefined,
  flags: NavFlags,
): boolean {
  if (condition === undefined) return true
  if (condition === 'student-assignment') return flags.studentAssignment === true
  if (condition === 'cqst-server') return isCqstOrg(flags.orgCode)
  return flags.supervision === true
}

/**
 * The heading for a route.
 *
 * Nav entries win for their own paths, but a deeper page rule wins over a
 * shallower nav entry: `/claims/new` is "Submit a claim", not "Bills", and
 * `/admin/users/123` is "Account", not "Accounts". Without this fallback every
 * secondary page was titled "Dashboard" (audit 08 §12).
 */
export function navLabelForPath(pathname: string): string | undefined {
  let match: NavItem | undefined
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
        if (!match || item.href.length > match.href.length) match = item
      }
    }
  }

  const navDepth = match ? match.href.split('/').filter(Boolean).length : 0
  const page = pageTitleForPath(pathname)
  if (page && page.depth > navDepth) return page.label
  return match?.label ?? page?.label
}
