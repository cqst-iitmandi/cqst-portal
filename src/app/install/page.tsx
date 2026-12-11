import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { ArrowRight, Share, Smartphone } from 'lucide-react'

import { BrandHeader } from '@/components/layout/brand-header'
import { buttonVariants } from '@/components/ui/button'

export const metadata: Metadata = {
  title: 'Install the app',
  description:
    'Install the CQST Portal on Android from the signed APK, or add it to your home screen on Android or iPhone.',
}

export default function InstallPage() {
  return (
    <div className="relative flex min-h-dvh flex-col bg-paper">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 paper-grain opacity-70"
      />

      <header className="relative z-10 border-b border-line">
        <div className="mx-auto w-full max-w-3xl px-5 py-4 sm:px-6 sm:py-5">
          <BrandHeader
            actions={
              <Link
                href="/dashboard"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                Open the portal
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              </Link>
            }
          />
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-3xl flex-1 px-5 py-10 sm:px-6 sm:py-12">
        <span aria-hidden="true" className="block h-px w-10 bg-gold" />

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Image
            src="/icons/icon-192.png"
            alt=""
            width={192}
            height={192}
            className="size-14 rounded-sm border border-line bg-surface object-contain"
          />
          <h1 className="font-display text-[30px] leading-tight text-ink">
            Add the CQST Portal to your home screen
          </h1>
        </div>

        <p className="mt-4 max-w-2xl text-[14px] leading-relaxed text-ink-600">
          The portal is a web app, so there is nothing to download from an app store. Once
          it is on your home screen it opens full-screen, one tap away, and looks like any
          other app on the phone.
        </p>

        <div className="mt-6 rounded-sm border-l-2 border-gold bg-surface px-4 py-3">
          <p className="text-[13px] font-medium text-ink">Why is there no Install button?</p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
            Browsers only offer the automatic install prompt when a site is served over
            HTTPS. This portal runs on the centre&rsquo;s local network over plain HTTP, by
            design, so the prompt never appears. The browser&rsquo;s own &ldquo;Add to Home
            screen&rdquo; menu works anyway and gives the same result.
          </p>
        </div>

        <div className="mt-6 rounded-sm border border-line bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-display text-lg text-ink">Android app (signed APK)</p>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
                Version 1.1, with the CQST logo as the launcher icon. A small app shell
                around the same portal. It works on the campus HTTP address, covers the
                full screen, and does not need an app store.
              </p>
            </div>
            <a
              href="/downloads/CQST_Portal.apk?v=1.1"
              download="CQST_Portal.apk"
              className={buttonVariants({ variant: 'primary', size: 'sm' })}
            >
              Download APK
              <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            </a>
          </div>
          <ol className="mt-3 space-y-1 text-[12px] leading-relaxed text-ink-500">
            <li>1. Download the APK on the Android phone.</li>
            <li>
              2. Open it and allow &ldquo;Install unknown apps&rdquo; for the browser or
              Files app when Android asks.
            </li>
            <li>3. Open CQST Portal and sign in with your CQST account.</li>
          </ol>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
            The APK is signed by the centre; future updates keep the same signing key.
            iPhone users should use the Add to Home Screen steps below.
          </p>
        </div>

        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <section className="rounded-sm border border-line bg-surface p-5">
            <div className="flex items-center gap-2">
              <Smartphone aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
              <h2 className="font-display text-lg text-ink">Android &middot; Chrome</h2>
            </div>
            <ol className="mt-3 space-y-2 text-[13px] leading-relaxed text-ink-600">
              <li>
                <span className="font-medium text-ink">1.</span> Open the portal in Chrome.
              </li>
              <li>
                <span className="font-medium text-ink">2.</span> Tap the three-dot menu in the
                top-right corner.
              </li>
              <li>
                <span className="font-medium text-ink">3.</span> Choose{' '}
                <span className="text-ink">Add to Home screen</span>, then{' '}
                <span className="text-ink">Add</span>.
              </li>
              <li>
                <span className="font-medium text-ink">4.</span> The CQST icon appears on your
                home screen.
              </li>
            </ol>
          </section>

          <section className="rounded-sm border border-line bg-surface p-5">
            <div className="flex items-center gap-2">
              <Share aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
              <h2 className="font-display text-lg text-ink">iPhone &middot; Safari</h2>
            </div>
            <ol className="mt-3 space-y-2 text-[13px] leading-relaxed text-ink-600">
              <li>
                <span className="font-medium text-ink">1.</span> Open the portal in Safari.
              </li>
              <li>
                <span className="font-medium text-ink">2.</span> Tap the Share button in the
                toolbar.
              </li>
              <li>
                <span className="font-medium text-ink">3.</span> Scroll down and choose{' '}
                <span className="text-ink">Add to Home Screen</span>.
              </li>
              <li>
                <span className="font-medium text-ink">4.</span> Tap{' '}
                <span className="text-ink">Add</span>. The icon appears on your home screen.
              </li>
            </ol>
          </section>
        </div>

        <section className="mt-4 rounded-sm border border-line bg-surface p-5">
          <h2 className="font-display text-lg text-ink">On a laptop or desktop</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
            In Chrome or Edge, open the browser menu and look for{' '}
            <span className="text-ink">Install CQST Portal</span> (or the install icon in the
            address bar). This appears only on HTTPS addresses, so on the local HTTP address
            use a bookmark instead.
          </p>
        </section>

        <p className="mt-8 text-[12px] leading-relaxed text-ink-500">
          Added it but cannot sign in? Open{' '}
          <Link
            href="/dashboard"
            className="font-medium text-ink underline underline-offset-4 hover:text-gold-700"
          >
            the portal
          </Link>{' '}
          and use your CQST account, or write to{' '}
          <a
            href="mailto:cqstoffice@iitmandi.ac.in"
            className="font-mono text-[12px] text-ink-500 underline-offset-4 hover:text-ink hover:underline"
          >
            cqstoffice@iitmandi.ac.in
          </a>
          .
        </p>
      </main>

      <footer className="relative z-10 px-6 pb-8 text-center">
        <p className="text-[11px] leading-relaxed text-ink-400">
          Centre for Quantum Science and Technologies
          <br className="sm:hidden" />
          <span className="hidden sm:inline"> · </span>
          A14, 3rd Floor, North Campus, IIT Mandi, Kamand 175075
        </p>
      </footer>
    </div>
  )
}
