import type { Metadata } from 'next'
import Link from 'next/link'
import { Download, Search, Users } from 'lucide-react'

import { AccountActions } from '@/components/admin/account-actions'
import { adminCopy } from '@/components/admin/copy'
import { formatWhen } from '@/components/admin/format'
import { accountCapabilities } from '@/components/admin/permissions'
import {
  isProfileStatus,
  PROFILE_STATUS_LABELS,
  profileStatusVariant,
  ROLE_SHORT_LABELS,
  roleStampVariant,
} from '@/components/admin/status'
import { Avatar } from '@/components/ui/avatar'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusStamp } from '@/components/ui/stamp'
import { roleLabel } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import { listAccounts } from '../_lib/data'

export const metadata: Metadata = {
  title: 'Accounts · Administration',
}

const STATUS_OPTIONS = ['active', 'on_hold', 'blocked', 'suspended', 'alumni'] as const

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; status?: string | string[] }>
}) {
  const session = await requirePageAccess('/admin')
  const params = await searchParams

  const q = first(params.q)?.trim().slice(0, 80) ?? ''
  const statusParam = first(params.status)
  const status = isProfileStatus(statusParam) ? statusParam : undefined
  const canReadRoles =
    session.roles.includes('super_admin') || session.roles.includes('chair')

  // The export must be the current view, not the unfiltered table.
  const exportParams = new URLSearchParams()
  if (q.length > 0) exportParams.set('q', q)
  if (status) exportParams.set('status', status)
  const exportQuery = exportParams.toString()
  const exportHref =
    exportQuery.length > 0 ? `/admin/users/export?${exportQuery}` : '/admin/users/export'

  // The office can list profiles under RLS but not another person's grants.
  const accounts = await listAccounts({ query: q, status, canReadRoles })
  const actor = {
    id: session.id,
    roles: session.roles,
    // Org scope: rank alone is not authority across organisations.
    orgs:
      session.orgs.length > 0
        ? {
            orgIds: session.orgs.map((org) => org.id),
            officeOrgIds: session.orgs.filter((org) => org.office).map((org) => org.id),
            chairOrgIds: session.orgs.filter((org) => org.chair).map((org) => org.id),
          }
        : undefined,
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{adminCopy.users.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {adminCopy.users.title}
          </h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
            {adminCopy.users.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a href={exportHref} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
            <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Export CSV
          </a>
          <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            {adminCopy.common.backToAdmin}
          </Link>
        </div>
      </header>

      <form
        action="/admin/users"
        method="get"
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <div className="flex-1">
          <label
            htmlFor="account-search"
            className="mb-1.5 block text-[13px] font-medium text-ink"
          >
            {adminCopy.users.searchLabel}
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              strokeWidth={1.75}
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-300"
            />
            <Input
              id="account-search"
              name="q"
              defaultValue={q}
              placeholder={adminCopy.users.searchPlaceholder}
              className="pl-9"
            />
          </div>
        </div>

        <div className="sm:w-44">
          <label
            htmlFor="account-status"
            className="mb-1.5 block text-[13px] font-medium text-ink"
          >
            {adminCopy.users.statusLabel}
          </label>
          <Select id="account-status" name="status" defaultValue={status ?? ''}>
            <option value="">{adminCopy.users.allStatuses}</option>
            {STATUS_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {PROFILE_STATUS_LABELS[option]}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" size="md">
            {adminCopy.users.search}
          </Button>
          {q.length > 0 || status ? (
            <Link
              href="/admin/users"
              className={buttonVariants({ variant: 'ghost', size: 'md' })}
            >
              {adminCopy.users.clear}
            </Link>
          ) : null}
        </div>
      </form>

      <div className="flex items-center justify-between gap-4">
        <p className="text-[11px] text-ink-400">
          {accounts.length} {adminCopy.users.resultCount}
        </p>
      </div>

      {accounts.length === 0 ? (
        <EmptyState
          icon={<Users aria-hidden="true" className="size-4" />}
          title={adminCopy.users.emptyTitle}
          description={adminCopy.users.emptyDescription}
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[54rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {[
                  adminCopy.users.columns.account,
                  adminCopy.users.columns.roles,
                  adminCopy.users.columns.status,
                  adminCopy.users.columns.lastSeen,
                  adminCopy.users.columns.actions,
                ].map((heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => {
                const capabilities = accountCapabilities(actor, {
                  id: account.id,
                  status: account.status,
                  roles: account.roles,
                  orgIds: account.orgIds ?? undefined,
                })

                return (
                  <tr
                    key={account.id}
                    className="border-b border-line align-top last:border-0 hover:bg-paper/70"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-start gap-2.5">
                        <Avatar name={account.fullName} size="sm" />
                        <div className="min-w-0">
                          <Link
                            href={`/admin/users/${account.id}`}
                            className="block max-w-[15rem] truncate rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                          >
                            {account.fullName}
                          </Link>
                          <p className="mt-0.5 max-w-[15rem] truncate font-mono text-[11px] text-ink-400">
                            {account.email}
                          </p>
                          {account.roleTitle || account.department ? (
                            <p className="mt-0.5 max-w-[15rem] truncate text-[11px] text-ink-400">
                              {[account.roleTitle, account.department]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      {account.roles.length === 0 ? (
                        <StatusStamp variant="neutral">
                          {adminCopy.common.noRole}
                        </StatusStamp>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {account.roles.map((role) => (
                            <StatusStamp
                              key={role}
                              variant={roleStampVariant(role)}
                              title={roleLabel(role)}
                            >
                              {ROLE_SHORT_LABELS[role]}
                            </StatusStamp>
                          ))}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      <StatusStamp variant={profileStatusVariant(account.status)}>
                        {PROFILE_STATUS_LABELS[account.status]}
                      </StatusStamp>
                    </td>

                    <td className="px-4 py-3 text-[12px] text-ink-500">
                      {formatWhen(account.lastSeenAt)}
                    </td>

                    <td className="px-4 py-3">
                      <AccountActions
                        accountId={account.id}
                        accountName={account.fullName}
                        accountEmail={account.email}
                        heldRoles={account.roles}
                        capabilities={capabilities}
                        status={account.status}
                        isSelf={account.id === session.id}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
