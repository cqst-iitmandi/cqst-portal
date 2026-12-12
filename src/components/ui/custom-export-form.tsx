'use client'

import { useState } from 'react'
import { Download } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'

interface CustomExportFormProps {
  endpoint: string
  label: string
}

export function CustomExportForm({ endpoint, label }: CustomExportFormProps) {
  // `toISOString()` is UTC, so before 05:30 IST the default range ended
  // yesterday. Use the centre's date.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  const monthStart = `${today.slice(0, 7)}-01`
  const [from, setFrom] = useState(monthStart)
  const [to, setTo] = useState(today)

  const href = `${endpoint}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-sm border border-line bg-surface px-3 py-2">
      <span className="text-[11px] font-medium text-ink-500">{label}</span>
      <input
        type="date"
        aria-label="Export from date"
        value={from}
        onChange={(e) => setFrom(e.target.value)}
        className="rounded-xs border border-line bg-paper px-2 py-1 text-[12px] text-ink"
      />
      <span className="text-[11px] text-ink-400">to</span>
      <input
        type="date"
        aria-label="Export to date"
        value={to}
        onChange={(e) => setTo(e.target.value)}
        className="rounded-xs border border-line bg-paper px-2 py-1 text-[12px] text-ink"
      />
      <a
        href={href}
        className={buttonVariants({ variant: 'outline', size: 'sm' })}
      >
        <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        Export range
      </a>
    </div>
  )
}
