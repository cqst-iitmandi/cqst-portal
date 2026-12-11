import Image from 'next/image'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Institutional letterhead: IIT Mandi on the left, CQST on the right.
 *
 * Server Component — no client JS. Both marks keep their intrinsic aspect ratio
 * (fixed height, `w-auto`, `object-contain`) so nothing is ever stretched, and
 * the text block is allowed to wrap instead of pushing the page wide at 360px.
 *
 * The layout reacts to its own width (`@container`), not the viewport, because
 * the compact lockup lives in the 256px app rail while the full one spans a
 * page. `compact` is the rail/drawer/print size: smaller marks, the institute
 * name and address at stamp size, and the CQST wordmark — which already carries
 * the centre's name — in place of the full centre line.
 *
 * Pages owned by the onboarding/committee workstreams (`/join`, `/committee`)
 * should render `<BrandHeader />` at the top of their own layout or page, with
 * `actions` for a sign-in link. See `README.md` in this folder.
 */
export interface BrandHeaderProps {
  /** Smaller lockup for the app rail, mobile drawer and print headers. */
  compact?: boolean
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

const IIT_LOGO = {
  src: '/brand/iitmandi-logo.png',
  width: 3840,
  height: 3077,
} as const

const CQST_LOGO = {
  src: '/brand/cqst-logo.png',
  width: 681,
  height: 187,
} as const

const INSTITUTE_URL = 'https://www.iitmandi.ac.in'

/**
 * Marks only — for a bar that has already spent its width on controls (the
 * mobile topbar). Not a letterhead: the app rail, drawer and print headers use
 * `BrandHeader compact` instead.
 */
export function BrandMarks({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      <Image
        src={IIT_LOGO.src}
        alt="IIT Mandi"
        width={IIT_LOGO.width}
        height={IIT_LOGO.height}
        sizes="20px"
        draggable={false}
        className="h-4 w-auto select-none object-contain"
      />
      <span aria-hidden="true" className="h-3 w-px shrink-0 bg-line-strong" />
      <Image
        src={CQST_LOGO.src}
        alt="CQST"
        width={CQST_LOGO.width}
        height={CQST_LOGO.height}
        sizes="56px"
        draggable={false}
        className="h-3 w-auto select-none object-contain"
      />
    </span>
  )
}

export function BrandHeader({
  compact = false,
  actions,
  preload = false,
  className,
}: BrandHeaderProps) {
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
            src={IIT_LOGO.src}
            alt="IIT Mandi"
            width={IIT_LOGO.width}
            height={IIT_LOGO.height}
            preload={preload}
            sizes={compact ? '48px' : '(max-width: 640px) 56px, 72px'}
            draggable={false}
            className={cn(
              'shrink-0 select-none object-contain',
              compact ? 'h-9 w-auto' : 'h-11 w-auto sm:h-14',
            )}
          />

          <span className="flex min-w-0 flex-col justify-center gap-0.5">
            <span
              className={cn(
                'font-display font-semibold uppercase text-ink',
                compact
                  ? 'text-[9.5px] leading-[1.15] tracking-[0.055em]'
                  : 'text-[11px] leading-tight tracking-[0.09em] sm:text-[13px]',
              )}
            >
              Indian Institute of Technology Mandi
            </span>
            <span
              className={cn(
                'font-mono uppercase text-ink-500',
                compact
                  ? 'text-[7.5px] leading-tight tracking-[0.05em]'
                  : 'text-[9px] leading-tight tracking-[0.08em] sm:text-[10px]',
              )}
            >
              Mandi - 175 001 (H.P.), India
            </span>
            <span
              className={cn(
                'font-mono text-gold-700 transition-colors duration-150 group-hover:text-gold-600',
                compact
                  ? 'text-[7.5px] leading-tight tracking-[0.03em]'
                  : 'text-[9px] leading-tight tracking-[0.03em] sm:text-[10px]',
              )}
            >
              www.iitmandi.ac.in
            </span>
          </span>
        </a>

        {/* Centre mark and optional page actions. */}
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
            <Image
              src={CQST_LOGO.src}
              alt="CQST"
              width={CQST_LOGO.width}
              height={CQST_LOGO.height}
              preload={preload}
              sizes={compact ? '72px' : '(max-width: 640px) 120px, 152px'}
              draggable={false}
              className={cn(
                'shrink-0 select-none object-contain',
                compact ? 'h-4 w-auto' : 'h-8 w-auto sm:h-10',
              )}
            />
            <div className={cn('min-w-0', !compact && 'sm:text-right')}>
              {compact ? (
                <span className="sr-only">
                  Centre for Quantum Science and Technologies
                </span>
              ) : (
                <p className="font-display text-[10.5px] leading-snug text-ink sm:text-[11.5px]">
                  Centre for Quantum Science and Technologies
                </p>
              )}
              {compact ? (
                <p className="whitespace-nowrap font-mono text-[7.5px] font-medium uppercase leading-none tracking-[0.12em] text-gold-700">
                  CQST Portal
                </p>
              ) : (
                <p className="text-stamp text-gold-700">CQST Portal</p>
              )}
            </div>
          </div>

          {actions ? (
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              {actions}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  )
}
