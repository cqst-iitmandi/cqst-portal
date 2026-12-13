import { PROFILE_STATUS_LABELS, isProfileStatus } from '@/components/admin/status'
import { isRoleKey, roleLabel, ROLES, type RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { SessionUser } from '@/server/auth/session'
import {
  auditExport,
  exportErrorResponse,
  exportMetaHeaders,
  resolveExportScope,
  type ExportScope,
} from '@/server/reports/export-guard'
import {
  buildExportMeta,
  csvRow,
  EXPORT_ROW_LIMIT,
  type ExportMeta,
} from '@/server/reports/export-safety'
import type { ProfileStatus } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * CSV export of the account list.
 *
 * Takes the same `q` and `status` parameters as `/admin/users`, so the file is
 * the table the caller is looking at rather than a wider one.
 *
 * The query is service role on purpose: the office must see role stamps, which
 * `user_roles` withholds from a plain office session. That makes the explicit
 * `org_id` predicate the only thing standing between organisations, so it is
 * applied here and never delegated to the caller's RLS.
 *
 * Cells are passed through `csvCell()`, which defuses a leading `= + - @`
 * (audit 08 §6: a person's own full name is the injection vector).
 */

const PROFILE_COLUMNS =
  'id, email, full_name, role_title, department, status, last_seen_at' as const

const COLUMNS = [
  'Full name',
  'Email',
  'Roles',
  'Status',
  'Department',
  'Role title',
  'Last seen',
  'Account id',
] as const

interface ProfilePick {
  id: string
  email: string
  full_name: string
  role_title: string | null
  department: string | null
  status: ProfileStatus
  last_seen_at: string | null
}

function normaliseSearch(value: string | undefined): string | null {
  if (!value) return null
  // PostgREST `or()` treats commas and parentheses as syntax; keep the search
  // to characters a name or email actually contains.
  const cleaned = value
    .trim()
    .replace(/[^a-zA-Z0-9@._\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim()

  return cleaned.length > 0 ? cleaned : null
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

function roleLabelsFor(
  rows: ReadonlyArray<{ user_id: string; role_key: string; expires_at: string | null }>,
): Map<string, string> {
  const grouped = new Map<string, RoleKey[]>()

  for (const row of rows) {
    if (!isLiveGrant(row.expires_at) || !isRoleKey(row.role_key)) continue
    const current = grouped.get(row.user_id) ?? []
    if (!current.includes(row.role_key)) current.push(row.role_key)
    grouped.set(row.user_id, current)
  }

  const labels = new Map<string, string>()
  for (const [userId, roles] of grouped) {
    labels.set(
      userId,
      roles
        .sort((a, b) => ROLES[b].rank - ROLES[a].rank)
        .map((role) => roleLabel(role))
        .join('; '),
    )
  }
  return labels
}

async function loadAccounts(
  scope: ExportScope,
  q: string,
  status: ProfileStatus | undefined,
): Promise<{ rows: ProfilePick[]; count: number | null }> {
  const admin = createAdminClient()

  let query = admin
    .from('profiles')
    .select(PROFILE_COLUMNS, { count: 'exact' })
    .eq('org_id', scope.orgId)

  const search = normaliseSearch(q)
  if (search) {
    query = query.or(`full_name.ilike.%${search}%,email.ilike.%${search}%`)
  }
  if (status) {
    query = query.eq('status', status)
  }

  const { data, error, count } = await query
    .order('full_name', { ascending: true })
    .order('email', { ascending: true })
    .limit(EXPORT_ROW_LIMIT)

  if (error) {
    console.error('account export query failed:', error.code ?? 'unknown', error.message)
    throw new Error('account export query failed')
  }

  return { rows: (data ?? []) as ProfilePick[], count }
}

async function buildCsv(
  scope: ExportScope,
  rows: ProfilePick[],
  totalRows: number | null,
): Promise<{ body: string; meta: ExportMeta }> {
  const meta = buildExportMeta({
    orgId: scope.orgId,
    orgCode: scope.orgCode,
    rows: rows.length,
    totalRows,
  })

  let labels = new Map<string, string>()
  if (rows.length > 0) {
    const admin = createAdminClient()
    const { data: roleRows } = await admin
      .from('user_roles')
      .select('user_id, role_key, expires_at')
      .in(
        'user_id',
        rows.map((row) => row.id),
      )
    labels = roleLabelsFor(roleRows ?? [])
  }

  const lines = [
    csvRow([...COLUMNS]),
    ...rows.map((row) =>
      csvRow([
        row.full_name,
        row.email,
        labels.get(row.id) ?? '',
        isProfileStatus(row.status) ? PROFILE_STATUS_LABELS[row.status] : row.status,
        row.department ?? '',
        row.role_title ?? '',
        row.last_seen_at ?? '',
        row.id,
      ]),
    ),
  ]

  // The BOM keeps Excel from mangling the UTF-8 names on a Windows machine.
  return { body: `\uFEFF${lines.join('\r\n')}\r\n`, meta }
}

export async function GET(request: Request): Promise<Response> {
  const session: SessionUser = await requirePageAccess('/admin')

  const url = new URL(request.url)
  const q = url.searchParams.get('q')?.trim().slice(0, 80) ?? ''
  const statusParam = url.searchParams.get('status') ?? undefined
  const status = isProfileStatus(statusParam) ? statusParam : undefined

  let scope: ExportScope
  try {
    scope = await resolveExportScope(session, url.searchParams.get('org'))
  } catch (error) {
    return exportErrorResponse(error, 'The account list could not be exported.')
  }

  let accounts: ProfilePick[]
  let count: number | null
  try {
    const loaded = await loadAccounts(scope, q, status)
    accounts = loaded.rows
    count = loaded.count
  } catch {
    return new Response('The account list could not be exported.', { status: 500 })
  }

  const { body, meta } = await buildCsv(scope, accounts, count)

  await auditExport(scope, {
    action: 'export.accounts',
    format: 'csv',
    from: null,
    to: null,
    rows: meta.rows,
    totalRows: meta.totalRows,
    truncated: meta.truncated,
    limit: meta.limit,
  })

  const filename = `${scope.orgCode.toLowerCase()}-accounts-${meta.generatedAt.slice(0, 10)}.csv`

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
      ...exportMetaHeaders(meta),
    },
  })
}
