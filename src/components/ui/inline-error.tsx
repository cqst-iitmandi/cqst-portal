import { RotateCcw, TriangleAlert } from 'lucide-react'
import Link from 'next/link'

import { buttonVariants } from './button'
import { cn } from '@/lib/utils'

export interface InlineErrorProps {
  title?: string
  description?: string
  /** Where "Try again" points. Omit to render the message alone. */
  retryHref?: string
  retryLabel?: string
  className?: string
}

/**
 * A failed read rendered inside the page, so the shell, the nav and the rest of
 * the screen stay usable. An error state must never look like an empty one
 * (audit 08 §11, §26).
 */
export function InlineError({
  title = 'This could not be loaded',
  description = 'Nothing has been changed. Try again; if it keeps failing, tell the CQST office.',
  retryHref,
  retryLabel = 'Try again',
  className,
}: InlineErrorProps) {
  return (
    <div
      role="alert"
      className={cn(
        'border-l-2 border-danger bg-danger-soft/40 px-5 py-4 text-[13px] leading-relaxed text-ink',
        className,
      )}
    >
      <p className="flex items-center gap-2 font-medium text-ink">
        <TriangleAlert
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-4 shrink-0 text-danger"
        />
        {title}
      </p>
      <p className="mt-1 text-[12px] text-ink-500">{description}</p>
      {retryHref ? (
        <Link
          href={retryHref}
          className={buttonVariants({
            variant: 'outline',
            size: 'sm',
            className: 'mt-3',
          })}
        >
          <RotateCcw aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {retryLabel}
        </Link>
      ) : null}
    </div>
  )
}
