'use client'

import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { Search } from 'lucide-react'
import { orgBranding } from '@/lib/branding'
import { BrandMarks } from './brand-header'
import { NotificationBell } from '@/components/notifications/notification-bell'
import { MobileNav } from './mobile-nav'
import { navLabelForPath, type Role } from './nav-config'
import { OrgSwitcher, type OrgSwitcherOption } from './org-switcher'
import { UserMenu } from './user-menu'

export interface TopbarUser {
  fullName: string
  email: string
  role: Role
  roles?: readonly Role[]
  roleLabel: string
  /** Public URL of the profile photo; absent renders initials. */
  avatarUrl?: string | null
}

export interface TopbarProps {
  user: TopbarUser
  /** Active org code; CQST when omitted. */
  orgCode?: string | null
  /** Active org name, when the session knows it. */
  orgName?: string | null
  /** Every org the person belongs to; the switcher hides when there is one. */
  orgs?: readonly OrgSwitcherOption[]
  /** Session-derived nav gates (0049). */
  studentAssignment?: boolean
  supervision?: boolean
  /** Live org seat flags for seat-only staff navigation. */
  isOrgOffice?: boolean
  isOrgChair?: boolean
  isSuperAdmin?: boolean
  /** Real unread notification count from the database. */
  unreadNotifications?: number
  /** Real unread chat total from the layout; the Chat item refreshes it. */
  unreadChat?: number
  /** Server action for the org switcher. */
  onSetActiveOrg?: (code: string) => Promise<{ ok: boolean; message?: string }>
}

export function Topbar({
  user,
  orgCode,
  orgName,
  orgs,
  studentAssignment,
  supervision,
  isOrgOffice,
  isOrgChair,
  isSuperAdmin,
  unreadNotifications,
  unreadChat,
  onSetActiveOrg,
}: TopbarProps) {
  const pathname = usePathname()
  const title = navLabelForPath(pathname) ?? 'Dashboard'
  const navRoles = user.roles && user.roles.length > 0 ? user.roles : [user.role]
  const org = orgBranding(orgCode)
  const orgLabel = orgName?.trim() || org.shortName

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper">
      <div className="mx-auto flex h-16 w-full max-w-[1240px] items-center gap-1.5 px-3 sm:gap-2 sm:px-5 lg:px-8">
        <MobileNav
          roles={navRoles}
          orgCode={orgCode}
          orgName={orgLabel}
          user={{ fullName: user.fullName, roleLabel: user.roleLabel }}
          studentAssignment={studentAssignment}
          supervision={supervision}
          isOrgOffice={isOrgOffice}
          isOrgChair={isOrgChair}
          isSuperAdmin={isSuperAdmin}
          unreadChat={unreadChat}
        />

        <div className="min-w-0 flex-1">
          {/* The rail is hidden on small screens; the two marks keep the
              institutional identity in the mobile header without a second bar. */}
          <BrandMarks className="mb-0.5 lg:hidden" orgCode={orgCode} />
          <h1 className="truncate font-display text-[17px] leading-tight text-ink">
            {title}
          </h1>
        </div>

        {orgs && onSetActiveOrg ? (
          <OrgSwitcher orgs={orgs} activeCode={orgCode ?? org.code} action={onSetActiveOrg} />
        ) : null}

        <Link
          href="/directory"
          aria-label={`Search the ${orgLabel} directory`}
          title="Search the directory"
          className="hidden items-center gap-2 rounded-xs px-2.5 py-1.5 text-[12px] text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink sm:inline-flex"
        >
          <Search aria-hidden="true" strokeWidth={1.75} className="size-4" />
          <span className="hidden md:inline">Search</span>
        </Link>

        <span aria-hidden="true" className="mx-1 h-6 w-px bg-line" />

        <NotificationBell initialCount={unreadNotifications} />

        <UserMenu
          user={{
            fullName: user.fullName,
            email: user.email,
            roleLabel: user.roleLabel,
            avatarUrl: user.avatarUrl,
          }}
        />
      </div>
    </header>
  )
}
