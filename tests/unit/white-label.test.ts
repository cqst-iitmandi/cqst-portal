import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'

import manifest from '@/app/manifest'
import { INSTITUTE_BRAND, orgBranding } from '@/lib/branding'
import { brandedEmail } from '@/server/email/brand'

/**
 * White-label invariants.
 *
 * The portal is deployed for more than one org. Every surface must brand itself
 * from the active org, and an org the codebase has never seen must get its own
 * name/code and a text wordmark — never CQST's name or logo. The CQST asset is
 * only correct when the code really is `CQST`.
 */

const CQST_NAME = 'Centre for Quantum Science and Technologies'
const CQST_LOGO = '/brand/cqst-logo.png'

afterEach(() => {
  vi.unstubAllEnvs()
})

const readSource = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

/**
 * Comments may name CQST (they explain why there is no default tenant); only
 * shipped strings matter here. `//` is left alone when it belongs to a URL.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('an unregistered org is branded from its own row', () => {
  it('never prints CQST for any other code', () => {
    for (const code of ['IITMANDI', 'SCEE', 'SPACE', 'UNKNOWN'] as const) {
      const brand = orgBranding(code)
      const serialised = JSON.stringify(brand)
      expect(serialised).not.toContain('CQST')
      expect(serialised).not.toContain(CQST_NAME)
      expect(serialised).not.toContain(CQST_LOGO)
      expect(brand.logo).toBeNull()
    }
  })

  it('takes the name and logo_path of the active org', () => {
    const brand = orgBranding({
      code: 'SCEE',
      name: 'School of Computing and Electrical Engineering',
      logoPath: 'SCEE.png',
    })
    expect(brand.name).toBe('School of Computing and Electrical Engineering')
    expect(brand.shortName).toBe('SCEE')
    expect(brand.logo?.src).toBe('/brand/orgs/SCEE.png')
    expect(JSON.stringify(brand)).not.toContain('CQST')
  })

  it('is neutral, not CQST, when the caller knows nothing', () => {
    const brand = orgBranding()
    expect(brand.name).toBe('Portal')
    expect(brand.shortName).toBe('Portal')
    expect(brand.logo).toBeNull()
    expect(brand.office).toBeUndefined()
  })
})

describe('CQST is the one org that ships an asset', () => {
  it('uses its own mark for the CQST code', () => {
    const brand = orgBranding('CQST')
    expect(brand.name).toBe(CQST_NAME)
    expect(brand.logo?.src).toBe(CQST_LOGO)
  })

  it('is the only place the CQST asset is referenced', () => {
    const brandingSource = stripComments(readSource('../../src/lib/branding.ts'))
    expect(brandingSource).toContain(CQST_LOGO)
    expect(INSTITUTE_BRAND.logo.src).not.toBe(CQST_LOGO)
  })
})

describe('email shell', () => {
  it('says "Portal" when the sender resolved no org', () => {
    const html = brandedEmail('<p>Body</p>')
    expect(html).toContain('This message came from the Portal.')
    expect(html).not.toContain('CQST')
    expect(html).not.toContain(CQST_NAME)
  })

  it('uses the org it was given, not CQST', () => {
    const html = brandedEmail('<p>Body</p>', {
      orgCode: 'SCEE',
      orgName: 'School of Computing and Electrical Engineering',
    })
    expect(html).toContain('School of Computing and Electrical Engineering')
    expect(html).toContain('This message came from the SCEE Portal.')
    expect(html).not.toContain('CQST')
    expect(html).not.toContain(CQST_NAME)
  })

  it('still brands a CQST message as CQST', () => {
    const html = brandedEmail('<p>Body</p>', { orgCode: 'CQST' })
    expect(html).toContain(CQST_NAME)
    expect(html).toContain('This message came from the CQST Portal.')
  })

  it('escapes an org name from the database', () => {
    const html = brandedEmail('<p>Body</p>', {
      orgCode: 'SC',
      orgName: 'School & Centre <Computing>',
    })
    expect(html).toContain('School &amp; Centre &lt;Computing&gt;')
    expect(html).not.toContain('<Computing>')
  })
})

describe('install manifest', () => {
  it('carries the deployment name from NEXT_PUBLIC_APP_NAME', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'School of Computing Portal')
    const entry = manifest()
    expect(entry.name).toBe('School of Computing Portal — IIT Mandi')
    expect(entry.short_name).toBe('School of Computing')
    expect(entry.description).toContain('School of Computing Portal')
  })

  it('falls back to the CQST deployment name when nothing is configured', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    const entry = manifest()
    expect(entry.name).toBe('CQST Portal — IIT Mandi')
    expect(entry.short_name).toBe('CQST')
  })

  it('is document-level, not user-specific', () => {
    const entry = manifest()
    expect(entry.description).not.toContain(CQST_NAME)
    expect(entry.shortcuts?.[0]?.description).toContain('dashboard')
  })
})

describe('source contracts — no CQST literal outside the registry', () => {
  const sources: ReadonlyArray<readonly [string, string]> = [
    ['auth layout', '../../src/app/(auth)/layout.tsx'],
    ['login page', '../../src/app/(auth)/login/page.tsx'],
    ['access-ended page', '../../src/app/(auth)/access-ended/page.tsx'],
    ['forgot-password page', '../../src/app/(auth)/forgot-password/page.tsx'],
    ['mfa page', '../../src/app/(auth)/mfa/page.tsx'],
    ['reset-password page', '../../src/app/(auth)/reset-password/page.tsx'],
    ['brand header', '../../src/components/layout/brand-header.tsx'],
    ['app shell', '../../src/components/layout/app-shell.tsx'],
    ['mobile nav', '../../src/components/layout/mobile-nav.tsx'],
    ['root layout', '../../src/app/layout.tsx'],
    ['not-found', '../../src/app/not-found.tsx'],
    ['global-error', '../../src/app/global-error.tsx'],
    ['manifest', '../../src/app/manifest.ts'],
  ]

  for (const [label, relative] of sources) {
    it(`${label} names the active/deployment org, never CQST`, () => {
      const source = stripComments(readSource(relative))
      expect(source).not.toMatch(/CQST/)
      expect(source).not.toContain('Centre for Quantum')
    })
  }

  it('the brand header and wordmark accept the database row', () => {
    const header = stripComments(
      readSource('../../src/components/layout/brand-header.tsx'),
    )
    expect(header).toContain('orgLogoPath')
    expect(header).toContain('orgName')
    // No mark means the text wordmark, not an <Image> of another org.
    expect(header).toContain('TextWordmark')

    const wordmark = stripComments(readSource('../../src/components/brand/wordmark.tsx'))
    expect(wordmark).toContain('orgLogoPath')
    expect(wordmark).toContain('if (!org.logo)')
  })

  it('the auth door and manifest use the deployment name helper', () => {
    expect(stripComments(readSource('../../src/app/(auth)/layout.tsx'))).toContain(
      'appDisplayName',
    )
    expect(stripComments(readSource('../../src/app/manifest.ts'))).toContain(
      'appDisplayName',
    )
  })

  it('documents NEXT_PUBLIC_APP_NAME for white-label deployments', () => {
    expect(readSource('../../.env.example')).toContain('NEXT_PUBLIC_APP_NAME')
  })
})
