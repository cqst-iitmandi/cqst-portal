import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export type StampVariant =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'neutral'
  | 'info'

const variants: Record<StampVariant, string> = {
  pending: 'border-gold bg-gold-50 text-gold-700',
  approved: 'border-success bg-success-soft text-success',
  rejected: 'border-danger bg-danger-soft text-danger',
  neutral: 'border-line bg-paper text-ink-500',
  info: 'border-info bg-info-soft text-info',
}

export interface StatusStampProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: StampVariant
}

/** An ink stamp, not a pill: 1px border, 2px radius, uppercase mono label. */
export function StatusStamp({
  variant = 'neutral',
  className,
  children,
  ...props
}: StatusStampProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-xs border px-1.5 py-1 text-stamp',
        variants[variant],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  )
}
