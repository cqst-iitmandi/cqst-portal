import type { ReactNode } from 'react'
import { CircuitMark } from '@/components/brand/circuit-mark'
import { cn } from '@/lib/utils'

export interface CircuitRuleProps {
  label?: ReactNode
  className?: string
}

/**
 * A hairline rule closed at both ends by the logotype's circuit motif.
 * The marks and the label are dropped/truncated on narrow screens — a `nowrap`
 * label plus two fixed-width marks is the classic source of horizontal scroll.
 */
export function CircuitRule({ label, className }: CircuitRuleProps) {
  return (
    <div className={cn('flex min-w-0 items-center gap-3 sm:gap-4', className)}>
      <CircuitMark className="hidden h-3 w-auto shrink-0 text-ink-300 sm:block" />
      <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-line" />
      {label ? (
        <span className="text-stamp min-w-0 truncate text-center text-ink-400">
          {label}
        </span>
      ) : null}
      <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-line" />
      <CircuitMark
        className="hidden h-3 w-auto shrink-0 text-ink-300 sm:block"
        mirrored
      />
    </div>
  )
}
