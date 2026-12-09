import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface KpiTileProps {
  label: string
  value: string | number
  unit?: string
  detail?: string
  icon?: LucideIcon
  className?: string
}

export function KpiTile({
  label,
  value,
  unit,
  detail,
  icon: Icon,
  className,
}: KpiTileProps) {
  return (
    <div className={cn('hairline rounded-sm bg-surface p-4', className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-stamp text-ink-400">{label}</p>
        {Icon ? (
          <Icon
            aria-hidden="true"
            strokeWidth={1.5}
            className="size-4 shrink-0 text-ink-300"
          />
        ) : null}
      </div>

      <p className="mt-4 flex items-baseline gap-1 font-mono text-3xl leading-none tnum text-ink">
        {value}
        {unit ? (
          <span className="text-[12px] font-normal text-ink-400">{unit}</span>
        ) : null}
      </p>

      {detail ? (
        <p className="mt-1.5 text-[12px] leading-relaxed text-ink-500">
          {detail}
        </p>
      ) : null}
    </div>
  )
}
