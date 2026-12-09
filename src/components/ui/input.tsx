import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

const control =
  'w-full rounded-xs border border-line bg-surface text-sm text-ink placeholder:text-ink-300 transition-colors duration-150 hover:border-line-strong focus:border-gold disabled:cursor-not-allowed disabled:bg-ink-50 disabled:text-ink-400'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input({ className, invalid = false, ...props }, ref) {
    return (
      <input
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cn(
          control,
          'h-10 px-3',
          invalid && 'border-danger focus:border-danger',
          className,
        )}
        {...props}
      />
    )
  },
)

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea({ className, invalid = false, rows = 4, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        rows={rows}
        aria-invalid={invalid || undefined}
        className={cn(
          control,
          'min-h-24 resize-y px-3 py-2 leading-relaxed',
          invalid && 'border-danger focus:border-danger',
          className,
        )}
        {...props}
      />
    )
  },
)
