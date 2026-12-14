'use client'

import { useEffect, useRef, useState } from 'react'
import { Menu, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { orgBranding } from '@/lib/branding'
import { BrandHeader } from './brand-header'
import { Sidebar } from './sidebar'

export interface MobileNavProps {
  roles: readonly string[]
  /** Active org code; CQST when omitted. */
  orgCode?: string | null
  /** Active org name, when the session knows it. */
  orgName?: string | null
  user: { fullName: string; roleLabel: string }
  /** Session-derived nav gates (0049). */
  studentAssignment?: boolean
  supervision?: boolean
  /** Live org seat flags for seat-only staff navigation. */
  isOrgOffice?: boolean
  isOrgChair?: boolean
  isSuperAdmin?: boolean
  /** Real unread chat total from the layout; the Chat item refreshes it. */
  unreadChat?: number
}

export function MobileNav({
  roles,
  orgCode,
  orgName,
  user,
  studentAssignment,
  supervision,
  isOrgOffice,
  isOrgChair,
  isSuperAdmin,
  unreadChat,
}: MobileNavProps) {
  const [open, setOpen] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const org = orgBranding({ code: orgCode, name: orgName })
  const orgLabel = orgName?.trim() || org.shortName

  // Tab must stay inside the drawer and focus must return to the hamburger
  // (audit 08 §14). The hook also covers Shift+Tab and the empty-container
  // case, so the shortcut buttons below are the only controls it has to keep.
  useFocusTrap(panelRef, open)

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onKeyDown)
    // The close control is the predictable first stop; the trap's cleanup
    // restores the hamburger (or whatever opened the drawer).
    closeRef.current?.focus()

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [open])

  return (
    <>
      <Button
        ref={openerRef}
        variant="ghost"
        size="sm"
        className="px-2 lg:hidden"
        aria-label="Open navigation"
        aria-expanded={open}
        aria-controls="mobile-navigation"
        onClick={() => setOpen(true)}
      >
        <Menu aria-hidden="true" strokeWidth={1.75} className="size-5" />
      </Button>

      {open ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          {/* Click-away target, not a control: `aria-hidden` keeps it out of
              the accessibility tree and `tabIndex={-1}` keeps it out of the tab
              order (audit 08 §14). Escape and the close button are the
              keyboard paths. */}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
            onClick={() => setOpen(false)}
          />

          <div
            ref={panelRef}
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-navigation-title"
            className="animate-fade absolute inset-y-0 left-0 flex w-[min(18rem,86vw)] flex-col border-r border-line bg-paper"
          >
            <div className="flex shrink-0 items-start gap-2 border-b border-line px-3 py-3">
              <div className="min-w-0 flex-1">
                <BrandHeader compact orgCode={orgCode} orgName={orgName} />
              </div>
              <h2 id="mobile-navigation-title" className="sr-only">
                {orgLabel} portal navigation
              </h2>
              <button
                ref={closeRef}
                type="button"
                aria-label="Close navigation"
                onClick={() => setOpen(false)}
                className="flex size-8 shrink-0 items-center justify-center rounded-xs text-ink-400 hover:bg-ink-50 hover:text-ink"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-2 py-6">
              <Sidebar
                roles={roles}
                orgCode={orgCode}
                onNavigate={() => setOpen(false)}
                studentAssignment={studentAssignment}
                supervision={supervision}
                isOrgOffice={isOrgOffice}
                isOrgChair={isOrgChair}
                isSuperAdmin={isSuperAdmin}
                unreadChat={unreadChat}
              />
            </div>

            <div className="border-t border-line px-4 py-4">
              <p className="truncate text-[13px] font-medium text-ink">{user.fullName}</p>
              <p className="mt-0.5 text-[11px] text-ink-400">{user.roleLabel}</p>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
