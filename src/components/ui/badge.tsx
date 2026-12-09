import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

/** A small neutral count or label. Status belongs in `StatusStamp`. */
export function Badge({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-line bg-paper px-1.5 font-mono text-[11px] leading-none tnum text-ink-500',
        className,
      )}
      {...props}
    />
  )
}
