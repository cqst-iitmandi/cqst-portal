import { PROFILE_STATUS_LABELS, isProfileStatus } from '@/components/admin/status'
import { roleLabel } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'

import { listAccounts } from '../../_lib/data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * CSV export of the account list.
 *
 * Takes the same `q` and `status` parameters as `/admin/users`, and the same
 * role-aware read (`canReadRoles`), so the file is the table the caller is
 * looking at rather than a wider one they cannot see on screen.
 */

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function csvRow(cells: readonly string[]): string {
  return cells.map(csvCell).join(',')
}

export async function GET(request: Request): Promise<Response> {
  const session = await requirePageAccess('/admin')

  const url = new URL(request.url)
  const q = url.searchParams.get('q')?.trim().slice(0, 80) ?? ''
  const statusParam = url.searchParams.get('status') ?? undefined
  const status = isProfileStatus(statusParam) ? statusParam : undefined
  const canReadRoles =
    session.roles.includes('super_admin') || session.roles.includes('chair')

  const accounts = await listAccounts({ query: q, status, canReadRoles })

  const lines = [
    csvRow([
      'Full name',
      'Email',
      'Roles',
      'Status',
      'Department',
      'Role title',
      'Last seen',
      'Account id',
    ]),
    ...accounts.map((account) =>
      csvRow([
        account.fullName,
        account.email,
        account.roles.map((role) => roleLabel(role)).join('; '),
        PROFILE_STATUS_LABELS[account.status],
        account.department ?? '',
        account.roleTitle ?? '',
        account.lastSeenAt ?? '',
        account.id,
      ]),
    ),
  ]

  // The BOM keeps Excel from mangling the UTF-8 names on a Windows machine.
  const body = `\uFEFF${lines.join('\r\n')}\r\n`
  const filename = `cqst-accounts-${new Date().toISOString().slice(0, 10)}.csv`

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}
