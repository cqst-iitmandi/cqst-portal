import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface SeparatorProps extends HTMLAttributes<HTMLDivElement> {
  label?: ReactNode
}

export function Separator({ label, className, ...props }: SeparatorProps) {
  return (
    <div
      role="separator"
      className={cn('flex items-center gap-3', className)}
      {...props}
    >
      <span aria-hidden="true" className="h-px flex-1 bg-line" />
      {label ? (
        <span className="text-stamp text-ink-300">{label}</span>
      ) : null}
      <span aria-hidden="true" className="h-px flex-1 bg-line" />
    </div>
  )
}
