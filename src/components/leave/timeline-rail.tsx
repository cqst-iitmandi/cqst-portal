import { cn } from '@/lib/utils'

export interface TimelineStep {
  id: string
  label: string
  actor?: string
  actorRole?: string
  at?: string
  state: 'done' | 'current' | 'upcoming' | 'rejected'
  note?: string
  /** First 8 characters of the signature hash for this decision. */
  hash?: string
}

export interface TimelineRailProps {
  steps: readonly TimelineStep[]
  className?: string
}

const dot: Record<TimelineStep['state'], string> = {
  done: 'border-success bg-success',
  current: 'border-gold bg-paper',
  upcoming: 'border-line-strong bg-paper',
  rejected: 'border-danger bg-danger',
}

/**
 * The approval trail. One node per stage, joined by a hairline, with the
 * decision, actor and hash prefix. Read top to bottom, oldest first.
 */
export function TimelineRail({ steps, className }: TimelineRailProps) {
  return (
    <ol className={cn('space-y-0', className)}>
      {steps.map((step, index) => {
        const last = index === steps.length - 1
        return (
          <li key={step.id} className="relative flex gap-4 pb-6 last:pb-0">
            {!last ? (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute top-3 left-[5px] h-full w-px',
                  step.state === 'done' ? 'bg-success/30' : 'bg-line',
                )}
              />
            ) : null}

            <span
              aria-hidden="true"
              className={cn(
                'relative z-10 mt-1 size-[11px] shrink-0 rounded-full border-2',
                dot[step.state],
              )}
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p
                  className={cn(
                    'text-[13px] font-medium',
                    step.state === 'upcoming' ? 'text-ink-400' : 'text-ink',
                  )}
                >
                  {step.label}
                </p>
                {step.at ? (
                  <p className="tnum shrink-0 font-mono text-[11px] text-ink-400">
                    {step.at}
                  </p>
                ) : null}
              </div>

              {step.actor ? (
                <p className="mt-0.5 text-[12px] text-ink-500">
                  {step.actor}
                  {step.actorRole ? (
                    <span className="text-ink-400"> · {step.actorRole}</span>
                  ) : null}
                </p>
              ) : null}

              {step.note ? (
                <p className="mt-1.5 border-l-2 border-line pl-3 text-[12px] leading-relaxed text-ink-600">
                  {step.note}
                </p>
              ) : null}

              {step.hash ? (
                <p className="mt-1.5 font-mono text-[10px] tracking-wide text-ink-300">
                  signature {step.hash}
                </p>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
