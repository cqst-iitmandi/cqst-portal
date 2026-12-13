import { NOTIFICATIONS_COPY } from '@/components/notifications/copy'
import type { DeliveryMetrics } from '@/server/actions/notifications'

/**
 * Aggregate mail-delivery state for office/chair/platform-owner.
 *
 * Counts only: the component never receives an address, subject or body. A
 * backlog and a bounce count are the two numbers an operator acts on; the rest
 * explains the traffic behind them.
 */
export function DeliveryMetricsPanel({ metrics }: { metrics: DeliveryMetrics }) {
  const cells: Array<{ label: string; value: number; emphasis?: boolean }> = [
    { label: NOTIFICATIONS_COPY.deliveryQueued, value: metrics.queued, emphasis: true },
    { label: NOTIFICATIONS_COPY.deliverySent, value: metrics.sent },
    { label: NOTIFICATIONS_COPY.deliveryFailed, value: metrics.failed },
    { label: NOTIFICATIONS_COPY.deliveryBounced, value: metrics.bounced, emphasis: true },
    { label: NOTIFICATIONS_COPY.deliverySuppressed, value: metrics.suppressed },
  ]

  return (
    <section
      aria-label={NOTIFICATIONS_COPY.deliveryTitle}
      className="rounded-sm border border-line bg-surface px-4 py-3 sm:px-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-[13px] font-medium text-ink">
          {NOTIFICATIONS_COPY.deliveryTitle}
        </h2>
        <p className="text-[11px] text-ink-400">{NOTIFICATIONS_COPY.deliveryHint}</p>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {cells.map((cell) => (
          <div key={cell.label}>
            <dt className="text-stamp text-ink-400">{cell.label}</dt>
            <dd
              className={
                cell.emphasis && cell.value > 0
                  ? 'mt-0.5 font-mono text-[18px] leading-none text-gold-700'
                  : 'mt-0.5 font-mono text-[18px] leading-none text-ink'
              }
            >
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
