import { forwardRef, type InputHTMLAttributes } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  className?: string
}

/**
 * 16px square with a gold fill and navy check. Always give it an accessible
 * name, either with `aria-label` or by wrapping it in a `<label>`.
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  function Checkbox({ className, ...props }, ref) {
    return (
      <span className={cn('relative inline-flex size-4 shrink-0', className)}>
        <input
          ref={ref}
          type="checkbox"
          className="peer size-4 cursor-pointer appearance-none rounded-xs border border-line-strong bg-surface transition-colors duration-150 checked:border-gold checked:bg-gold disabled:cursor-not-allowed disabled:opacity-55"
          {...props}
        />
        <Check
          aria-hidden="true"
          strokeWidth={3}
          className="pointer-events-none absolute inset-0 m-auto size-3 text-ink-900 opacity-0 transition-opacity duration-150 peer-checked:opacity-100"
        />
      </span>
    )
  },
)
