import { cn } from '@/lib/utils'

export interface BalanceMeterProps {
  used: number
  pending: number
  available: number
  total: number
  className?: string
}

interface LegendItem {
  label: string
  value: number
  swatch: string
}

/**
 * A thin horizontal ruler, not a donut: every day in the entitlement is one
 * segment, filled in order — used, pending, then available.
 */
export function BalanceMeter({
  used,
  pending,
  available,
  total,
  className,
}: BalanceMeterProps) {
  const segments = Array.from({ length: total }, (_, index) => {
    if (index < used) return 'used'
    if (index < used + pending) return 'pending'
    return 'available'
  })

  const legend: readonly LegendItem[] = [
    { label: 'Used', value: used, swatch: 'bg-ink' },
    { label: 'Pending', value: pending, swatch: 'bg-gold' },
    { label: 'Available', value: available, swatch: 'border border-line bg-surface' },
  ]

  return (
    <div className={className}>
      <div aria-hidden="true" className="flex gap-px">
        {segments.map((state, index) => (
          <span
            key={index}
            className={cn(
              'h-2 flex-1',
              state === 'used'
                ? 'bg-ink'
                : state === 'pending'
                  ? 'bg-gold'
                  : 'bg-ink-100',
            )}
          />
        ))}
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-3">
        {legend.map((item) => (
          <div key={item.label}>
            <dt className="flex items-center gap-1.5 text-stamp text-ink-400">
              <span
                aria-hidden="true"
                className={cn('size-2 shrink-0', item.swatch)}
              />
              {item.label}
            </dt>
            <dd className="mt-1.5 font-mono text-xl leading-none tnum text-ink">
              {item.value}
              <span className="ml-1 text-[11px] font-normal text-ink-400">
                d
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
