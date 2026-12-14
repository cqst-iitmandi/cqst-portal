import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Search, ShieldCheck } from 'lucide-react'

import { formatDateTime, jsonObject } from '@/components/admin/format'
import { auditCopy } from '@/components/operations/copy'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusStamp } from '@/components/ui/stamp'
import { requirePageAccess } from '@/server/auth/guard'
import {
  loadAuditActorNames,
  loadAuditEntries,
  type AuditEntryView,
} from '@/server/queries/audit'
import { listAccounts } from '../_lib/data'

export const metadata: Metadata = {
  title: 'Audit log · Administration',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

const ENTITY_TYPES = [
  'profile',
  'leave_request',
  'claim',
  'freeze_window',
  'claim_cycle',
  'review_cycle',
  'ta_duty',
  'ta_incharge_assignment',
  'org_role_seat',
  'office_request',
  'onboarding_application',
  'bug_report',
  'hall_booking',
  'announcement',
  'resource',
  'ticket',
  'meeting',
] as const

type EntityType = (typeof ENTITY_TYPES)[number]

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function isEntityType(value: string | undefined): value is EntityType {
  return value !== undefined && (ENTITY_TYPES as readonly string[]).includes(value)
}

/**
 * Where an audited record can be opened. Some structural records live on the
 * operations console; a record that has no page yet is shown without a link.
 */
function recordHref(entry: AuditEntryView): string | null {
  const id = entry.entityId
  if (!id) return null

  switch (entry.entityType) {
    case 'profile':
      return `/admin/users/${id}`
    case 'claim':
      return `/claims/${id}`
    case 'leave_request':
      return `/leave/${id}`
    case 'office_request':
      return `/requests/${id}`
    case 'onboarding_application':
      return `/admin/onboarding/${id}`
    case 'org_role_seat':
      return '/admin/org'
    case 'freeze_window':
    case 'claim_cycle':
    case 'review_cycle':
    case 'ta_duty':
    case 'ta_incharge_assignment':
      return '/admin/operations'
    default:
      return null
  }
}

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    actor?: string | string[]
    action?: string | string[]
    entity?: string | string[]
    entityId?: string | string[]
    from?: string | string[]
    to?: string | string[]
  }>
}) {
  await requirePageAccess('/admin/audit')
  const params = await searchParams

  const actorParam = first(params.actor)
  const actorId = actorParam && UUID.test(actorParam) ? actorParam : undefined
  const action = first(params.action)?.trim().slice(0, 80) ?? ''
  const entityParam = first(params.entity)
  const entityType = isEntityType(entityParam) ? entityParam : undefined
  const entityIdParam = first(params.entityId)
  const entityId = entityIdParam && UUID.test(entityIdParam) ? entityIdParam : undefined
  const fromParam = first(params.from)
  const from = fromParam && DATE.test(fromParam) ? fromParam : undefined
  const toParam = first(params.to)
  const to = toParam && DATE.test(toParam) ? toParam : undefined

  const [{ entries, chain }, accounts] = await Promise.all([
    loadAuditEntries({ actorId, action, entityType, entityId, from, to }),
    listAccounts({
      canReadRoles: false,
    }),
  ])

  const actorNames = await loadAuditActorNames(
    entries.map((entry) => entry.actorId).filter((id): id is string => id !== null),
  )

  const hasFilters = Boolean(actorId || action || entityType || entityId || from || to)

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{auditCopy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {auditCopy.title}
          </h1>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-ink-500">
            {auditCopy.description}
          </p>
        </div>
        <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {auditCopy.backToAdmin}
        </Link>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>{auditCopy.filters.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <form action="/admin/audit" method="get" className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label
                  htmlFor="audit-actor"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.actor}
                </label>
                <Select id="audit-actor" name="actor" defaultValue={actorId ?? ''}>
                  <option value="">{auditCopy.filters.allActors}</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.fullName} · {account.email}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label
                  htmlFor="audit-action"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.action}
                </label>
                <Input
                  id="audit-action"
                  name="action"
                  defaultValue={action}
                  placeholder={auditCopy.filters.actionPlaceholder}
                />
              </div>

              <div>
                <label
                  htmlFor="audit-entity"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.entityType}
                </label>
                <Select id="audit-entity" name="entity" defaultValue={entityType ?? ''}>
                  <option value="">{auditCopy.filters.allEntityTypes}</option>
                  {ENTITY_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label
                  htmlFor="audit-entity-id"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.entityId}
                </label>
                <Input
                  id="audit-entity-id"
                  name="entityId"
                  defaultValue={entityIdParam ?? ''}
                  placeholder={auditCopy.filters.entityIdPlaceholder}
                />
              </div>

              <div>
                <label
                  htmlFor="audit-from"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.from}
                </label>
                <Input id="audit-from" name="from" type="date" defaultValue={from ?? ''} />
              </div>

              <div>
                <label
                  htmlFor="audit-to"
                  className="mb-1.5 block text-[13px] font-medium text-ink"
                >
                  {auditCopy.filters.to}
                </label>
                <Input id="audit-to" name="to" type="date" defaultValue={to ?? ''} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className={buttonVariants({ variant: 'primary', size: 'md' })}
              >
                <Search aria-hidden="true" strokeWidth={1.75} className="size-4" />
                {auditCopy.filters.apply}
              </button>
              {hasFilters ? (
                <Link
                  href="/admin/audit"
                  className={buttonVariants({ variant: 'ghost', size: 'md' })}
                >
                  {auditCopy.filters.clear}
                </Link>
              ) : null}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3">
            <CardTitle>{auditCopy.chain.title}</CardTitle>
            <ShieldCheck
              aria-hidden="true"
              strokeWidth={1.5}
              className="mt-0.5 size-4 text-ink-300"
            />
          </div>
          <CardDescription>{auditCopy.chain.appendOnly}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <StatusStamp
            variant={
              chain.status === 'intact'
                ? 'approved'
                : chain.status === 'broken'
                  ? 'rejected'
                  : 'neutral'
            }
          >
            {chain.status === 'broken' ? 'Mismatch' : chain.status === 'intact' ? 'Intact' : 'Unverified'}
          </StatusStamp>
          <p className="text-[12px] leading-relaxed text-ink-500">
            {chain.status === 'intact'
              ? auditCopy.chain.intact
              : chain.status === 'broken'
                ? auditCopy.chain.broken
                : auditCopy.chain.unverified}
          </p>
          {chain.checked > 0 ? (
            <p className="text-[11px] text-ink-400">
              {chain.checked} consecutive {chain.checked === 1 ? 'entry' : 'entries'} compared
              {chain.breaks > 0 ? ` · ${chain.breaks} mismatch(es)` : ''}.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-4">
        <p className="text-[11px] text-ink-400">
          {entries.length} {auditCopy.resultCount}
        </p>
      </div>

      {entries.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck aria-hidden="true" className="size-4" />}
          title={auditCopy.empty}
          description={auditCopy.emptyHint}
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[56rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {[
                  auditCopy.columns.when,
                  auditCopy.columns.actor,
                  auditCopy.columns.action,
                  auditCopy.columns.entity,
                  auditCopy.columns.open,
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
              {entries.map((entry) => {
                const href = recordHref(entry)
                const before = jsonObject(entry.before)
                const after = jsonObject(entry.after)
                return (
                  <tr
                    key={entry.id}
                    className="border-b border-line align-top last:border-0"
                  >
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {formatDateTime(entry.createdAt)}
                      <p className="mt-0.5 font-mono text-[10px] text-ink-300">
                        #{entry.id}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-600">
                      {entry.actorId
                        ? (actorNames.get(entry.actorId) ?? 'Unknown account')
                        : 'System'}
                      <p className="mt-0.5 text-[11px] text-ink-400">
                        {entry.actorRole ?? auditCopy.roleUnknown}
                      </p>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-ink-600">
                      {entry.action}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-600">
                      {entry.entityType}
                      {entry.entityId ? (
                        <p className="mt-0.5 font-mono text-[10px] break-all text-ink-400">
                          {entry.entityId}
                        </p>
                      ) : null}
                      {before || after ? (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer text-[11px] text-ink-400">
                            Detail
                          </summary>
                          <pre className="mt-1 max-h-56 max-w-md overflow-auto rounded-xs bg-paper p-2 font-mono text-[10px] leading-relaxed text-ink-500">
                            {before
                              ? `${auditCopy.detail.before}:\n${JSON.stringify(before, null, 2)}`
                              : auditCopy.detail.noDetail}
                            {after
                              ? `\n\n${auditCopy.detail.after}:\n${JSON.stringify(after, null, 2)}`
                              : ''}
                          </pre>
                        </details>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      {href ? (
                        <Link
                          href={href}
                          className={buttonVariants({ variant: 'outline', size: 'sm' })}
                        >
                          Open
                        </Link>
                      ) : (
                        <span className="text-[12px] text-ink-400">—</span>
                      )}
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
