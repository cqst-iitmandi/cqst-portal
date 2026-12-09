import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type TooltipSide = 'top' | 'bottom'

export interface TooltipProps {
  content: ReactNode
  children: ReactNode
  side?: TooltipSide
  className?: string
}

const positions: Record<TooltipSide, string> = {
  top: 'bottom-full left-1/2 mb-2 -translate-x-1/2',
  bottom: 'top-full left-1/2 mt-2 -translate-x-1/2',
}

/**
 * CSS-only tooltip: appears on hover and on keyboard focus within the trigger.
 * No JavaScript, no portal, no library.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  className,
}: TooltipProps) {
  return (
    <span className={cn('group relative inline-flex', className)}>
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 w-max max-w-56 rounded-xs border border-line bg-surface px-2 py-1 text-[12px] leading-snug text-ink opacity-0 shadow-lift transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100',
          positions[side],
        )}
      >
        {content}
      </span>
    </span>
  )
}
