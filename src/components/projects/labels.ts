import type { StampVariant } from '@/components/ui/stamp'
import { titleCase } from '@/lib/utils'

/** Shared labels and formatting for the project list, detail and forms. */

const MEMBER_ROLE_LABELS: Record<string, string> = {
  pi: 'Principal investigator',
  co_pi: 'Co-investigator',
  jrf: 'Junior research fellow',
  srf: 'Senior research fellow',
  ra: 'Research associate',
  staff: 'Project staff',
}

export const MEMBER_ROLE_OPTIONS = [
  { value: 'jrf', label: 'Junior research fellow (JRF)' },
  { value: 'srf', label: 'Senior research fellow (SRF)' },
  { value: 'ra', label: 'Research associate (RA)' },
  { value: 'staff', label: 'Project staff' },
  { value: 'co_pi', label: 'Co-investigator' },
  { value: 'pi', label: 'Principal investigator' },
] as const

export function memberRoleLabel(role: string) {
  return MEMBER_ROLE_LABELS[role] ?? titleCase(role)
}

export function projectStatusLabel(status: string) {
  return titleCase(status)
}

export function projectStatusStamp(status: string): StampVariant {
  if (status === 'active') return 'approved'
  if (status === 'suspended') return 'rejected'
  if (status === 'planned') return 'info'
  return 'neutral'
}

export function memberStatusLabel(status: string) {
  if (status === 'active') return 'Active'
  if (status === 'pending') return 'Pending'
  if (status === 'inactive') return 'Ended'
  if (status === 'rejected') return 'Rejected'
  return titleCase(status)
}

export function memberStatusStamp(status: string): StampVariant {
  if (status === 'active') return 'approved'
  if (status === 'pending') return 'pending'
  if (status === 'rejected') return 'rejected'
  return 'neutral'
}

export function inr(value: number | null | undefined) {
  if (value === null || value === undefined) return '—'
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(value)
}

function toDate(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function day(iso: string | null) {
  if (!iso) return '—'
  const date = toDate(iso)
  if (!date) return iso
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

export function monthYear(iso: string | null) {
  if (!iso) return null
  const date = toDate(iso)
  if (!date) return iso
  return new Intl.DateTimeFormat('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

/** `Jan 2025 – Dec 2027`, or one open end, or an em dash when both are unset. */
export function period(startsOn: string | null, endsOn: string | null) {
  const start = monthYear(startsOn)
  const end = monthYear(endsOn)
  if (start && end) return `${start} – ${end}`
  if (start) return `From ${start}`
  if (end) return `Until ${end}`
  return '—'
}
