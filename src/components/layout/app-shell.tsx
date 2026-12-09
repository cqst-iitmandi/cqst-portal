import type { ReactNode } from 'react'
import { Wordmark } from '@/components/brand/wordmark'
import { Sidebar } from './sidebar'
import { Topbar } from './topbar'
import type { Role } from './nav-config'

export interface AppShellUser {
  fullName: string
  email: string
  role: Role
  roleLabel: string
}

export interface AppShellProps {
  user: AppShellUser
  children: ReactNode
}

/**
 * The persistent frame: fixed 256px rail on large screens, sticky topbar, and
 * a single content column. Nav is resolved from the session's role inside the
 * client nav components (icon components cannot cross the RSC boundary as
 * props), so the shell itself stays a Server Component.
 */
export function AppShell({ user, children }: AppShellProps) {
  return (
    <div className="min-h-dvh bg-paper">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-xs focus:bg-ink focus:px-3 focus:py-2 focus:text-sm focus:text-paper"
      >
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-line bg-surface lg:flex">
        <div className="flex h-16 shrink-0 items-center border-b border-line px-4">
          <Wordmark variant="full" className="h-9" priority />
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-6">
          <Sidebar roles={[user.role]} />
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-4">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-gold" />
          <div className="min-w-0">
            <p className="truncate text-[11px] font-medium text-ink-500">
              IIT Mandi · CQST
            </p>
            <p className="text-[10px] text-ink-400">Academic year 2026–27</p>
          </div>
        </div>
      </aside>

      <div className="lg:pl-64">
        <Topbar user={user} />
        <main
          id="main"
          className="mx-auto w-full max-w-[1240px] px-5 py-8 lg:px-8 lg:py-10"
        >
          {children}
        </main>
      </div>
    </div>
  )
}
