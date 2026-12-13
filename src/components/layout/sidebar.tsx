'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { orgBranding } from '@/lib/branding'
import { cn } from '@/lib/utils'
import { navForRoles } from './nav-config'
import { activeNavHref } from './page-titles'

export interface SidebarProps {
  roles: readonly string[]
  /** Show "My MTP & internship" only for a live course-based assignment. */
  studentAssignment?: boolean
  /** Show "Supervision" only when at least one assignment names this person. */
  supervision?: boolean
  /** Live org seat flags for seat-only staff navigation. */
  isOrgOffice?: boolean
  isOrgChair?: boolean
  isSuperAdmin?: boolean
  className?: string
  /** Active org code; CQST when omitted. Labels the nav for assistive tech. */
  orgCode?: string | null
  /** Active org name, when the session knows it. */
  orgName?: string | null
  /** Called after a link activates, so the mobile drawer can close. */
  onNavigate?: () => void
}

export function Sidebar({
  roles,
  studentAssignment,
  supervision,
  isOrgOffice,
  isOrgChair,
  isSuperAdmin,
  className,
  orgCode,
  orgName,
  onNavigate,
}: SidebarProps) {
  const pathname = usePathname()
  const sections = navForRoles(roles, {
    studentAssignment,
    supervision,
    isOrgOffice,
    isOrgChair,
    isSuperAdmin,
  })
  const org = orgBranding(orgCode)
  const orgLabel = orgName?.trim() || org.shortName

  // Only the longest matching href is the current page (audit 08 §13): a plain
  // prefix test marked both /admin and /admin/users on an account page.
  const currentHref = activeNavHref(
    pathname,
    sections.flatMap((section) => section.items.map((item) => item.href)),
  )

  return (
    <nav
      aria-label={`${orgLabel} portal navigation`}
      className={cn('flex flex-col gap-7', className)}
    >
      {sections.map((section) => (
        <div key={section.id}>
          <p className="mb-2 px-3 text-stamp text-ink-300">{section.label}</p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const active = item.href === currentHref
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
