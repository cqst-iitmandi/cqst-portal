import { describe, expect, it } from 'vitest'

import { INSTITUTE_BRAND, hasOrgBranding, orgBranding } from '@/lib/branding'

/**
 * Branding is the one place a document header, an email subject and a PDF cover
 * read the org name from. A wrong fallback would print a school's name on a
 * CQST certificate, so the default is pinned here.
 */

describe('orgBranding', () => {
  it('defaults to the CQST mark when no code is supplied', () => {
    for (const code of [undefined, null, ''] as const) {
      const brand = orgBranding(code)
      expect(brand.code).toBe('CQST')
      expect(brand.name).toBe('Centre for Quantum Science and Technologies')
      expect(brand.shortName).toBe('CQST')
    }
  })

  it('resolves CQST case-insensitively and ignores surrounding whitespace', () => {
    for (const code of ['CQST', 'cqst', 'Cqst', '  cqst  ', ' CQST '] as const) {
      expect(orgBranding(code).code).toBe('CQST')
      expect(orgBranding(code).name).toBe('Centre for Quantum Science and Technologies')
    }
  })

  it('returns the CQST logo asset with its real dimensions', () => {
    const { logo } = orgBranding('CQST')
    expect(logo.src).toBe('/brand/cqst-logo.png')
    expect(logo.width).toBe(681)
    expect(logo.height).toBe(187)
    expect(logo.width).toBeGreaterThan(0)
    expect(logo.height).toBeGreaterThan(0)
  })

  it('falls back to CQST for an unregistered org rather than throwing', () => {
    for (const code of ['IITMANDI', 'SCHOOL_OF_COMPUTING', 'unknown', 'x'] as const) {
      const brand = orgBranding(code)
      expect(brand.code).toBe('CQST')
      expect(brand.name).toBe('Centre for Quantum Science and Technologies')
      // The fallback object is the shared CQST record, not a half-built copy.
      expect(brand).toBe(orgBranding())
    }
  })

  it('does not treat whitespace-only input as a registered org', () => {
    expect(orgBranding('   ').code).toBe('CQST')
    expect(hasOrgBranding('   ')).toBe(false)
  })
})

describe('hasOrgBranding', () => {
  it('is true only for a registered org code', () => {
    expect(hasOrgBranding('CQST')).toBe(true)
    expect(hasOrgBranding('cqst')).toBe(true)
    expect(hasOrgBranding(' cqst ')).toBe(true)
    expect(hasOrgBranding('IITMANDI')).toBe(false)
    expect(hasOrgBranding('unknown')).toBe(false)
  })

  it('is false for an absent or empty code', () => {
    expect(hasOrgBranding(undefined)).toBe(false)
    expect(hasOrgBranding(null)).toBe(false)
    expect(hasOrgBranding('')).toBe(false)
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
