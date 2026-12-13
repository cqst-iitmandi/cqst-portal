import path from 'node:path'

/**
 * Environment and fixture identity for the E2E suite.
 *
 * Nothing here connects to a database or throws at import time, so
 * `playwright test --list` works with no Supabase stack and no `.env.local`.
 * The defaults point at the standard `supabase start` ports.
 */

export type E2eRole = 'superadmin' | 'office' | 'chair' | 'guide' | 'scholar' | 'staff'

export const APP_URL =
  process.env.E2E_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3000'

export const SUPABASE_URL =
  process.env.E2E_SUPABASE_URL ??
  process.env.NEXT_PUBLIC_SUPABASE_URL ??
  'http://127.0.0.1:54321'

export const SUPABASE_SECRET_KEY =
  process.env.E2E_SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SECRET_KEY ?? ''

export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

/** Shared local-only password. Never point this harness at production. */
export const E2E_PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-local-password-12'

export const E2E_ALLOW_REMOTE_SEED = process.env.E2E_ALLOW_REMOTE_SEED === '1'

export const EMAILS: Record<E2eRole, string> = {
  superadmin: process.env.E2E_SUPERADMIN_EMAIL ?? 'e2e.superadmin@local.test',
  office: process.env.E2E_OFFICE_EMAIL ?? 'e2e.office@local.test',
  chair: process.env.E2E_CHAIR_EMAIL ?? 'e2e.chair@local.test',
  guide: process.env.E2E_GUIDE_EMAIL ?? 'e2e.guide@local.test',
  scholar: process.env.E2E_SCHOLAR_EMAIL ?? 'e2e.scholar@local.test',
  staff: process.env.E2E_STAFF_EMAIL ?? 'e2e.staff@local.test',
}

export const NAMES: Record<E2eRole, string> = {
  superadmin: 'E2E Super Admin',
  office: 'E2E Office',
  chair: 'E2E Chair',
  guide: 'E2E Guide',
  scholar: 'E2E Scholar',
  staff: 'E2E Project Staff',
}

export const AUTH_DIR = path.join(process.cwd(), 'tests', 'e2e', '.auth')

export function authFile(role: E2eRole): string {
  return path.join(AUTH_DIR, `${role}.json`)
}

/** Fixture names and codes the specs locate by text. */
export const FIXTURE = {
  projectCode: 'E2E-PROJ',
  projectTitle: 'E2E Quantum Materials Project',
  meetingId: '00000000-0000-4000-8000-00000000e2e1',
  meetingTitle: 'E2E Minutes Meeting',
  notificationTitle: 'E2E notification — bell',
} as const

/** Prefix every row a spec creates so a re-seed can remove only its own data. */
export const E2E_PREFIX = 'E2E '

export function todayInIst(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/** `YYYY-MM-DDTHH:mm` in Asia/Kolkata, as a `datetime-local` value expects. */
export function istDateTimeLocal(offsetDays: number, hour: number, minute = 0): string {
  const shifted = new Date(Date.now() + 330 * 60_000)
  const date = new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate() + offsetDays,
    ),
  )

  const yyyy = date.getUTCFullYear()
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(hour).padStart(2, '0')
  const mi = String(minute).padStart(2, '0')

  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`
}

export function istDate(offsetDays: number): string {
  return istDateTimeLocal(offsetDays, 0, 0).slice(0, 10)
}
