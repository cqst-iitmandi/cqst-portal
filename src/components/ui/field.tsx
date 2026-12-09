import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface FieldProps {
  /** Base id; also used for the label's `htmlFor`. */
  id: string
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  className?: string
  children: ReactNode
}

/**
 * Label / hint / error shell. The control keeps its own `id`, and callers wire
 * `aria-describedby` with `fieldDescribedBy()` so ids can never drift.
 */
export function Field({
  id,
  label,
  hint,
  error,
  required = false,
  className,
  children,
}: FieldProps) {
  const hintId = `${id}-hint`
  const errorId = `${id}-error`

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label
        htmlFor={id}
        className="flex items-baseline gap-1 text-[13px] font-medium text-ink"
      >
        {label}
        {required ? (
          <>
            <span aria-hidden="true" className="text-danger">
              *
            </span>
            <span className="sr-only"> (required)</span>
          </>
        ) : null}
      </label>

      {children}

      {hint && !error ? (
        <p id={hintId} className="text-[12px] leading-relaxed text-ink-400">
          {hint}
        </p>
      ) : null}

      {error ? (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-[12px] leading-relaxed text-danger"
        >
          <CircleAlert
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0"
            strokeWidth={1.75}
          />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  )
}

export interface FieldDescribedByOptions {
  hint?: boolean
  error?: boolean
}

function fieldDescribedBy(id: string, options: FieldDescribedByOptions = {}) {
  const ids: string[] = []
  if (options.hint && !options.error) ids.push(`${id}-hint`)
  if (options.error) ids.push(`${id}-error`)
  return ids.length > 0 ? ids.join(' ') : undefined
}

export { fieldDescribedBy }
