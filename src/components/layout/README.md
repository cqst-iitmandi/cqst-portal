# Layout components

## `BrandHeader`

`brand-header.tsx` renders the institutional letterhead used across public and
authenticated screens: the IIT Mandi mark, name, address and website on the
left, the CQST wordmark and "CQST Portal" on the right.

```tsx
import { BrandHeader } from '@/components/layout/brand-header'

// Public pages (sign-in, verification, public event)
<BrandHeader />

// Masked/smaller lockup for the app rail and mobile drawer
<BrandHeader compact />

// First screen of a public flow
<BrandHeader preload />

// Optional right-hand slot
<BrandHeader actions={<Link href="/login">Sign in</Link>} />

// Marks only (mobile topbar, where controls take the width)
<BrandMarks className="lg:hidden" />
```

Rules:

- Server Component — do not add `'use client'`. The shell's client components
  (`topbar.tsx`, `mobile-nav.tsx`) may import it; it carries no server-only code.
- Logos render through `next/image` with fixed height, `w-auto` and
  `object-contain`, so they are never stretched. Keep both `width`/`height` and
  alt text if you change the assets.
- `preload` (Next 16's replacement for the deprecated `priority` prop) belongs
  only on the first screen of a public flow.
- The header wraps rather than overflows at 360px. Do not add fixed widths or
  `whitespace-nowrap` to the text block.

## Pages owned elsewhere

`/join/**` and `/committee/**` did not exist when this header was added. Their
owners should render `<BrandHeader />` at the top of their layout (with an
`actions` slot for a sign-in link) instead of building a local logo block, so
the letterhead stays identical everywhere.
