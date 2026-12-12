import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ArrowRight, Clock } from 'lucide-react'

import { AccountActions } from '@/components/admin/account-actions'
import { adminCopy } from '@/components/admin/copy'
import {
  formatDateTime,
  formatDay,
  formatWhen,
  isExpired,
  jsonObject,
  jsonString,
  prettyJson,
} from '@/components/admin/format'
import { accountCapabilities } from '@/components/admin/permissions'
import {
  PROFILE_STATUS_LABELS,
  profileStatusLabel,
  profileStatusStampVariant,
  profileStatusVariant,
  ROLE_SHORT_LABELS,
  roleStampVariant,
} from '@/components/admin/status'
import { Avatar } from '@/components/ui/avatar'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { roleLabel } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import { getAccountDetail } from '../../_lib/data'

export const metadata: Metadata = {
  title: 'Account · Administration',
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function DetailField({
  label,
  children,
  mono = false,
}: {
  label: string
  children: ReactNode
  mono?: boolean
}) {
  return (
    <div>
      <dt className="text-stamp text-ink-400">{label}</dt>
      <dd
        className={
          mono
            ? 'mt-1 font-mono text-[12px] leading-relaxed break-all text-ink-600'
            : 'mt-1 text-[13px] leading-relaxed text-ink-600'
        }
      >
        {children}
      </dd>
    </div>
  )
}

export default async function AdminAccountPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/admin')
  const { id } = await params

  if (!UUID_PATTERN.test(id)) notFound()

  const canReadFullAudit =
    session.roles.includes('super_admin') || session.roles.includes('chair')
  const account = await getAccountDetail(id, canReadFullAudit)

  if (!account) notFound()

  const capabilities = accountCapabilities(
    {
      id: session.id,
      roles: session.roles,
      orgs:
        session.orgs.length > 0
          ? {
              orgIds: session.orgs.map((org) => org.id),
              officeOrgIds: session.orgs.filter((org) => org.office).map((org) => org.id),
              chairOrgIds: session.orgs.filter((org) => org.chair).map((org) => org.id),
            }
          : undefined,
    },
    {
      id: account.id,
      status: account.status,
      roles: account.roles,
      orgIds: account.orgIds ?? undefined,
    },
  )

  const statusHistory = account.audit.filter(
    (entry) => entry.action === 'account.status.change',
  )

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/users"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {adminCopy.common.backToUsers}
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <Avatar name={account.fullName} size="lg" />

            <div className="min-w-0">
              <p className="font-mono text-[11px] tracking-wide text-ink-400">
                {adminCopy.detail.eyebrow}
              </p>
              <h1 className="mt-1 font-display text-3xl leading-tight text-ink">
                {account.fullName}
              </h1>
              <p className="mt-1 font-mono text-[12px] text-ink-500">{account.email}</p>

              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <StatusStamp variant={profileStatusVariant(account.status)}>
                  {PROFILE_STATUS_LABELS[account.status]}
                </StatusStamp>
                {account.roles.length === 0 ? (
                  <StatusStamp variant="neutral">{adminCopy.common.noRole}</StatusStamp>
                ) : (
                  account.roles.map((role) => (
                    <StatusStamp
                      key={role}
                      variant={roleStampVariant(role)}
                      title={roleLabel(role)}
                    >
                      {ROLE_SHORT_LABELS[role]}
                    </StatusStamp>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{adminCopy.detail.identity}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <DetailField label={adminCopy.detail.fullName}>
                  {account.fullName}
                </DetailField>
                <DetailField label={adminCopy.detail.email} mono>
                  {account.email}
                </DetailField>
                <DetailField label={adminCopy.detail.displayName}>
                  {account.displayName ?? '—'}
                </DetailField>
                <DetailField label={adminCopy.detail.roleTitle}>
                  {account.roleTitle ?? '—'}
                </DetailField>
                <DetailField label={adminCopy.detail.department}>
                  {account.department ?? '—'}
                </DetailField>
                <DetailField label={adminCopy.detail.status}>
                  <StatusStamp variant={profileStatusVariant(account.status)}>
                    {PROFILE_STATUS_LABELS[account.status]}
                  </StatusStamp>
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{adminCopy.detail.roles}</CardTitle>
              <p className="text-[12px] leading-relaxed text-ink-500">
                {adminCopy.detail.rolesDescription}
              </p>
            </CardHeader>

            {account.roleGrants.length === 0 ? (
              <EmptyState
                title={adminCopy.detail.noRoles}
                description={adminCopy.detail.noRolesDescription}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        adminCopy.detail.roles,
                        adminCopy.detail.grantedBy,
                        adminCopy.detail.grantedAt,
                        adminCopy.detail.expires,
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
                    {account.roleGrants.map((grant) => {
                      const expired = isExpired(grant.expiresAt)
                      const scope = jsonObject(grant.scope)
                      const hasScope = scope !== null && Object.keys(scope).length > 0

                      return (
                        <tr
                          key={grant.id}
                          className="border-b border-line align-top last:border-0"
                        >
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusStamp
                                variant={roleStampVariant(grant.roleKey)}
                                title={roleLabel(grant.roleKey)}
                              >
                                {ROLE_SHORT_LABELS[grant.roleKey]}
                              </StatusStamp>
                              {expired ? (
                                <StatusStamp variant="neutral">
                                  {adminCopy.detail.expired}
                                </StatusStamp>
                              ) : null}
                            </div>
                            {hasScope ? (
                              <pre className="mt-2 max-w-[20rem] overflow-x-auto rounded-xs border border-line bg-paper px-2 py-1 font-mono text-[10px] leading-relaxed text-ink-500">
                                {prettyJson(grant.scope)}
                              </pre>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {grant.grantedByName ?? '—'}
                          </td>
                          <td className="tnum px-4 py-3 text-[12px] text-ink-500">
                            {formatDay(grant.grantedAt)}
                          </td>
                          <td className="tnum px-4 py-3 text-[12px] text-ink-500">
                            {grant.expiresAt ? formatDay(grant.expiresAt) : '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{adminCopy.detail.statusHistory}</CardTitle>
              <p className="text-[12px] leading-relaxed text-ink-500">
                {adminCopy.detail.statusHistoryDescription}
              </p>
            </CardHeader>

            {!canReadFullAudit ? (
              <p className="border-b border-line bg-paper px-5 py-2.5 text-[11px] leading-relaxed text-ink-400">
                {adminCopy.detail.statusHistoryRestricted}
              </p>
            ) : null}

            {statusHistory.length === 0 ? (
              <EmptyState
                icon={<Clock aria-hidden="true" className="size-4" />}
                title={adminCopy.detail.noStatusHistory}
                description={adminCopy.detail.noStatusHistoryDescription}
              />
            ) : (
              <ol className="divide-y divide-line">
                {statusHistory.map((entry) => {
                  const before = jsonString(entry.before, 'status')
                  const after = jsonString(entry.after, 'status')
                  const reason = jsonString(entry.after, 'reason')

                  return (
                    <li key={entry.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusStamp variant={profileStatusStampVariant(before)}>
                            {profileStatusLabel(before)}
                          </StatusStamp>
                          <ArrowRight
                            aria-hidden="true"
                            strokeWidth={1.75}
                            className="size-3.5 text-ink-300"
                          />
                          <StatusStamp variant={profileStatusStampVariant(after)}>
                            {profileStatusLabel(after)}
                          </StatusStamp>
                        </div>
                        <p className="text-[11px] text-ink-400">
                          {formatDateTime(entry.createdAt)}
                        </p>
                      </div>

                      <p className="mt-1.5 text-[11px] text-ink-500">
                        {entry.actorName ?? 'System'}
                        {entry.actorRole ? ` · ${roleLabel(entry.actorRole)}` : ''}
                      </p>

                      {reason ? (
                        <p className="mt-2 border-l-2 border-gold pl-2.5 text-[12px] leading-relaxed text-ink-600">
                          {reason}
                        </p>
                      ) : null}
                    </li>
                  )
                })}
              </ol>
            )}
          </Card>
        </div>

        <aside className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{adminCopy.detail.actions}</CardTitle>
              <p className="text-[12px] leading-relaxed text-ink-500">
                {adminCopy.detail.actionsDescription}
              </p>
            </CardHeader>
            <CardContent>
              <AccountActions
                accountId={account.id}
                accountName={account.fullName}
                accountEmail={account.email}
                heldRoles={account.roles}
                capabilities={capabilities}
                status={account.status}
                isSelf={account.id === session.id}
                layout="detail"
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{adminCopy.detail.meta}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="space-y-4">
                <DetailField label={adminCopy.detail.created}>
                  {formatDateTime(account.createdAt)}
                </DetailField>
                <DetailField label={adminCopy.detail.updated}>
                  {formatDateTime(account.updatedAt)}
                </DetailField>
                <DetailField label={adminCopy.detail.lastSeen}>
                  {formatWhen(account.lastSeenAt)}
                </DetailField>
                <DetailField label={adminCopy.detail.consent}>
                  {account.consentAt ? formatDateTime(account.consentAt) : '—'}
                </DetailField>
                <DetailField label={adminCopy.detail.identifier} mono>
                  {account.id}
                </DetailField>
              </dl>
            </CardContent>
          </Card>

          {capabilities.canTransferChair ? (
            <p className="text-[11px] leading-relaxed text-ink-400">
              {adminCopy.detail.transferDescription}
            </p>
          ) : null}
        </aside>
      </div>
    </div>
  )
}
