import Image from 'next/image'
import type { ReactNode } from 'react'
import {
  INSTITUTE_BRAND,
  appDisplayName,
  brandMark,
  compactMark,
  orgBranding,
  type OrgBranding,
} from '@/lib/branding'
import { cn } from '@/lib/utils'

/**
 * Institutional letterhead: IIT Mandi on the left, the active org on the right.
 *
 * Server Component — no client JS. Both marks keep their intrinsic aspect ratio
 * (fixed height, `w-auto`, `object-contain`) so nothing is ever stretched, and
 * the text block is allowed to wrap instead of pushing the page wide at 360px.
 *
 * The layout reacts to its own width (`@container`), not the viewport, because
 * the compact lockup lives in the 256px app rail while the full one spans a
 * page. `compact` is the rail/drawer/print size: smaller marks, the institute
 * name and address at stamp size, and the org wordmark — which already carries
 * the org's short name — in place of the full line.
 *
 * IIT Mandi is the common mark everywhere; the right-hand block is the org the
 * caller passes. There is no default tenant: with no code the block is the
 * deployment wordmark (see `appDisplayName()`), and an org with no stored mark
 * renders its name as text rather than borrowing another org's logo.
 * Pages owned by the onboarding/committee workstreams (`/join`, `/committee`)
 * should render `<BrandHeader />` at the top of their own layout or page, with
 * `actions` for a sign-in link. See `README.md` in this folder.
 */
export interface BrandHeaderProps {
  /** Smaller lockup for the app rail, mobile drawer and print headers. */
  compact?: boolean
  /** `org_units.code` of the active org; unregistered orgs render as text. */
  orgCode?: string | null
  /** `org_units.name` when the caller resolved the row. */
  orgName?: string | null
  /** `org_units.logo_path`; absent means the text wordmark. */
  orgLogoPath?: string | null
  /** Right-hand slot: sign-in link, back link or page actions. */
  actions?: ReactNode
  /**
   * Preload the marks. Set this only on the first screen of a public flow
   * (sign-in, recovery), where the header is the largest paint.
   *
   * Next 16 renamed `next/image`'s `priority` prop to `preload`.
   */
  preload?: boolean
  className?: string
}

const INSTITUTE_URL = INSTITUTE_BRAND.url

/**
 * The wordmark, drawn from type. Used for every org without a stored mark, so a
 * white-label deployment never shows another tenant's logo. The optional accent
 * is the same flourish the registered CQST mark carries.
 */
function TextWordmark({ org, className }: { org: OrgBranding; className?: string }) {
  const label = org.shortName
  const accent = org.wordmarkAccent
  const hasAccent = accent !== undefined && accent >= 0 && accent < label.length

  return (
    <span
      className={cn(
        'block min-w-0 font-display leading-none font-semibold tracking-[0.08em] text-ink uppercase select-none',
        className,
      )}
    >
      {hasAccent ? (
        <>
          {label.slice(0, accent)}
          <span className="text-gold-700">{label.charAt(accent)}</span>
          {label.slice(accent + 1)}
        </>
      ) : (
        label
      )}
    </span>
  )
}

/**
 * Marks only — for a bar that has already spent its width on controls (the
 * mobile topbar). Not a letterhead: the app rail, drawer and print headers use
 * `BrandHeader compact` instead.
 */
export function BrandMarks({
  className,
  orgCode,
  orgName,
  orgLogoPath,
}: {
  className?: string
  orgCode?: string | null
  orgName?: string | null
  orgLogoPath?: string | null
}) {
  const org = orgBranding({ code: orgCode, name: orgName, logoPath: orgLogoPath })
  // No active org means the deployment itself (sign-in, a token page, a
  // platform-only account). Use the deployment mark; an org that exists but has
  // no stored logo keeps its text wordmark instead of borrowing this one.
  const mark = brandMark(org)
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      {mark ? (
        org.website ? (
          <a href={org.website} target="_blank" rel="noreferrer" aria-label={`${org.shortName} website`}>
            <Image
              src={mark.src}
              alt={org.logo ? org.shortName : appDisplayName()}
              width={mark.width}
              height={mark.height}
              sizes="72px"
              draggable={false}
              className="h-5 w-auto object-contain select-none"
            />
          </a>
        ) : (
          <Image
            src={mark.src}
            alt={org.logo ? org.shortName : appDisplayName()}
            width={mark.width}
            height={mark.height}
            sizes="72px"
            draggable={false}
            className="h-5 w-auto object-contain select-none"
          />
        )
      ) : (
        <TextWordmark org={org} className="text-[11px] text-ink-600" />
      )}
      <span aria-hidden="true" className="h-3 w-px shrink-0 bg-line-strong" />
      <Image
        src={INSTITUTE_BRAND.logo.src}
        alt={INSTITUTE_BRAND.name}
        width={INSTITUTE_BRAND.logo.width}
        height={INSTITUTE_BRAND.logo.height}
        sizes="20px"
        draggable={false}
        className="h-3.5 w-auto object-contain select-none"
      />
    </span>
  )
}

