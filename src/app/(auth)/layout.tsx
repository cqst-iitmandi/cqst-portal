import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { BrandHeader } from '@/components/layout/brand-header'
import { INSTITUTE_BRAND, appDisplayName } from '@/lib/branding'

/**
 * The sign-in door is public: there is no session, so there is no active org to
 * brand it with. It shows the deployment identity instead
 * (`NEXT_PUBLIC_APP_NAME`, falling back to "CQST Portal") and the IIT Mandi
 * letterhead, which is the common mark on every screen.
 */
const APP_NAME = appDisplayName()

export const metadata: Metadata = {
  title: {
    default: 'Sign in',
    template: `%s · ${APP_NAME}`,
  },
}

/**
 * Centred, single-column entry. No split screen: the mark is the anchor and
 * the form sits directly beneath it, which reads as an institutional door
 * rather than a SaaS landing page.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col bg-paper">
      <div
        aria-hidden="true"
        className="paper-grain pointer-events-none absolute inset-0 opacity-70"
      />

      <header className="relative z-10 border-b border-line">
        <div className="mx-auto w-full max-w-3xl px-5 py-4 sm:px-6 sm:py-5">
          <BrandHeader preload orgName={APP_NAME} />
        </div>
      </header>

      <main className="relative z-10 flex flex-1 items-center justify-center px-5 py-10 sm:px-6">
        <div className="animate-rise w-full max-w-[380px]">{children}</div>
      </main>

      <footer className="relative z-10 px-6 pb-8 text-center">
        <p className="text-[11px] leading-relaxed text-ink-400">
          {APP_NAME}
          <br className="sm:hidden" />
          <span className="hidden sm:inline"> · </span>
          {INSTITUTE_BRAND.address}
        </p>
        <p className="mt-3">
          <Link
            href="/install"
            className="rounded-xs text-[11px] text-ink-400 underline-offset-4 transition-colors duration-150 hover:text-ink hover:underline"
          >
            Install the portal on your phone
          </Link>
        </p>
      </footer>
    </div>
  )
}
