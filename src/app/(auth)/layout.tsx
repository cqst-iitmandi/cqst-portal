import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { BrandHeader } from '@/components/layout/brand-header'

export const metadata: Metadata = {
  title: {
    default: 'Sign in',
    template: '%s · CQST Portal',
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
        className="pointer-events-none absolute inset-0 paper-grain opacity-70"
      />

      <header className="relative z-10 border-b border-line">
        <div className="mx-auto w-full max-w-3xl px-5 py-4 sm:px-6 sm:py-5">
          <BrandHeader preload />
        </div>
      </header>

      <main className="relative z-10 flex flex-1 items-center justify-center px-5 py-10 sm:px-6">
        <div className="w-full max-w-[380px] animate-rise">{children}</div>
      </main>

      <footer className="relative z-10 px-6 pb-8 text-center">
        <p className="text-[11px] leading-relaxed text-ink-400">
          Centre for Quantum Science and Technologies
          <br className="sm:hidden" />
          <span className="hidden sm:inline"> · </span>
          A14, 3rd Floor, North Campus, IIT Mandi, Kamand 175075
        </p>
        <a
          href="mailto:cqstoffice@iitmandi.ac.in"
          className="mt-1.5 inline-block rounded-xs font-mono text-[11px] text-ink-400 transition-colors duration-150 hover:text-ink"
        >
          cqstoffice@iitmandi.ac.in
        </a>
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
