import type { MetadataRoute } from 'next'

/**
 * Installable PWA manifest. Next serves this at /manifest.webmanifest and links
 * it automatically from the root layout.
 *
 * `id` and `start_url` are both `/` so an installed app keeps one identity even
 * when the entry page changes: `/` redirects to the dashboard for a signed-in
 * member. The portal is served over plain HTTP on the centre LAN, so browsers
 * will not offer the full install prompt; the `/install` page explains the
 * Add-to-Home-screen route that still works.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'CQST Portal — IIT Mandi',
    short_name: 'CQST',
    description:
      'Academic leave, hall booking, meetings and announcements for the Centre for Quantum Science and Technologies, IIT Mandi.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#FBFAF7',
    theme_color: '#0B2545',
    lang: 'en-IN',
    dir: 'ltr',
    categories: ['education', 'productivity'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Dashboard',
        short_name: 'Dashboard',
        description: 'Open the CQST Portal dashboard.',
        url: '/dashboard',
        icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Report a bug',
        short_name: 'Bug',
        description: 'Tell the office about a problem with the portal.',
        url: '/bugs',
        icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  }
}
