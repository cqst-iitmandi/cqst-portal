import type { MetadataRoute } from 'next'

/**
 * Installable PWA manifest. Next serves this at /manifest.webmanifest and links
 * it automatically from the root layout.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'CQST Portal — IIT Mandi',
    short_name: 'CQST',
    description:
      'Academic leave, hall booking, meetings and announcements for the Centre for Quantum Science and Technologies, IIT Mandi.',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#FBFAF7',
    theme_color: '#0B2545',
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
  }
}
