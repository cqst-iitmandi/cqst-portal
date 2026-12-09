import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

/**
 * A quiet pulsing block. Shimmer gradients are deliberately not used — the
 * Ledger language allows no gradients at all.
 */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-xs bg-ink-100', className)}
      {...props}
    />
  )
}
