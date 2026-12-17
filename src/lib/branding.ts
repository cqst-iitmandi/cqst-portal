/**
 * Institutional branding.
 *
 * IIT Mandi is the common mark on every page. The operational mark is the
 * **active org**, and it is resolved from data: `org_units` supplies the name,
 * short label and `logo_path`. The registry below only carries the marks this
 * build ships an asset for.
 *
 * There is deliberately no default tenant. An org the registry does not know is
 * branded with its own name/code from `org_units` and a text wordmark — never
 * with another org's name or logo. The CQST asset is used only when the code is
 * `CQST`, because that is the org the asset belongs to.
 *
 * This module is pure: it does no I/O. Callers resolve the active org in the
 * session/layout and pass the row in.
 */

export interface BrandLogo {
  src: string
  width: number
  height: number
}

/**
 * A resolved `org_units` row, or just the code when the caller has no row.
 *
 * `code` is the canonical `org_units.code`; the registry key and the printed
 * label are both derived from it. `name`, `shortName` and `logoPath` come from
 * the database and win over the registry when present.
 */
export interface OrgBrandingInput {
  code?: string | null
  /** `org_units.name` — the full operational name printed in documents. */
  name?: string | null
  /** Short chrome label; defaults to the code so the rail stays compact. */
  shortName?: string | null
  /**
   * `org_units.logo_path`: an absolute URL/path (`/brand/...`) or a bare asset
   * name, which is resolved under `/brand/orgs/`.
   */
  logoPath?: string | null
}

/** Contact details an org publishes; absent when it has not published any. */
export interface OrgOffice {
  email: string
  phone?: string
}

