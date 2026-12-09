'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import { navForRoles } from './nav-config'

export interface SidebarProps {
  roles: readonly string[]
  className?: string
  /** Called after a link activates, so the mobile drawer can close. */
  onNavigate?: () => void
}

export function Sidebar({ roles, className, onNavigate }: SidebarProps) {
  const pathname = usePathname()
  const sections = navForRoles(roles)

  return (
    <nav aria-label="Main" className={cn('flex flex-col gap-7', className)}>
      {sections.map((section) => (
        <div key={section.id}>
          <p className="mb-2 px-3 text-stamp text-ink-300">{section.label}</p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.href}/`)
              const Icon = item.icon

              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative flex h-9 items-center gap-3 rounded-xs px-3 text-sm transition-colors duration-150',
                      active
                        ? 'bg-ink-50 font-medium text-ink'
                        : 'text-ink-500 hover:bg-ink-50/70 hover:text-ink',
                    )}
                  >
                    {active ? (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-1 left-0 w-0.5 bg-gold"
                      />
                    ) : null}
                    <Icon
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className={cn(
                        'size-4 shrink-0',
                        active ? 'text-ink' : 'text-ink-400',
                      )}
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </nav>
  )
}
