'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronDown } from 'lucide-react'
import { orgBranding } from '@/lib/branding'
import { cn } from '@/lib/utils'
import { ChatNavBadge } from './chat-nav-badge'
import { navForRoles } from './nav-config'
import { activeNavHref } from './page-titles'

/** Remembers which groups a person folded away, per browser. */
const NAV_COLLAPSED_KEY = 'cqst.nav.collapsed.v1'

function readCollapsedSections(): Set<string> {
  try {
    const raw = window.localStorage.getItem(NAV_COLLAPSED_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string')
        : [],
    )
  } catch {
    return new Set()
  }
}

function persistCollapsedSections(collapsed: Set<string>): void {
  try {
    window.localStorage.setItem(NAV_COLLAPSED_KEY, JSON.stringify([...collapsed]))
  } catch {
    // A blocked storage API must not break navigation.
  }
}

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
  /** Real unread chat total from the layout; the Chat item owns its refresh. */
  unreadChat?: number
  className?: string
  /** Active org code; the neutral wordmark when omitted. Labels the nav for assistive tech. */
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
  unreadChat,
  className,
  orgCode,
  orgName,
  onNavigate,
}: SidebarProps) {
  const pathname = usePathname()
  const sections = useMemo(
    () =>
      navForRoles(roles, {
        studentAssignment,
        supervision,
        isOrgOffice,
        isOrgChair,
        isSuperAdmin,
        orgCode,
      }),
    [roles, studentAssignment, supervision, isOrgOffice, isOrgChair, isSuperAdmin, orgCode],
  )
  const org = orgBranding(orgCode)
  const orgLabel = orgName?.trim() || org.shortName

  // Only the longest matching href is the current page (audit 08 §13): a plain
  // prefix test marked both /admin and /admin/users on an account page.
  const currentHref = activeNavHref(
    pathname,
    sections.flatMap((section) => section.items.map((item) => item.href)),
  )

  const activeSectionId = useMemo(
    () =>
      sections.find((section) => section.items.some((item) => item.href === currentHref))
        ?.id ?? null,
    [sections, currentHref],
  )

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const loadedRef = useRef(false)

  // Read the stored folds once, after hydration (never during SSR).
  useEffect(() => {
    if (loadedRef.current) return
    loadedRef.current = true
    const stored = readCollapsedSections()
    // The page a person is on is always visible, even if it was folded earlier.
    if (activeSectionId) stored.delete(activeSectionId)
    setCollapsed(stored)
  }, [activeSectionId])

  // Navigating into a folded group opens it; a manual fold afterwards sticks.
  useEffect(() => {
    if (!loadedRef.current || !activeSectionId) return
    setCollapsed((previous) => {
      if (!previous.has(activeSectionId)) return previous
      const next = new Set(previous)
      next.delete(activeSectionId)
      persistCollapsedSections(next)
      return next
    })
  }, [activeSectionId])

  function toggleSection(sectionId: string): void {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(sectionId)) next.delete(sectionId)
      else next.add(sectionId)
      persistCollapsedSections(next)
      return next
    })
  }

  return (
    <nav
      aria-label={`${orgLabel} portal navigation`}
      className={cn('flex flex-col gap-4', className)}
    >
      {sections.map((section) => {
        const isCollapsed = collapsed.has(section.id)
        const containsActive = section.id === activeSectionId
        const listId = `nav-section-${section.id}`

        return (
          <div key={section.id}>
            <button
              type="button"
              onClick={() => toggleSection(section.id)}
              aria-expanded={!isCollapsed}
              aria-controls={listId}
              className="mb-1 flex w-full items-center gap-2 rounded-xs px-3 py-1.5 text-stamp text-ink-300 transition-colors hover:text-ink-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
            >
              <span>{section.label}</span>
              {isCollapsed && containsActive ? (
                <span aria-hidden="true" className="size-1.5 rounded-full bg-gold" />
              ) : null}
              <ChevronDown
                aria-hidden="true"
                strokeWidth={2}
                className={cn(
                  'ml-auto size-3.5 shrink-0 transition-transform duration-150',
                  isCollapsed && '-rotate-90',
                )}
              />
            </button>
            <ul id={listId} hidden={isCollapsed} className="space-y-0.5">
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
                      {item.badge === 'chat-unread' ? (
                        <ChatNavBadge initialCount={unreadChat} />
                      ) : null}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}
