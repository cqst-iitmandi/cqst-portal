/**
 * Institutional branding.
 *
 * IIT Mandi is the common mark on every page. The operational mark is the
 * active org: CQST today, a school or centre when that org is seeded. The
 * mapping is intentionally small and explicit; adding a school means adding its
 * logo asset and one entry, not editing every header and document.
 */
export interface BrandLogo {
  src: string
  width: number
  height: number
}

export interface OrgBranding {
  code: string
  /** Full legal/operational name printed in documents. */
  name: string
  /** Short label used in the portal chrome and email subjects. */
  shortName: string
  logo: BrandLogo
  /**
   * Index of the character drawn in gold inside the text wordmark. CQST's mark
   * accents the Q; an org without that flourish omits the field rather than
   * inventing one.
   */
  wordmarkAccent?: number
}

export const INSTITUTE_BRAND = {
  name: 'Indian Institute of Technology Mandi',
  address: 'Mandi - 175 001 (H.P.), India',
  website: 'www.iitmandi.ac.in',
  url: 'https://www.iitmandi.ac.in',
  logo: {
    src: '/brand/iitmandi-logo.png',
    width: 3840,
    height: 3077,
  } satisfies BrandLogo,
} as const

const CQST: OrgBranding = {
  code: 'CQST',
  name: 'Centre for Quantum Science and Technologies',
  shortName: 'CQST',
  logo: { src: '/brand/cqst-logo.png', width: 681, height: 187 },
  wordmarkAccent: 1,
}

/**
 * Registered org marks. CQST is the only active org; schools/centres are added
 * here when their logo asset lands under `public/brand/orgs/<code>.png`.
 */
const ORG_BRANDING: Readonly<Record<string, OrgBranding>> = {
  CQST,
}

export function orgBranding(code?: string | null): OrgBranding {
  const key = (code ?? 'CQST').trim().toUpperCase()
  return ORG_BRANDING[key] ?? CQST
}

/** Full name with the short code in parentheses, as printed on official forms. */
export function orgDisplayName(code?: string | null): string {
  const org = orgBranding(code)
  return `${org.name} (${org.code})`
}

/** True when the org has a real mark rather than the CQST fallback. */
export function hasOrgBranding(code?: string | null): boolean {
  return Boolean(code && ORG_BRANDING[code.trim().toUpperCase()])
}
