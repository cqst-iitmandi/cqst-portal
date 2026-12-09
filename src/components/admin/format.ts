import type { Json } from '@/types/database'

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatDay(iso: string | null | undefined): string {
  const date = toDate(iso)
  if (!date) return '—'
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export function formatDateTime(iso: string | null | undefined): string {
  const date = toDate(iso)
  if (!date) return '—'
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatWhen(iso: string | null | undefined): string {
  const date = toDate(iso)
  if (!date) return 'Never'

  const diffMs = Date.now() - date.getTime()
  const diffMinutes = Math.floor(diffMs / 60_000)

  if (diffMinutes < 1) return 'Just now'
  if (diffMinutes < 60) return `${diffMinutes} min ago`

  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours} h ago`

  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 30) return `${diffDays} d ago`

  return formatDay(iso)
}

export function isExpired(iso: string | null): boolean {
  if (!iso) return false
  const time = Date.parse(iso)
  return !Number.isNaN(time) && time <= Date.now()
}

export function prettyJson(value: Json): string {
  return JSON.stringify(value, null, 2)
}

/** A JSON object from the audit trail, or null for scalars and arrays. */
export function jsonObject(
  value: Json | null,
): { [key: string]: Json | undefined } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

export function jsonString(value: Json | null, key: string): string | null {
  const object = jsonObject(value)
  const candidate = object?.[key]
  return typeof candidate === 'string' ? candidate : null
}
