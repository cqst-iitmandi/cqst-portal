import type { ReactNode } from 'react'
import Link from 'next/link'
import { ProfileCard } from '@/components/profile/profile-card'
import { setActiveOrgAction } from '@/server/actions/org'
import { BrandHeader } from './brand-header'
import type { OrgSwitcherOption } from './org-switcher'
import { Sidebar } from './sidebar'
import { Topbar } from './topbar'
import type { Role } from './nav-config'

export interface AppShellUser {
  fullName: string
  email: string
  role: Role
  roles?: readonly Role[]
  roleLabel: string
  /** Public URL of the profile photo; absent renders initials. */
  avatarUrl?: string | null
}

/** IIT Mandi academic year runs 1 August – 31 July (IST). */
function currentAcademicYearLabel(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now)
  const year = Number(parts.find((part) => part.type === 'year')?.value ?? now.getUTCFullYear())
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? now.getUTCMonth() + 1)
  const startYear = month >= 8 ? year : year - 1
  const endShort = String((startYear + 1) % 100).padStart(2, '0')
  return `Academic year ${startYear}–${endShort}`
}

export interface AppShellProps {
  user: AppShellUser
  /**
   * Active org code for the letterhead and nav labels. Without one the chrome
   * shows the neutral wordmark; it never defaults to another tenant.
   */
  orgCode?: string | null
  /** Active org name from `org_units`, when the session knows it. */
  orgName?: string | null
  /** `org_units.logo_path` of the active org; absent renders the wordmark. */
  orgLogoPath?: string | null
  /**
   * Every org the person belongs to. The topbar switcher hides when this has
   * one entry, so the CQST-only build is unchanged.
   */
  orgs?: readonly OrgSwitcherOption[]
  /** Session-derived nav gates (0049). Never a hard-coded role assumption. */
  studentAssignment?: boolean
  supervision?: boolean
  /** Live org seat flags, so a seat-only officer still sees staff navigation. */
  isOrgOffice?: boolean
  isOrgChair?: boolean
  isSuperAdmin?: boolean
  /** Real unread notification count, resolved by the layout. */
  unreadNotifications?: number
  /** Real unread chat total, resolved by the layout; the Chat item refreshes it. */
  unreadChat?: number
  children: ReactNode
}

/**
 * The persistent frame: fixed 256px rail on large screens, sticky topbar, and
 * a single content column. Nav is resolved from the session's role inside the
 * client nav components (icon components cannot cross the RSC boundary as
 * props), so the shell itself stays a Server Component.
 */
export function AppShell({
  user,
  orgCode,
  orgName,
  orgLogoPath,
  orgs,
  studentAssignment,
  supervision,
  isOrgOffice,
  isOrgChair,
  isSuperAdmin,
  unreadNotifications,
  unreadChat,
  children,
}: AppShellProps) {
  const navRoles = user.roles && user.roles.length > 0 ? user.roles : [user.role]
  const academicYear = currentAcademicYearLabel()
  return (
    <div className="min-h-dvh bg-paper">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-xs focus:bg-ink focus:px-3 focus:py-2 focus:text-sm focus:text-paper"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-line bg-surface lg:flex print:hidden">
        <div className="shrink-0 border-b border-line px-3 py-3">
          <BrandHeader
            compact
            orgCode={orgCode}
            orgName={orgName}
            orgLogoPath={orgLogoPath}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-6">
          <Sidebar
            roles={navRoles}
            orgCode={orgCode}
            orgName={orgName}
            studentAssignment={studentAssignment}
            supervision={supervision}
            isOrgOffice={isOrgOffice}
            isOrgChair={isOrgChair}
            isSuperAdmin={isSuperAdmin}
            unreadChat={unreadChat}
          />
        </div>

        <div className="shrink-0 border-t border-line px-2 py-3">
          <ProfileCard
            fullName={user.fullName}
            roleLabel={user.roleLabel}
            avatarUrl={user.avatarUrl}
          />
          <p className="flex items-center gap-2 px-2 pt-2 text-[10px] text-ink-400">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-gold" />
            <span className="truncate">{academicYear}</span>
          </p>
          <Link
            href="/install"
            className="mt-1 block rounded-xs px-2 text-[10px] text-ink-400 transition-colors hover:text-ink"
          >
            Install the app
          </Link>
        </div>
      </aside>

      <div className="lg:pl-64 print:pl-0">
        <div className="print:hidden">
          <Topbar
            user={user}
            orgCode={orgCode}
            orgName={orgName}
            orgs={orgs}
            studentAssignment={studentAssignment}
            supervision={supervision}
            isOrgOffice={isOrgOffice}
            isOrgChair={isOrgChair}
            isSuperAdmin={isSuperAdmin}
            unreadNotifications={unreadNotifications}
            unreadChat={unreadChat}
            onSetActiveOrg={setActiveOrgAction}
          />
        </div>
        <main
          id="main"
          className="mx-auto w-full max-w-[1240px] px-5 py-8 lg:px-8 lg:py-10 print:max-w-none print:p-0"
        >
          {children}
        </main>
      </div>
    </div>
  )
}
