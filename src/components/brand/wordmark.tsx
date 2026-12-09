import Image from 'next/image'
import { cn } from '@/lib/utils'

const LOGO_WIDTH = 681
const LOGO_HEIGHT = 187

export interface WordmarkProps {
  /**
   * `full` is the primary lockup; `mark` is the same wordmark at a compact
   * size for tight rails and mobile headers. The supplied asset is a single
   * wordmark (there is no separate square glyph), so both variants use it.
   */
  variant?: 'full' | 'mark'
  className?: string
  priority?: boolean
}

const heights: Record<NonNullable<WordmarkProps['variant']>, string> = {
  full: 'h-8 w-auto',
  mark: 'h-5 w-auto',
}

export function Wordmark({
  variant = 'full',
  className,
  priority = false,
}: WordmarkProps) {
  return (
    <Image
      src="/brand/cqst-logo.png"
      alt="CQST — Centre for Quantum Science and Technologies, IIT Mandi"
      width={LOGO_WIDTH}
      height={LOGO_HEIGHT}
      priority={priority}
      sizes="(max-width: 640px) 180px, 260px"
      className={cn('block select-none', heights[variant], className)}
    />
  )
}
