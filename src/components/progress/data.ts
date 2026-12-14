import 'server-only'

import {
  PROGRESS_SCHOLAR_ROLES,
  kindForScholarRoles,
  scholarshipProgram,
  type CommitteeKind,
  type ProgressReportStatus,
} from '@/components/committees/format'
import {
  annualReportWindowState,
  type AnnualReportWindow,
  type AnnualReportWindowState,
} from '@/components/progress/window'
import { istTodayKey } from '@/lib/datetime'
import { isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { loadAnnualReportWindow } from '@/server/queries/report-window'

/**
 * Reads for the progress screen.
 *
 * Role grants are filtered with the service client because they are not visible
 * to every viewer; only the degree label is rendered. Reports themselves come
 * through the user client so the review policies stay the authority, and the
 * file URLs are short-lived signed links rather than public paths.
 */

export interface ProgressScholarOption {
  id: string
  name: string
  program: string
}

export interface ProgressReportEntry {
  id: string
  periodLabel: string
  periodStart: string | null
  periodEnd: string | null
  summary: string
  status: ProgressReportStatus
  guideNote: string | null
  approvedAt: string | null
  decidedAt: string | null
  decidedByName: string | null
  returnedAt: string | null
  attempt: number
  createdAt: string
  fileUrl: string | null
  /** The office window this report answers, when one was recorded (0044). */
  reviewCycleId: string | null
}

export interface ScholarProgress {
  scholar: { id: string; name: string; email: string }
  program: string
  kind: CommitteeKind | null
  /** The current year's office-set window, or null when the office has not set one. */
  window: AnnualReportWindow | null
  windowState: AnnualReportWindowState
  guideName: string | null
  taGuideName: string | null
  reports: ProgressReportEntry[]
}

function todayISO(): string {
  return istTodayKey()
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

async function rolesByUserIds(ids: readonly string[]): Promise<Map<string, RoleKey[]>> {
  const map = new Map<string, RoleKey[]>()
  if (ids.length === 0) return map

  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('user_id', [...ids])

  for (const row of data ?? []) {
    if (!isLiveGrant(row.expires_at) || !isRoleKey(row.role_key)) continue
    const roles = map.get(row.user_id) ?? []
    if (!roles.includes(row.role_key)) roles.push(row.role_key)
    map.set(row.user_id, roles)
  }
  return map
}

/** Active scholars of every degree that submits progress reports. */
export async function listProgressScholars(): Promise<ProgressScholarOption[]> {
  const admin = createAdminClient()
  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('role_key', [...PROGRESS_SCHOLAR_ROLES])

  const ids = [
    ...new Set(
      (grants ?? [])
        .filter((row) => isLiveGrant(row.expires_at) && isRoleKey(row.role_key))
        .map((row) => row.user_id),
    ),
  ]
  if (ids.length === 0) return []

  const { data: people } = await admin
    .from('profiles')
    .select('id, full_name, status')
    .in('id', ids)
    .eq('status', 'active')

  const roles = await rolesByUserIds(ids)

  return (people ?? [])
    .map((person) => ({
      id: person.id,
      name: person.full_name,
      program: scholarshipProgram(roles.get(person.id) ?? []),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Scholar ids this professor guides today (mirrors `app.is_advisor_of()`). */
export async function adviseeIds(advisorId: string): Promise<Set<string>> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id, is_primary, status, effective_from, effective_to')
    .eq('advisor_id', advisorId)
    .lte('effective_from', today)

  const ids = new Set<string>()
  for (const row of data ?? []) {
    if (!row.is_primary || row.status !== 'accepted') continue
    if (row.effective_to !== null && row.effective_to < today) continue
    ids.add(row.student_id)
  }
  return ids
}

async function guideNameFor(scholarId: string): Promise<string | null> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  const active = (data ?? []).find(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  if (!active) return null

  const { data: person } = await admin
    .from('profiles')
    .select('full_name')
    .eq('id', active.advisor_id)
    .maybeSingle()
  return person?.full_name ?? null
}

/** Everything the page renders for one scholar, already signed. */
export async function loadScholarProgress(
  scholarId: string,
): Promise<ScholarProgress | null> {
  const admin = createAdminClient()
  const supabase = await createClient()

  const { data: scholar } = await admin
    .from('profiles')
    .select('id, full_name, email, ta_guide_id, org_id')
    .eq('id', scholarId)
    .maybeSingle()

  if (!scholar) return null

  const rolesMap = await rolesByUserIds([scholarId])
  const program = scholarshipProgram(rolesMap.get(scholarId) ?? [])
  const kind = kindForScholarRoles(rolesMap.get(scholarId) ?? [])
  const year = Number(todayISO().slice(0, 4))

  const [{ data: reportRows }, guideName, taGuide, window] = await Promise.all([
    supabase
      .from('scholar_progress_reports')
      .select(
        'id, period_label, period_start, period_end, summary, status, guide_note, approved_at, decided_by, decided_at, returned_at, attempt, created_at, file_path, review_cycle_id',
      )
      .eq('scholar_id', scholarId)
      .order('created_at', { ascending: false }),
    guideNameFor(scholarId),
    scholar.ta_guide_id
      ? admin
          .from('profiles')
          .select('full_name')
          .eq('id', scholar.ta_guide_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    kind
      ? loadAnnualReportWindow(supabase, kind, year, scholar.org_id)
      : Promise.resolve(null),
  ])

  const rows = reportRows ?? []
  const paths = rows
    .map((row) => row.file_path)
    .filter((path): path is string => typeof path === 'string' && path.length > 0)

  const deciderIds = [
    ...new Set(
      rows
        .map((row) => row.decided_by)
        .filter((personId): personId is string => typeof personId === 'string'),
    ),
  ]
  const deciderNames = new Map<string, string>()
  if (deciderIds.length > 0) {
    const { data: deciders } = await admin
      .from('profiles')
      .select('id, full_name')
      .in('id', deciderIds)
    for (const person of deciders ?? []) deciderNames.set(person.id, person.full_name)
  }

  // `documents` expects the scholar uuid in the first folder; the report path
  // keeps an explicit `progress/` prefix, so signing happens with the service
  // client after this page has authorised the viewer.
  const signed = new Map<string, string>()
  if (paths.length > 0) {
    const { data } = await admin.storage.from('documents').createSignedUrls(paths, 300)
    for (const entry of data ?? []) {
      if (entry.signedUrl && entry.path) signed.set(entry.path, entry.signedUrl)
    }
  }

  return {
    scholar: { id: scholar.id, name: scholar.full_name, email: scholar.email },
    program,
    kind,
    window,
    windowState: annualReportWindowState(window, todayISO()),
    guideName,
    taGuideName: taGuide.data?.full_name ?? null,
    reports: rows.map((row) => ({
      id: row.id,
      periodLabel: row.period_label,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      summary: row.summary,
      status: row.status,
      guideNote: row.guide_note,
      approvedAt: row.approved_at,
      decidedAt: row.decided_at,
      decidedByName: row.decided_by ? (deciderNames.get(row.decided_by) ?? null) : null,
      returnedAt: row.returned_at,
      attempt: row.attempt,
      createdAt: row.created_at,
      fileUrl: row.file_path ? (signed.get(row.file_path) ?? null) : null,
      reviewCycleId: row.review_cycle_id,
    })),
  }
}