export function BrandHeader({
  compact = false,
  orgCode,
  orgName,
  orgLogoPath,
  actions,
  preload = false,
  className,
}: BrandHeaderProps) {
  const org = orgBranding({ code: orgCode, name: orgName, logoPath: orgLogoPath })
  const mark = compact ? compactMark(org) : brandMark(org)
  // The wordmark already says the short name, so the full-name line is only
  // worth a row when it adds something (a real mark, or a longer legal name).
  const showNameLine = mark !== null || org.name !== org.shortName
  // "<short> Portal" only describes an actual org; a deployment wordmark or a
  // bare code does not need the suffix.
  const portalLabel = org.code ? `${org.shortName} Portal` : null

  // Dashboard rail / mobile drawer: the active centre is the primary brand
  // (this is the CQST portal) and IIT Mandi is the secondary institutional line.
  if (compact) {
    const portalMark = brandMark(org)
    return (
      <header
        className={cn(
          '@container w-full min-w-0 text-ink print:break-inside-avoid',
          className,
        )}
      >
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {portalMark ? (
              org.website ? (
                <a
                  href={org.website}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${org.shortName} website`}
                  className="shrink-0 rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                >
                  <Image
                    src={portalMark.src}
                    alt={org.logo ? `${org.shortName} official logo` : appDisplayName()}
                    width={portalMark.width}
                    height={portalMark.height}
                    preload={preload}
                    sizes="128px"
                    draggable={false}
                    className="h-9 w-auto object-contain select-none"
                  />
                </a>
              ) : (
                <Image
                  src={portalMark.src}
                  alt={org.logo ? `${org.shortName} official logo` : appDisplayName()}
                  width={portalMark.width}
                  height={portalMark.height}
                  preload={preload}
                  sizes="128px"
                  draggable={false}
                  className="h-9 w-auto shrink-0 object-contain select-none"
                />
              )
            ) : (
              <TextWordmark org={org} className="text-[15px]" />
            )}
            <div className="min-w-0">
              {org.website ? (
                <a
                  href={org.website}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xs font-display text-[13px] leading-tight font-semibold text-ink hover:text-gold-700"
                >
                  {org.name}
                </a>
              ) : (
                <p className="font-display text-[13px] leading-tight font-semibold text-ink">
                  {org.name}
                </p>
              )}
              {portalLabel ? (
                <p className="mt-0.5 font-mono text-[8px] leading-none font-medium tracking-[0.12em] whitespace-nowrap text-gold-700 uppercase">
                  {portalLabel}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 border-t border-line pt-2">
            <Image
              src={INSTITUTE_BRAND.logo.src}
              alt={INSTITUTE_BRAND.name}
              width={INSTITUTE_BRAND.logo.width}
              height={INSTITUTE_BRAND.logo.height}
              sizes="32px"
              draggable={false}
              className="h-4 w-auto shrink-0 object-contain select-none"
            />
            <span className="min-w-0">
              <span className="block truncate font-display text-[8px] leading-tight font-semibold tracking-[0.05em] text-ink-500 uppercase">
                {INSTITUTE_BRAND.name}
              </span>
              <span className="block truncate font-mono text-[7px] leading-tight tracking-[0.04em] text-ink-400 uppercase">
                {INSTITUTE_BRAND.address}
              </span>
            </span>
          </div>
          {actions ? (
            <div className="flex min-w-0 shrink-0 items-center gap-2">{actions}</div>
          ) : null}
        </div>
      </header>
    )
  }

  return (
    <header
      className={cn(
        '@container w-full min-w-0 text-ink print:break-inside-avoid',
        className,
      )}
    >
      <div
        className={cn(
          'flex min-w-0',
          compact
            ? 'flex-col gap-2 @md:flex-row @md:items-center @md:justify-between @md:gap-6'
            : 'flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-8',
        )}
      >
        {/* Institution — the whole block is the link to the institute site. */}
        <a
          href={INSTITUTE_URL}
          target="_blank"
          rel="noreferrer"
          className={cn(
            'group flex min-w-0 items-center rounded-xs',
            compact ? 'gap-2' : 'gap-3 sm:gap-4',
          )}
        >
          <Image
            src={INSTITUTE_BRAND.logo.src}
            alt={INSTITUTE_BRAND.name}
            width={INSTITUTE_BRAND.logo.width}
            height={INSTITUTE_BRAND.logo.height}
            preload={preload}
            sizes={compact ? '48px' : '(max-width: 640px) 56px, 72px'}
            draggable={false}
            className={cn(
              'shrink-0 object-contain select-none',
              compact ? 'h-9 w-auto' : 'h-11 w-auto sm:h-14',
            )}
          />

          <span className="flex min-w-0 flex-col justify-center gap-0.5">
            <span
              className={cn(
                'font-display font-semibold text-ink uppercase',
                compact
                  ? 'text-[9.5px] leading-[1.15] tracking-[0.055em]'
                  : 'text-[11px] leading-tight tracking-[0.09em] sm:text-[13px]',
              )}
            >
              {INSTITUTE_BRAND.name}
            </span>
            <span
              className={cn(
                'font-mono text-ink-500 uppercase',
                compact
                  ? 'text-[7.5px] leading-tight tracking-[0.05em]'
                  : 'text-[9px] leading-tight tracking-[0.08em] sm:text-[10px]',
              )}
            >
              {INSTITUTE_BRAND.address}
            </span>
            <span
              className={cn(
                'font-mono text-gold-700 transition-colors duration-150 group-hover:text-gold-600',
                compact
                  ? 'text-[7.5px] leading-tight tracking-[0.03em]'
                  : 'text-[9px] leading-tight tracking-[0.03em] sm:text-[10px]',
              )}
            >
              {INSTITUTE_BRAND.website}
            </span>
          </span>
        </a>

        {/* Operational mark and optional page actions. */}
        <div
          className={cn(
            'flex min-w-0 items-center',
            compact
              ? 'justify-between gap-3 border-t border-line pt-2 @md:w-auto @md:shrink-0 @md:justify-end @md:border-0 @md:pt-0'
              : 'justify-between gap-3 sm:justify-end sm:gap-4',
          )}
        >
          <div
            className={cn(
              'flex min-w-0 items-center',
              compact ? 'gap-2 @md:gap-2.5' : 'gap-3 sm:flex-row-reverse',
            )}
          >
            {mark ? (
              org.website ? (
                <a
                  href={org.website}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${org.shortName} website`}
                  className="shrink-0 rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                >
                  <Image
                    src={mark.src}
                    alt={org.logo ? org.shortName : appDisplayName()}
                    width={mark.width}
                    height={mark.height}
                    preload={preload}
                    sizes={compact ? '72px' : '(max-width: 640px) 120px, 152px'}
                    draggable={false}
                    className={cn(
                      'shrink-0 object-contain select-none',
                      compact ? 'h-4 w-auto' : 'h-8 w-auto sm:h-10',
                    )}
                  />
                </a>
              ) : (
                <Image
                  src={mark.src}
                  alt={org.logo ? org.shortName : appDisplayName()}
                  width={mark.width}
                  height={mark.height}
                  preload={preload}
                  sizes={compact ? '72px' : '(max-width: 640px) 120px, 152px'}
                  draggable={false}
                  className={cn(
                    'shrink-0 object-contain select-none',
                    compact ? 'h-4 w-auto' : 'h-8 w-auto sm:h-10',
                  )}
                />
              )
            ) : (
              <TextWordmark
                org={org}
                className={compact ? 'text-[11px]' : 'text-[14px] sm:text-[16px]'}
              />
            )}
            {showNameLine || portalLabel ? (
              <div className={cn('min-w-0', !compact && 'sm:text-right')}>
                {showNameLine ? (
                  compact ? (
                    <span className="sr-only">{org.name}</span>
                  ) : (
                    <p className="font-display text-[10.5px] leading-snug text-ink sm:text-[11.5px]">
                      {org.name}
                    </p>
                  )
                ) : null}
                {portalLabel ? (
                  compact ? (
                    <p className="font-mono text-[7.5px] leading-none font-medium tracking-[0.12em] whitespace-nowrap text-gold-700 uppercase">
                      {portalLabel}
                    </p>
                  ) : (
                    <p className="text-stamp text-gold-700">{portalLabel}</p>
                  )
                ) : null}
              </div>
            ) : null}
          </div>

          {actions ? (
            <div className="flex min-w-0 shrink-0 items-center gap-2">{actions}</div>
          ) : null}
        </div>
      </div>
    </header>
  )
}
