import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  APP_NAME_FALLBACK,
  INSTITUTE_BRAND,
  appDisplayName,
  appLogo,
  appShortName,
  brandMark,
  hasOrgBranding,
  orgBranding,
  orgDisplayName,
  orgLogoAsset,
  orgPortalLabel,
} from '@/lib/branding'

/**
 * Branding is the one place a document header, an email subject and a PDF cover
 * read the org name from. A wrong fallback would print a school's name on a
 * CQST certificate — or, worse, put CQST's name and mark on another tenant's
 * portal. These pin the neutral default and the one organisation that ships an
 * asset.
 */

const CQST_NAME = 'Centre for Quantum Science and Technologies'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('orgBranding — the registered CQST mark', () => {
  it('resolves CQST case-insensitively and ignores surrounding whitespace', () => {
    for (const code of ['CQST', 'cqst', 'Cqst', '  cqst  ', ' CQST '] as const) {
      const brand = orgBranding(code)
      expect(brand.code).toBe('CQST')
      expect(brand.name).toBe(CQST_NAME)
      expect(brand.shortName).toBe('CQST')
    }
  })

  it('returns the CQST logo asset with its real dimensions', () => {
    const logo = orgBranding('CQST').logo
    expect(logo).not.toBeNull()
    expect(logo?.src).toBe('/brand/cqst-logo.png')
    expect(logo?.width).toBe(681)
    expect(logo?.height).toBe(187)
  })

  it('keeps the CQST asset when the database row carries no logo_path', () => {
    const brand = orgBranding({ code: 'CQST', name: CQST_NAME, logoPath: null })
    expect(brand.logo?.src).toBe('/brand/cqst-logo.png')
    expect(brand.logo?.width).toBe(681)
  })

  it('takes a renamed row name without losing the mark', () => {
    const brand = orgBranding({ code: 'CQST', name: 'Centre for Quantum Technologies' })
    expect(brand.name).toBe('Centre for Quantum Technologies')
    expect(brand.shortName).toBe('CQST')
    expect(brand.logo?.src).toBe('/brand/cqst-logo.png')
  })

  it('keeps the measured dimensions when the row names the same asset', () => {
    const brand = orgBranding({ code: 'CQST', logoPath: '/brand/cqst-logo.png' })
    expect(brand.logo).toEqual({ src: '/brand/cqst-logo.png', width: 681, height: 187 })
  })

  it('prefers a different stored mark', () => {
    const brand = orgBranding({ code: 'CQST', logoPath: '/brand/orgs/cqst-2027.png' })
    expect(brand.logo?.src).toBe('/brand/orgs/cqst-2027.png')
    expect(brand.logo?.width).toBeGreaterThan(0)
  })

  it('carries the CQST office contact, which a school does not inherit', () => {
    expect(orgBranding('CQST').office?.email).toBe('cqstoffice@iitmandi.ac.in')
    expect(
      orgBranding({ code: 'SCEE', name: 'School of Computing' }).office,
    ).toBeUndefined()
  })
})

