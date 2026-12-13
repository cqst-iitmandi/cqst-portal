import type { NextConfig } from 'next'

const isDev = process.env.NODE_ENV !== 'production'

const securityHeaders = [
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    // App Router emits inline bootstrap scripts; without a nonce pipeline the
    // practical baseline is 'unsafe-inline' for scripts and styles. This still
    // blocks third-party script origins, framing and object embedding.
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'self' blob: https: http:",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "img-src 'self' data: blob: https: http:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
      "connect-src 'self' https: http: ws: wss:",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
    ].join('; '),
  },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  compress: true,
  // The Playwright suite (and some LAN testing) opens the dev server on
  // 127.0.0.1. Without this, Next blocks its own dev/HMR resources as a
  // cross-origin request and client components never hydrate. Production is
  // unaffected.
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  // Public profile photos live in the Supabase `avatars` bucket and are rendered
  // through next/image. The host is derived at build time so the LAN IP and the
  // local stack both work without hard-coding a hostname.
  images: (() => {
    const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (!raw) return undefined
    try {
      const url = new URL(raw)
      const protocol = url.protocol === 'https:' ? 'https' : 'http'
      return {
        remotePatterns: [
          {
            protocol,
            hostname: url.hostname,
            port: url.port,
            pathname: '/storage/v1/object/public/**',
          },
        ],
      }
    } catch {
      return undefined
    }
  })(),
  // Self-hosted on the CQST server: emit a minimal server bundle.
  output: 'standalone',
  // Email rendering uses react-dom/server inside route handlers; keep it out of
  // the bundler graph so Turbopack does not treat it as a client import.
  serverExternalPackages: ['react-dom'],
  experimental: {
    optimizePackageImports: ['lucide-react', 'date-fns', 'motion'],
    // Next caps a Server Action request body at 1 MB by default, which rejects
    // every real upload before the action runs (audit 08 §1). The largest
    // legitimate payload is onboarding's 10 MB ID document plus a 2 MB photo
    // in one multipart form; 13 MB leaves ~1 MB for multipart framing and the
    // JSON payload. Leave's single 10 MB document fits with room to spare.
    serverActions: {
      bodySizeLimit: '13mb',
    },
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ]
  },
}

export default nextConfig
