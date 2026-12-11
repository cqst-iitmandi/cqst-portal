'use client'

import { usePathname } from 'next/navigation'
import { Bell, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { BrandMarks } from './brand-header'
import { MobileNav } from './mobile-nav'
import { navLabelForPath, type Role } from './nav-config'
import { UserMenu } from './user-menu'

export interface TopbarUser {
  fullName: string
  email: string
  role: Role
  roles?: readonly Role[]
  roleLabel: string
}

export function Topbar({ user }: { user: TopbarUser }) {
  const pathname = usePathname()
  const title = navLabelForPath(pathname) ?? 'Dashboard'
  const navRoles = user.roles && user.roles.length > 0 ? user.roles : [user.role]

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper">
      <div className="mx-auto flex h-16 w-full max-w-[1240px] items-center gap-1.5 px-3 sm:gap-2 sm:px-5 lg:px-8">
        <MobileNav
          roles={navRoles}
          user={{ fullName: user.fullName, roleLabel: user.roleLabel }}
        />

        <div className="min-w-0 flex-1">
          {/* The rail is hidden on small screens; the two marks keep the
              institutional identity in the mobile header without a second bar. */}
          <BrandMarks className="mb-0.5 lg:hidden" />
          <h1 className="truncate font-display text-[17px] leading-tight text-ink">
            {title}
          </h1>
        </div>

        <Button
          variant="ghost"
          size="sm"
          aria-label="Search the portal"
          title="Search (Command K)"
          className="hidden gap-2 px-2.5 font-normal text-ink-400 sm:inline-flex"
        >
          <Search aria-hidden="true" strokeWidth={1.75} className="size-4" />
          <span className="hidden text-[12px] md:inline">Search</span>
          <Kbd className="hidden md:inline-flex">⌘K</Kbd>
        </Button>

        <button
          type="button"
          aria-label="Notifications, 3 unread"
          className="relative flex size-9 items-center justify-center rounded-xs text-ink-500 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
        >
          <Bell aria-hidden="true" strokeWidth={1.75} className="size-[18px]" />
          <span
            aria-hidden="true"
            className="absolute right-2 top-2 size-1.5 rounded-full bg-gold"
          />
        </button>

        <span aria-hidden="true" className="mx-1 h-6 w-px bg-line" />

        <UserMenu
          user={{
            fullName: user.fullName,
            email: user.email,
            roleLabel: user.roleLabel,
          }}
        />
      </div>
    </header>
  )
}