export interface OrgBranding {
  /** Canonical org code, uppercase; empty when nothing about a tenant is known. */
  code: string
  /** Full legal/operational name printed in documents. */
  name: string
  /** Short label used in the portal chrome and email subjects. */
  shortName: string
  /**
   * The org's own mark, or `null` when it has none. Render the text wordmark
   * instead — never a placeholder and never another org's asset.
   */
  logo: BrandLogo | null
  /**
   * Index of the character drawn in gold inside the text wordmark. CQST's mark
   * accents the Q; an org without that flourish omits the field rather than
   * inventing one.
   */
  wordmarkAccent?: number
  /** Office contact, when the org publishes one. */
  office?: OrgOffice
  /** Official public website of the org, when it publishes one. */
  website?: string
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

/** The wordmark shown when no tenant is known at all. */
export const NEUTRAL_ORG_NAME = 'Portal'

/**
 * Deployment name, for the surfaces that cannot know the active org: the PWA
 * manifest, the root document title and the sign-in door. White-label
 * deployments set `NEXT_PUBLIC_APP_NAME`; the CQST deployment leaves it unset.
 */
export const APP_NAME_FALLBACK = 'CQST Portal'

export function appDisplayName(): string {
  const configured = process.env.NEXT_PUBLIC_APP_NAME?.trim()
  return configured ? configured : APP_NAME_FALLBACK
}

/**
 * Install-shortcut label: the deployment name without a trailing "Portal".
 * "CQST Portal" becomes "CQST"; a name without that suffix is used as-is.
 */
export function appShortName(): string {
  const name = appDisplayName()
  const stripped = name.replace(/\s+portal$/i, '').trim()
  return stripped || name
}

const CQST: OrgBranding = {
  code: 'CQST',
  name: 'Centre for Quantum Science and Technologies',
  shortName: 'CQST',
  logo: { src: '/brand/cqst-logo.png', width: 681, height: 187 },
  wordmarkAccent: 1,
  office: { email: 'cqstoffice@iitmandi.ac.in', phone: '01905-267899' },
  website: 'https://cqst.iitmandi.ac.in/',
}

/**
 * Registered org marks. CQST is the only org this build ships an asset for;
 * another org is added here when its logo lands under `public/brand/orgs/`.
 */
const ORG_BRANDING: Readonly<Record<string, OrgBranding>> = {
  CQST,
}

/**
 * Mark for the deployment itself.
 *
 * Document-level surfaces — the sign-in door, a one-off token page, the install
 * page, error pages — cannot know which org the visitor will use, so they have
 * no `org_units.logo_path` to resolve. The CQST deployment ships the centre's
 * wordmark and uses it there. A white-label deployment sets
 * `NEXT_PUBLIC_APP_NAME`; it has no bundled asset, so it keeps the text
 * wordmark rather than showing CQST's mark for another tenant.
 */
export function appLogo(): BrandLogo | null {
  const configured = process.env.NEXT_PUBLIC_APP_NAME?.trim()
  return !configured || configured === APP_NAME_FALLBACK ? CQST.logo : null
}

/**
 * The square mark for a compact rail or drawer.
 *
 * The wide wordmark is legible on a document but reads as a second title in a
 * 256px sidebar. CQST therefore uses the centre's Q monogram — the same asset
 * as the app icon — while any other org keeps the mark it stored.
 */
export function compactMark(org: OrgBranding): BrandLogo | null {
  if (org.code?.toUpperCase() === CQST.code) {
    return { src: '/icons/icon-192.png', width: 192, height: 192 }
  }
  return org.logo
}

/**
 * Intrinsic box for a mark supplied only by `org_units.logo_path`.
 *
 * The database stores a path, not pixel dimensions. Marks are drawn at a fixed
 * height with `object-contain`, so this only sets the aspect ratio of the box;
 * an org that cares about the exact width registers its mark in `ORG_BRANDING`
 * with real dimensions.
 */
const UNMEASURED_LOGO_BOX = { width: 640, height: 160 } as const

/**
 * Public path of an org mark. `logo_path` may be absolute (`/brand/...`, or a
 * CDN URL) or a bare asset name, which lives under `/brand/orgs/`.
 */
export function orgLogoAsset(logoPath?: string | null): BrandLogo | null {
  const raw = logoPath?.trim()
  if (!raw) return null
  const src =
    /^https?:\/\//i.test(raw) || raw.startsWith('/')
      ? raw
      : `/brand/orgs/${raw.replace(/^\/+/, '')}`
  return { src, ...UNMEASURED_LOGO_BOX }
}

function logoFor(
  logoPath: string | null | undefined,
  registered?: OrgBranding,
): BrandLogo | null {
  const asset = orgLogoAsset(logoPath)
  if (!asset) return registered?.logo ?? null
  // The same asset the registry already measured keeps its real dimensions.
  if (registered?.logo && registered.logo.src === asset.src) return registered.logo
  return asset
}

function normalise(input?: string | OrgBrandingInput | null): OrgBrandingInput {
  if (typeof input === 'string') return { code: input }
  return input ?? {}
}

/**
 * Resolve the operational brand for an org.
 *
 * - `org_units` values win over the registry, so a renamed unit prints its new
 *   name without a code change.
 * - A registered org keeps its own mark when the row has no `logo_path`.
 * - An unregistered org gets its name/code and **no** mark: the UI renders the
 *   text wordmark, never another tenant's logo.
 * - With no input at all the result is the neutral "Portal" wordmark, not CQST.
 */
export function orgBranding(input?: string | OrgBrandingInput | null): OrgBranding {
  const value = normalise(input)
  const code = (value.code ?? '').trim().toUpperCase()
  const name = value.name?.trim() ?? ''
  const shortName = value.shortName?.trim() ?? ''
  const registered = code ? ORG_BRANDING[code] : undefined

  if (registered) {
    return {
      ...registered,
      name: name || registered.name,
      shortName: shortName || registered.shortName,
      logo: logoFor(value.logoPath, registered),
    }
  }

  const resolvedName = name || code || NEUTRAL_ORG_NAME
  return {
    code,
    name: resolvedName,
    shortName: shortName || code || resolvedName,
    logo: logoFor(value.logoPath),
  }
}

/**
 * The mark a surface should draw for a resolved org.
 *
 * An org's own stored/registered logo wins. With no org at all the surface is
 * the deployment itself, so it carries the deployment mark. An org that exists
 * but has no logo returns `null`: the caller draws its text wordmark, never
 * another tenant's asset.
 */
export function brandMark(org: OrgBranding): BrandLogo | null {
  if (org.logo) return org.logo
  return org.code ? null : appLogo()
}

/**
 * Full name with the short code in parentheses, as printed on official forms.
 * Falls back to the name alone when no code is known.
 */
export function orgDisplayName(input?: string | OrgBrandingInput | null): string {
  const org = orgBranding(input)
  return org.code ? `${org.name} (${org.code})` : org.name
}

/**
 * Chrome/email label: "<short> Portal", or the plain label when there is no org
 * (so the neutral fallback never reads "Portal Portal").
 */
export function orgPortalLabel(input?: string | OrgBrandingInput | null): string {
  const org = orgBranding(input)
  return org.code ? `${org.shortName} Portal` : org.shortName
}

/** True when the org has a real mark rather than only a text wordmark. */
export function hasOrgBranding(input?: string | OrgBrandingInput | null): boolean {
  return orgBranding(input).logo !== null
}
