# Layout components

## `BrandHeader`

`brand-header.tsx` renders the institutional letterhead used across public and
authenticated screens: the IIT Mandi mark, name, address and website on the
left, the active org's mark (or its text wordmark) and "<org> Portal" on the
right. IIT Mandi is the common mark on every screen; the org is the operational
mark and comes from the caller — there is no default tenant. Both blocks come
from `src/lib/branding.ts` — never inline a logo path or an org name here.

```tsx
import { BrandHeader } from '@/components/layout/brand-header'

// Public, org-less pages: the deployment wordmark (NEXT_PUBLIC_APP_NAME)
<BrandHeader orgName={appDisplayName()} />

// Masked/smaller lockup for the app rail and mobile drawer
<BrandHeader compact orgCode={code} orgName={name} />

// First screen of a public flow
<BrandHeader preload />

// Optional right-hand slot
<BrandHeader actions={<Link href="/login">Sign in</Link>} />

// The active org, including its stored mark
<BrandHeader orgCode="SCEE" orgName="School of Computing" orgLogoPath="SCEE.png" />

// Marks only (mobile topbar, where controls take the width)
<BrandMarks className="lg:hidden" orgCode="CQST" />
```

Rules:

- Server Component — do not add `'use client'`. The shell's client components
  (`topbar.tsx`, `mobile-nav.tsx`) may import it; it carries no server-only code.
- Logos render through `next/image` with fixed height, `w-auto` and
  `object-contain`, so they are never stretched. Keep both `width`/`height` and
  alt text if you change the assets.
- An org the registry does not know has no asset: it renders `orgName`/`orgCode`
  as a text wordmark. Never add a placeholder or borrow another org's logo.
- `preload` (Next 16's replacement for the deprecated `priority` prop) belongs
  only on the first screen of a public flow.
- `orgCode`, `orgName` and `orgLogoPath` are optional everywhere in the shell
  (`AppShell` → `Topbar` → `MobileNav` → `Sidebar`/`BrandHeader`). Pass the
  active org from the session; do not thread it through pages, and do not
  substitute a default org.
- The topbar's `OrgSwitcher` renders only when the session holds more than one
  active membership. A choice is a preference cookie (`co_org`) validated
  against `org_memberships` — never client-side authority.
- The header wraps rather than overflows at 360px. Do not add fixed widths or
  `whitespace-nowrap` to the text block.

## Pages owned elsewhere

`/join/**` and `/committee/**` did not exist when this header was added. Their
owners should render `<BrandHeader />` at the top of their layout (with an
`actions` slot for a sign-in link) instead of building a local logo block, so
the letterhead stays identical everywhere.
