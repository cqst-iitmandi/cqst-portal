'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Bell, ChevronDown, LogOut, User, type LucideIcon } from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { signOutAction } from '@/server/actions/auth'
import { cn } from '@/lib/utils'

export interface UserMenuUser {
  fullName: string
  email: string
  roleLabel: string
  /** Public URL of the profile photo; absent renders initials. */
  avatarUrl?: string | null
}

interface MenuLink {
  href: string
  label: string
  icon: LucideIcon
}

const LINKS: readonly MenuLink[] = [
  { href: '/profile', label: 'Profile', icon: User },
  { href: '/notifications', label: 'Notifications', icon: Bell },
]

export function UserMenu({ user }: { user: UserMenuUser }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return

    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative">
      <button
        id="user-menu-button"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="user-menu"
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-2 rounded-xs px-1.5 py-1 text-left transition-colors duration-150 hover:bg-ink-50"
      >
        <Avatar name={user.fullName} src={user.avatarUrl ?? undefined} size="sm" />
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-36 truncate text-[13px] font-medium leading-tight text-ink">
            {user.fullName}
          </span>
          <span className="block text-[11px] leading-tight text-ink-400">
            {user.roleLabel}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn(
            'size-3.5 text-ink-400 transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      {open ? (
        <div
          id="user-menu"
          role="menu"
          aria-labelledby="user-menu-button"
          className="absolute right-0 top-full z-50 mt-2 w-60 rounded-sm border border-line bg-surface p-1 shadow-lift animate-fade"
        >
          <div className="border-b border-line px-3 py-2.5">
            <p className="truncate text-[13px] font-medium text-ink">
              {user.fullName}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-ink-400">
              {user.email}
            </p>
          </div>

          <div className="py-1">
            {LINKS.map((item) => {
              const Icon = item.icon
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className="flex h-9 items-center gap-2.5 rounded-xs px-3 text-[13px] text-ink-600 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
                >
                  <Icon
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="size-4 text-ink-400"
                  />
                  {item.label}
                </Link>
              )
            })}
          </div>

          <div className="border-t border-line py-1">
            <form action={signOutAction}>
              <button
                type="submit"
                role="menuitem"
                className="flex h-9 w-full items-center gap-2.5 rounded-xs px-3 text-left text-[13px] text-ink-600 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
              >
                <LogOut
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 text-ink-400"
                />
                Sign out
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  )
}
