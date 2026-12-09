import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** `CQST/LV/2026/0042` — the canonical reference plate. */
export function referenceNumber(
  kind: 'LV' | 'CF' | 'REC',
  year: number,
  serial: number,
  padding = 4,
) {
  return `CQST/${kind}/${year}/${String(serial).padStart(padding, '0')}`
}

/** `EML-2026-000123` — receipts use a flat form so they stay stable in a mail client. */
export function receiptNumber(year: number, serial: number, padding = 6) {
  return `EML-${year}-${String(serial).padStart(padding, '0')}`
}

export function initialsOf(name: string, max = 2) {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, max)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

export function titleCase(value: string) {
  return value
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * Whole days between two plain `YYYY-MM-DD` dates, inclusive.
 * Half-day handling lives in the leave policy, not here: this function is the
 * single arithmetic primitive and must stay unambiguous. Client-supplied
 * totals are never trusted; the server calls this.
 */
export function inclusiveDays(startISO: string, endISO: string) {
  const start = Date.parse(`${startISO}T00:00:00Z`)
  const end = Date.parse(`${endISO}T00:00:00Z`)
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return 0
  return Math.floor((end - start) / 86_400_000) + 1
}

export function pluralise(count: number, singular: string, plural?: string) {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`
}
