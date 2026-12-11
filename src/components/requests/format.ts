/** Display helpers for office requests. Dates render in UTC so server and browser agree. */

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

const MOMENT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
})

/** A `YYYY-MM-DD` date column, rendered without a time-zone shift. */
export function requestDay(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? iso : DAY.format(date)
}

/** A timestamptz column, `9 Dec 2026, 11:12`. */
export function requestMoment(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : MOMENT.format(date)
}

/**
 * An estimate in the request's own currency. A malformed code must not throw
 * inside a Server Component, so the plain number is the fallback.
 */
export function requestMoney(amount: number | null, currency: string): string {
  if (amount === null) return '—'
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency.toUpperCase(),
      maximumFractionDigits: 2,
    }).format(amount)
  } catch {
    return `${currency.toUpperCase()} ${amount.toLocaleString('en-IN')}`
  }
}
