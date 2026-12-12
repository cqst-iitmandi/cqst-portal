import Image from 'next/image'
import { orgBranding } from '@/lib/branding'
import { cn } from '@/lib/utils'

export interface WordmarkProps {
  /**
   * `full` is the primary lockup; `mark` is the same wordmark at a compact
   * size for tight rails and mobile headers. The supplied asset is a single
   * wordmark (there is no separate square glyph), so both variants use it.
   */
  variant?: 'full' | 'mark'
  /** Active org code; CQST when omitted. */
  orgCode?: string | null
  className?: string
  priority?: boolean
}

const heights: Record<NonNullable<WordmarkProps['variant']>, string> = {
  full: 'h-8 w-auto',
  mark: 'h-5 w-auto',
}

export function Wordmark({
  variant = 'full',
  orgCode,
  className,
  priority = false,
}: WordmarkProps) {
  const org = orgBranding(orgCode)
  return (
    <Image
      src={org.logo.src}
      alt={`${org.shortName} — ${org.name}`}
      width={org.logo.width}
      height={org.logo.height}
      priority={priority}
      sizes="(max-width: 640px) 180px, 260px"
      className={cn('block select-none', heights[variant], className)}
    />
  )
}