describe('orgBranding — no default tenant', () => {
  it('falls back to the neutral IIT Mandi wordmark, not CQST', () => {
    for (const input of [undefined, null, '', '   '] as const) {
      const brand = orgBranding(input)
      expect(brand.code).toBe('')
      expect(brand.name).toBe('IIT Mandi')
      expect(brand.shortName).toBe('IIT Mandi')
      expect(brand.logo).toBeNull()
      expect(JSON.stringify(brand)).not.toContain('CQST')
      expect(JSON.stringify(brand)).not.toContain(CQST_NAME)
    }
  })

  it('uses the code as the label for an unregistered org', () => {
    for (const code of ['IITMANDI', 'SCEE', 'school_of_computing'] as const) {
      const brand = orgBranding(code)
      expect(brand.code).toBe(code.toUpperCase())
      expect(brand.name).toBe(code.toUpperCase())
      expect(brand.shortName).toBe(code.toUpperCase())
      expect(brand.logo).toBeNull()
    }
  })

  it('uses the org row name and code, never another tenant', () => {
    const brand = orgBranding({
      code: 'SCEE',
      name: 'School of Computing and Electrical Engineering',
    })
    expect(brand.code).toBe('SCEE')
    expect(brand.name).toBe('School of Computing and Electrical Engineering')
    expect(brand.shortName).toBe('SCEE')
    expect(brand.logo).toBeNull()
    expect(brand.wordmarkAccent).toBeUndefined()
    expect(JSON.stringify(brand)).not.toContain('CQST')
    expect(JSON.stringify(brand)).not.toContain(CQST_NAME)
  })

  it('honours an explicit short name from the row', () => {
    const brand = orgBranding({
      code: 'SCEE',
      name: 'School of Computing',
      shortName: 'SoC',
    })
    expect(brand.shortName).toBe('SoC')
  })

  it('prints a stored logo_path and leaves the text wordmark when it is absent', () => {
    const withLogo = orgBranding({ code: 'SCEE', logoPath: 'SCEE.png' })
    expect(withLogo.logo?.src).toBe('/brand/orgs/SCEE.png')
    expect(withLogo.logo?.width).toBeGreaterThan(0)
    expect(withLogo.logo?.height).toBeGreaterThan(0)

    expect(orgBranding({ code: 'SCEE', logoPath: '   ' }).logo).toBeNull()
  })
})

describe('orgLogoAsset', () => {
  it('keeps an absolute path or URL and resolves a bare asset name', () => {
    expect(orgLogoAsset('/brand/orgs/SCEE.png')?.src).toBe('/brand/orgs/SCEE.png')
    expect(orgLogoAsset('https://cdn.example.edu/scee.png')?.src).toBe(
      'https://cdn.example.edu/scee.png',
    )
    expect(orgLogoAsset('SCEE.png')?.src).toBe('/brand/orgs/SCEE.png')
    expect(orgLogoAsset('  SCEE.png  ')?.src).toBe('/brand/orgs/SCEE.png')
    expect(orgLogoAsset('')).toBeNull()
    expect(orgLogoAsset(null)).toBeNull()
  })
})

describe('orgDisplayName', () => {
  it('prints the full name with the code in parentheses', () => {
    expect(orgDisplayName('CQST')).toBe(`${CQST_NAME} (CQST)`)
    expect(orgDisplayName({ code: 'SCEE', name: 'School of Computing' })).toBe(
      'School of Computing (SCEE)',
    )
  })

  it('omits empty parentheses when no code is known', () => {
    expect(orgDisplayName()).toBe('IIT Mandi')
    expect(orgDisplayName({ name: 'School of Computing' })).toBe('School of Computing')
  })
})

describe('orgPortalLabel', () => {
  it('uses the short org name without a Portal suffix', () => {
    expect(orgPortalLabel('CQST')).toBe('CQST')
    expect(orgPortalLabel({ code: 'SCEE', name: 'School of Computing' })).toBe('SCEE')
    expect(orgPortalLabel()).toBe('IIT Mandi')
  })
})

describe('hasOrgBranding', () => {
  it('is true only when the org has a real mark', () => {
    expect(hasOrgBranding('CQST')).toBe(true)
    expect(hasOrgBranding('cqst')).toBe(true)
    expect(hasOrgBranding({ code: 'SCEE', logoPath: 'SCEE.png' })).toBe(true)
  })

  it('is false for an org that only has a name', () => {
    expect(hasOrgBranding('IITMANDI')).toBe(false)
    expect(hasOrgBranding('unknown')).toBe(false)
    expect(hasOrgBranding({ code: 'SCEE', name: 'School of Computing' })).toBe(false)
  })

  it('is false for an absent or empty code', () => {
    expect(hasOrgBranding(undefined)).toBe(false)
    expect(hasOrgBranding(null)).toBe(false)
    expect(hasOrgBranding('')).toBe(false)
    expect(hasOrgBranding('   ')).toBe(false)
  })
})

