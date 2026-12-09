import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { cn } from '@/lib/utils'

export interface ApprovalCardProps {
  reference: string
  title: string
  requester: string
  designation: string
  dates: string
  days: number
  submitted: string
  status: StampVariant
  statusLabel?: string
  href?: string
  className?: string
}

export function ApprovalCard({
  reference,
  title,
  requester,
  designation,
  dates,
  days,
  submitted,
  status,
  statusLabel,
  href,
  className,
}: ApprovalCardProps) {
  return (
    <article
      className={cn(
        'hairline rounded-sm bg-surface p-4 transition-colors duration-150 hover:border-line-strong',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[11px] tracking-wide text-ink-400">
            {reference}
          </p>
          <h3 className="mt-1 truncate font-display text-base leading-snug text-ink">
            {title}
          </h3>
        </div>
        <StatusStamp variant={status}>
          {statusLabel ?? status}
        </StatusStamp>
      </div>

      <p className="mt-2 text-[13px] text-ink-500">
        {requester}
        <span aria-hidden="true" className="mx-1.5 text-ink-300">
          ·
        </span>
        {designation}
      </p>

      <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3">
        <div>
          <dt className="text-stamp text-ink-300">Dates</dt>
          <dd className="mt-1 text-[12px] text-ink-700">{dates}</dd>
        </div>
        <div>
          <dt className="text-stamp text-ink-300">Days</dt>
          <dd className="mt-1 font-mono text-[13px] tnum text-ink">{days}</dd>
        </div>
        <div>
          <dt className="text-stamp text-ink-300">Submitted</dt>
          <dd className="mt-1 text-[12px] text-ink-700">{submitted}</dd>
        </div>
      </dl>

      {href ? (
        <div className="mt-3 flex justify-end">
          <Link
            href={href}
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
          >
            Review request
            <ArrowRight
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-3.5"
            />
          </Link>
        </div>
      ) : null}
    </article>
  )
}
