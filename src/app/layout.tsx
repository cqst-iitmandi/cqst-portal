import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Serif } from 'next/font/google'
import { ServiceWorkerRegistrar } from '@/components/pwa/register-sw'
import { DeploymentWatcher } from '@/components/system/deployment-watcher'
import { INSTITUTE_BRAND, appDisplayName } from '@/lib/branding'
import './globals.css'

/*
 * IBM Plex, not the default display-serif + Inter pairing. Plex was drawn for
 * technical institutions — it reads as engineered rather than templated, which
 * is what a quantum research centre should look like.
 */
const plexSerif = IBM_Plex_Serif({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-serif',
  display: 'swap',
})

const plexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-sans',
  display: 'swap',
})

const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-plex-mono',
  display: 'swap',
})

/*
 * The document shell cannot know which org a visitor will sign in to, so its
 * metadata carries the deployment identity (`NEXT_PUBLIC_APP_NAME`). The
 * authenticated layout names the active org in its own titles.
 */
const APP_NAME = appDisplayName()
const INSTITUTE_NAME = INSTITUTE_BRAND.name

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? 'http://172.18.72.31:3000'),
  title: {
    default: `${APP_NAME} · ${INSTITUTE_NAME}`,
    template: `%s · ${APP_NAME}`,
  },
  description: `${APP_NAME} — academic leave, events, conferences and announcements in one internal portal at ${INSTITUTE_NAME}.`,
  applicationName: APP_NAME,
  authors: [{ name: INSTITUTE_NAME }],
  openGraph: {
    type: 'website',
    siteName: `${APP_NAME} · ${INSTITUTE_NAME}`,
    title: `${APP_NAME} · ${INSTITUTE_NAME}`,
    description: `Academic leave, events, conferences and announcements for ${INSTITUTE_NAME}.`,
  },
  robots: { index: false, follow: false },
  appleWebApp: {
    capable: true,
    title: APP_NAME,
    statusBarStyle: 'default',
  },
  formatDetection: { telephone: false },
}

export const viewport: Viewport = {
  themeColor: '#0B2545',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plexSerif.variable} ${plexSans.variable} ${plexMono.variable}`}
    >
      <body className="min-h-dvh bg-paper text-ink">
        <DeploymentWatcher buildId={process.env.NEXT_PUBLIC_BUILD_ID ?? ''} />
        <ServiceWorkerRegistrar />
        {children}
      </body>
    </html>
  )
}
