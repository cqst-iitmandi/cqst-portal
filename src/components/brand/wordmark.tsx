import Image from 'next/image'
import { orgBranding } from '@/lib/branding'
import { cn } from '@/lib/utils'

export interface WordmarkProps {
  /**
   * `full` is the primary lockup; `mark` is the same wordmark at a compact
   * size for tight rails and mobile headers.
   */
  variant?: 'full' | 'mark'
  /** `org_units.code` of the active org; unregistered orgs render as text. */
  orgCode?: string | null
  /** `org_units.name` when the caller resolved the row. */
  orgName?: string | null
  /** `org_units.logo_path`; absent means the text wordmark. */
  orgLogoPath?: string | null
  className?: string
  /**
   * Preload the mark. Next 16 renamed `next/image`'s `priority` prop to
   * `preload`, and this component follows the shell.
   */
  preload?: boolean
}

const heights: Record<NonNullable<WordmarkProps['variant']>, string> = {
  full: 'h-8 w-auto',
  mark: 'h-5 w-auto',
}

/**
 * The active org's wordmark.
 *
 * An org with a stored mark renders the image; every other org renders its name
 * as type. Nothing here falls back to another tenant's asset: an unknown org is
 * its own label, never CQST's.
 */
export function Wordmark({
  variant = 'full',
  orgCode,
  orgName,
  orgLogoPath,
  className,
  preload = false,
}: WordmarkProps) {
  const org = orgBranding({ code: orgCode, name: orgName, logoPath: orgLogoPath })

  if (!org.logo) {
    return (
      <span
        className={cn(
          'block font-display leading-none font-semibold tracking-[0.08em] text-ink uppercase select-none',
          variant === 'full' ? 'text-[16px]' : 'text-[12px]',
          className,
        )}
      >
        {org.shortName}
      </span>
    )
  }

  return (
    <Image
      src={org.logo.src}
      alt={`${org.shortName} — ${org.name}`}
      width={org.logo.width}
      height={org.logo.height}
      preload={preload}
      sizes="(max-width: 640px) 180px, 260px"
      className={cn('block select-none', heights[variant], className)}
    />
  )
}
