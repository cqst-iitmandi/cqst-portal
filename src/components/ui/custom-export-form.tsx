'use client'

import { useState, useSyncExternalStore } from 'react'
import { Download } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { istTodayKey } from '@/lib/datetime'
import { defaultExportRange, nextDefaultRange } from '@/lib/export-range'

interface CustomExportFormProps {
  endpoint: string
  label: string
}

/** The form has nothing to subscribe to; it only needs a client clock. */
const NO_SUBSCRIBE = () => () => {}

/**
 * IST today, read the way React documents for a value that only the client can
 * be sure of: the server snapshot is used for SSR and for hydration, so the two
 * renders always agree, and the live value is adopted immediately afterwards.
 * A session that crosses IST midnight between render and hydration therefore
 * corrects itself instead of producing a mismatch (audit 08 §31).
 */
const istTodaySnapshot = () => istTodayKey()

export function CustomExportForm({ endpoint, label }: CustomExportFormProps) {
  const today = useSyncExternalStore(NO_SUBSCRIBE, istTodaySnapshot, istTodaySnapshot)

  const [range, setRange] = useState(() => defaultExportRange(today))
  const [rangeFor, setRangeFor] = useState(today)

  // Adopt a moved day without discarding a range the person has chosen.
  if (rangeFor !== today) {
    setRangeFor(today)
    setRange((current) => nextDefaultRange(current, rangeFor, today))
  }

  const href = `${endpoint}?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-sm border border-line bg-surface px-3 py-2">
      <span className="text-[11px] font-medium text-ink-500">{label}</span>
      <input
        type="date"
        aria-label="Export from date"
        value={range.from}
        onChange={(e) => setRange((current) => ({ ...current, from: e.target.value }))}
        className="rounded-xs border border-line bg-paper px-2 py-1 text-[12px] text-ink"
      />
      <span className="text-[11px] text-ink-400">to</span>
      <input
        type="date"
        aria-label="Export to date"
        value={range.to}
        onChange={(e) => setRange((current) => ({ ...current, to: e.target.value }))}
        className="rounded-xs border border-line bg-paper px-2 py-1 text-[12px] text-ink"
      />
      <a href={href} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
        <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        Export range
      </a>
    </div>
  )
}