describe('deployment mark', () => {
  it('is the CQST wordmark when no deployment name is configured', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(appLogo()).toEqual({
      src: '/brand/cqst-logo.png',
      width: 681,
      height: 187,
    })
  })

  it('keeps the CQST mark when the deployment names it explicitly', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'CQST Portal')
    expect(appLogo()?.src).toBe('/brand/cqst-logo.png')
  })

  it('has no bundled mark for a white-label deployment', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'School of Computing Portal')
    expect(appLogo()).toBeNull()
  })

  it('does not change the neutral org branding', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(orgBranding().logo).toBeNull()
    expect(orgBranding('SCEE').logo).toBeNull()
  })
})

describe('brandMark — deployment fallback only when no org is known', () => {
  it('draws the deployment mark on a surface with no org', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(brandMark(orgBranding())).toEqual({
      src: '/brand/cqst-logo.png',
      width: 681,
      height: 187,
    })
  })

  it('keeps an org that has its own mark', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(brandMark(orgBranding('CQST'))?.src).toBe('/brand/cqst-logo.png')
    expect(brandMark(orgBranding({ code: 'SCEE', logoPath: 'SCEE.png' }))?.src).toBe(
      '/brand/orgs/SCEE.png',
    )
  })

  it('never borrows the deployment mark for an org with no logo', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(brandMark(orgBranding('SCEE'))).toBeNull()
    expect(
      brandMark(orgBranding({ code: 'SCHOOL', name: 'A school without a mark' })),
    ).toBeNull()
  })

  it('is null for a white-label deployment with no org', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'School of Computing Portal')
    expect(brandMark(orgBranding())).toBeNull()
  })
})

describe('deployment name', () => {
  it('defaults to the CQST wordmark when none is configured', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '')
    expect(appDisplayName()).toBe('CQST')
    expect(appDisplayName()).toBe(APP_NAME_FALLBACK)
    expect(appShortName()).toBe('CQST')
  })

  it('uses NEXT_PUBLIC_APP_NAME for a white-label deployment', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'School of Computing Portal')
    expect(appDisplayName()).toBe('School of Computing Portal')
    expect(appShortName()).toBe('School of Computing')
  })

  it('trims the configured name and ignores whitespace-only values', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '  Research Portal  ')
    expect(appDisplayName()).toBe('Research Portal')
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', '   ')
    expect(appDisplayName()).toBe(APP_NAME_FALLBACK)
  })
})

describe('INSTITUTE_BRAND', () => {
  it('carries the IIT Mandi identity used in documents', () => {
    expect(INSTITUTE_BRAND.name).toBe('Indian Institute of Technology Mandi')
    expect(INSTITUTE_BRAND.address).toBe('Mandi - 175 001 (H.P.), India')
    expect(INSTITUTE_BRAND.website).toBe('www.iitmandi.ac.in')
    expect(INSTITUTE_BRAND.url).toBe('https://www.iitmandi.ac.in')
  })

  it('points at the institute logo asset with usable dimensions', () => {
    expect(INSTITUTE_BRAND.logo.src).toBe('/brand/iitmandi-logo.png')
    expect(INSTITUTE_BRAND.logo.width).toBe(3840)
    expect(INSTITUTE_BRAND.logo.height).toBe(3077)
    expect(INSTITUTE_BRAND.logo.width).toBeGreaterThan(INSTITUTE_BRAND.logo.height)
  })

  it('is a const-typed literal, so its fields are read-only to TypeScript', () => {
    // Runtime freezing is not promised by `as const`; this pins the shape the
    // rest of the app relies on and fails if a field is renamed.
    expect(Object.keys(INSTITUTE_BRAND).sort()).toEqual([
      'address',
      'logo',
      'name',
      'url',
      'website',
    ])
  })
})
