import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Serif } from 'next/font/google'
import { ServiceWorkerRegistrar } from '@/components/pwa/register-sw'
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

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? 'http://172.18.72.31:3000'),
  title: {
    default: 'CQST Portal · IIT Mandi',
    template: '%s · CQST Portal',
  },
  description:
    'Centre for Quantum Science and Technologies, IIT Mandi — leave, events, conferences and announcements in one internal portal.',
  applicationName: 'CQST Portal',
  authors: [{ name: 'CQST, IIT Mandi' }],
  openGraph: {
    type: 'website',
    siteName: 'CQST Portal · IIT Mandi',
    title: 'CQST Portal · IIT Mandi',
    description:
      'Academic leave, events, conferences and announcements for the Centre for Quantum Science and Technologies, IIT Mandi.',
  },
  robots: { index: false, follow: false },
  appleWebApp: {
    capable: true,
    title: 'CQST Portal',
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
        <ServiceWorkerRegistrar />
        {children}
      </body>
    </html>
  )
}
