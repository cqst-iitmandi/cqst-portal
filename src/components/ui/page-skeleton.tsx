import { Skeleton } from './skeleton'
import { cn } from '@/lib/utils'

export type SkeletonVariant = 'list' | 'cards' | 'table' | 'calendar' | 'chat' | 'kpi'

export interface PageSkeletonProps {
  variant?: SkeletonVariant
  /** Rows/cards to draw in the body. */
  rows?: number
  className?: string
}

/**
 * Route-level loading state. It mirrors the shape of a real page header and
 * body so a slow navigation paints the frame immediately instead of a blank
 * column (audit 08 §11).
 *
 * The blocks are `aria-hidden`; the live region carries the only announcement,
 * so a screen reader hears "Loading" once rather than a list of empty boxes.
 */
export function PageSkeleton({
  variant = 'list',
  rows = 6,
  className,
}: PageSkeletonProps) {
  return (
    <div role="status" aria-live="polite" className={cn('space-y-6', className)}>
      <span className="sr-only">Loading…</span>

      <div className="border-b border-line pb-6">
        <Skeleton className="h-2.5 w-24" />
        <Skeleton className="mt-3 h-8 w-64 max-w-full" />
        <Skeleton className="mt-3 h-3 w-full max-w-xl" />
        <Skeleton className="mt-2 h-3 w-2/3 max-w-md" />
      </div>

      <SkeletonBody variant={variant} rows={rows} />
    </div>
  )
}

function SkeletonBody({ variant, rows }: { variant: SkeletonVariant; rows: number }) {
  if (variant === 'cards') {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="rounded-sm border border-line bg-surface p-4">
            <Skeleton className="size-9 rounded-full" />
            <Skeleton className="mt-3 h-3.5 w-2/3" />
            <Skeleton className="mt-2 h-2.5 w-1/2" />
            <Skeleton className="mt-4 h-2.5 w-full" />
          </div>
        ))}
      </div>
    )
  }

  if (variant === 'table') {
    return (
      <div className="overflow-hidden rounded-sm border border-line bg-surface">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <Skeleton className="h-2.5 w-32" />
          <Skeleton className="ml-auto h-2.5 w-16" />
        </div>
        <div className="divide-y divide-line">
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="flex items-center gap-3 px-4 py-3">
              <Skeleton className="size-7 rounded-full" />
              <Skeleton className="h-2.5 w-1/3" />
              <Skeleton className="ml-auto h-2.5 w-20" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (variant === 'calendar') {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-8 w-52" />
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: 35 }, (_, index) => (
            <Skeleton key={index} className="h-20" />
          ))}
        </div>
      </div>
    )
  }

  if (variant === 'chat') {
    return (
      <div className="grid gap-6 md:grid-cols-3">
        <div className="space-y-2 rounded-sm border border-line bg-surface p-3">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-10" />
          ))}
        </div>
        <div className="space-y-3 rounded-sm border border-line bg-surface p-4 md:col-span-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-14" />
          ))}
          <Skeleton className="h-10" />
        </div>
      </div>
    )
  }

  if (variant === 'kpi') {
    return (
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="rounded-sm border border-line bg-surface p-4">
              <Skeleton className="h-2.5 w-20" />
              <Skeleton className="mt-3 h-7 w-16" />
              <Skeleton className="mt-3 h-2.5 w-full" />
            </div>
          ))}
        </div>
        <div className="space-y-2">
          {Array.from({ length: rows }, (_, index) => (
            <Skeleton key={index} className="h-11" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="rounded-sm border border-line bg-surface px-4 py-3">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="mt-2 h-2.5 w-2/3" />
        </div>
      ))}
    </div>
  )
}
