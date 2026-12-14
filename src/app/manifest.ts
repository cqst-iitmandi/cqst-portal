import type { MetadataRoute } from 'next'
import { appDisplayName, appShortName } from '@/lib/branding'

/**
 * Installable PWA manifest. Next serves this at /manifest.webmanifest and links
 * it automatically from the root layout.
 *
 * A manifest is a document-level file: it cannot know which org the visitor
 * will sign in to, so it carries the **deployment** identity from
 * `NEXT_PUBLIC_APP_NAME` (falling back to "CQST Portal" for the CQST
 * deployment). White-label deployments must set that variable; the
 * signed-in chrome takes the active org from the session instead.
 *
 * `id` and `start_url` are both `/` so an installed app keeps one identity even
 * when the entry page changes: `/` redirects to the dashboard for a signed-in
 * member. The portal is served over plain HTTP on the centre LAN, so browsers
 * will not offer the full install prompt; the `/install` page explains the
 * Add-to-Home-screen route that still works.
 */
export default function manifest(): MetadataRoute.Manifest {
  const appName = appDisplayName()

  return {
    id: '/',
    name: `${appName} — IIT Mandi`,
    short_name: appShortName(),
    description: `Academic leave, hall booking, meetings and announcements for ${appName} at IIT Mandi.`,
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
        description: `Open the ${appName} dashboard.`,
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
