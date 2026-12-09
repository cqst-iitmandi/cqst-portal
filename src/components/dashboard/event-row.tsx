import { cn } from '@/lib/utils'

export interface EventRowProps {
  day: string
  month: string
  title: string
  kind: string
  time: string
  venue: string
  className?: string
}

export function EventRow({
  day,
  month,
  title,
  kind,
  time,
  venue,
  className,
}: EventRowProps) {
  return (
    <div className={cn('flex gap-4 py-3', className)}>
      <div className="w-11 shrink-0 border-r border-line pr-3 text-right">
        <p className="font-mono text-xl leading-none tnum text-ink">{day}</p>
        <p className="mt-1 text-stamp text-ink-400">{month}</p>
      </div>

      <div className="min-w-0">
        <p className="truncate text-[13px] font-medium text-ink">{title}</p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
          <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-gold-700">
            {kind}
          </span>
          <span aria-hidden="true" className="mx-1.5 text-ink-300">
            ·
          </span>
          {time}
          <span aria-hidden="true" className="mx-1.5 text-ink-300">
            ·
          </span>
          {venue}
        </p>
      </div>
    </div>
  )
}
