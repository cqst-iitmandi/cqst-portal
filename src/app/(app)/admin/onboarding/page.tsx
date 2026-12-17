import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, ClipboardList, Download, Search } from 'lucide-react'

import { formatDay } from '@/components/admin/format'
import { OnboardingExpireForm } from '@/components/onboarding/admin-release-button'
import { OnboardingToggleForm } from '@/components/onboarding/admin-toggle-form'
import { onboardingAdminCopy } from '@/components/onboarding/admin-copy'
import {
  isOnboardingStatusFilter,
  ONBOARDING_STATUS_FILTERS,
  onboardingStatusLabel,
  onboardingStatusVariant,
} from '@/components/onboarding/status'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import { roleLabel } from '@/lib/onboarding'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { canTogglePublicOnboarding } from '@/server/services/onboarding-admin-policy'

export const metadata: Metadata = {
  title: 'Onboarding · Administration',
}

/** Only the list columns; the detail page reads the rest. */
const LIST_COLUMNS =
  'id, ref, status, full_name, institute_email, role_key, email_verified_at, guide_id, guide_approved_at, created_at' as const

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function AdminOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; status?: string | string[] }>
}) {
  const session = await requirePageAccess('/admin/onboarding')
  const params = await searchParams

  const q = first(params.q)?.trim().slice(0, 80) ?? ''
  const statusParam = first(params.status)
  const status = isOnboardingStatusFilter(statusParam) ? statusParam : 'all'
  const copy = onboardingAdminCopy.list
  const toggleCopy = onboardingAdminCopy.toggle
  // Office and chair keep the queue; the flag itself is a platform setting.
  const canToggle = canTogglePublicOnboarding(session.roles)

  const supabase = await createClient()

  const [{ data: rows }, { data: flag }] = await Promise.all([
    supabase
      .from('onboarding_applications')
      .select(LIST_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(500),
    supabase
      .from('feature_flags')
      .select('enabled')
      .eq('key', 'onboarding.enabled')
      .maybeSingle(),
  ])

  const all = rows ?? []
  const needle = q.toLowerCase()
  const matching = needle
    ? all.filter((row) =>
        [row.full_name, row.institute_email, row.ref]
          .filter((value): value is string => Boolean(value))
          .some((value) => value.toLowerCase().includes(needle)),
      )
    : all

  const counts = new Map<string, number>()
  for (const row of all) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)

  const visible =
    status === 'all' ? matching : matching.filter((row) => row.status === status)

  const guideIds = [
    ...new Set(
      visible.map((row) => row.guide_id).filter((id): id is string => Boolean(id)),
    ),
  ]

  const { data: guides } = guideIds.length
    ? await supabase.from('profiles').select('id, full_name').in('id', guideIds)
    : { data: [] as Array<{ id: string; full_name: string }> }

  const guideName = new Map((guides ?? []).map((guide) => [guide.id, guide.full_name]))

  const exportHref = '/api/export/onboarding'

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{copy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {copy.title}
          </h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
            {copy.description}
          </p>
        </div>

        <div className="flex flex-wrap items-start gap-2">
          <a
            href={exportHref}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            {copy.download}
          </a>
          <Link
            href="/admin"
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Administration
          </Link>
        </div>
      </header>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form
          action="/admin/onboarding"
          method="get"
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          {status !== 'all' ? <input type="hidden" name="status" value={status} /> : null}
          <div className="flex-1">
            <label
              htmlFor="onboarding-search"
              className="mb-1.5 block text-[13px] font-medium text-ink"
            >
              {copy.searchLabel}
            </label>
            <div className="relative">
              <Search
                aria-hidden="true"
                strokeWidth={1.75}
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-300"
              />
              <Input
                id="onboarding-search"
                name="q"
                defaultValue={q}
                placeholder={copy.searchPlaceholder}
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              {copy.search}
            </button>
            {q.length > 0 || status !== 'all' ? (
              <Link
                href="/admin/onboarding"
                className={buttonVariants({ variant: 'ghost', size: 'md' })}
              >
                {copy.clear}
              </Link>
            ) : null}
          </div>
        </form>

        <div className="space-y-3">
          {canToggle ? (
            // The server fails closed: a missing flag refuses submission, so the
            // switch must not claim the form is open when the row is absent (L2).
            <OnboardingToggleForm initialEnabled={flag?.enabled ?? false} />
          ) : (
            <div className="flex flex-col gap-1.5 rounded-sm border border-line bg-surface px-4 py-3">
              <p className="text-[13px] font-medium text-ink">
                {toggleCopy.readOnlyTitle}
              </p>
              <p className="text-[12px] text-ink-600">
                {(flag?.enabled ?? false) ? toggleCopy.on : toggleCopy.off}
              </p>
              <p className="text-[11px] leading-relaxed text-ink-400">
                {toggleCopy.readOnlyExplanation}
              </p>
            </div>
          )}

          <OnboardingExpireForm />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-stamp mr-1 text-ink-400">Status</span>
        {ONBOARDING_STATUS_FILTERS.map((filter) => {
          const active = filter.value === status
          const count =
            filter.value === 'all' ? all.length : (counts.get(filter.value) ?? 0)
          const href =
            filter.value === 'all'
              ? q.length > 0
                ? `/admin/onboarding?q=${encodeURIComponent(q)}`
                : '/admin/onboarding'
              : `/admin/onboarding?status=${filter.value}${q.length > 0 ? `&q=${encodeURIComponent(q)}` : ''}`

          return (
            <Link
              key={filter.value}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={buttonVariants({
                variant: active ? 'primary' : 'ghost',
                size: 'sm',
                className: 'gap-1.5',
              })}
            >
              {filter.label}
              <Badge>{count}</Badge>
            </Link>
          )
        })}
      </div>

      <p className="text-[11px] text-ink-400">
        {visible.length} {copy.resultCount}
      </p>

      {visible.length === 0 ? (
        <EmptyState
          icon={<ClipboardList aria-hidden="true" className="size-4" />}
          title={copy.emptyTitle}
          description={copy.emptyDescription}
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[58rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {[
                  copy.columns.ref,
                  copy.columns.applicant,
                  copy.columns.role,
                  copy.columns.status,
                  copy.columns.verified,
                  copy.columns.guide,
                  copy.columns.created,
                  copy.columns.actions,
                ].map((heading) => (
                  <th
                    key={heading || 'actions'}
                    scope="col"
                    className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-line align-top last:border-0 hover:bg-paper/70"
                >
                  <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap text-ink-500">
                    {row.ref ?? row.id.slice(0, 8)}
                  </td>
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/onboarding/${row.id}`}
                      className="block max-w-[16rem] truncate rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                    >
                      {row.full_name}
                    </Link>
                    <p className="mt-0.5 max-w-[16rem] truncate font-mono text-[11px] text-ink-400">
                      {row.institute_email}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-[12px] text-ink-600">
                    {roleLabel(row.role_key)}
                  </td>
                  <td className="px-4 py-3">
                    <StatusStamp variant={onboardingStatusVariant(row.status)}>
                      {onboardingStatusLabel(row.status)}
                    </StatusStamp>
                  </td>
                  <td className="px-4 py-3">
                    <StatusStamp variant={row.email_verified_at ? 'approved' : 'pending'}>
                      {row.email_verified_at ? 'Verified' : 'Pending'}
                    </StatusStamp>
                  </td>
                  <td className="px-4 py-3 text-[12px] text-ink-600">
                    {row.guide_id ? (guideName.get(row.guide_id) ?? '—') : '—'}
                    {row.guide_approved_at ? (
                      <p className="mt-0.5 text-[11px] text-success">
                        Approved by guide · {formatDay(row.guide_approved_at)}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                    {formatDay(row.created_at)}
                  </td>
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/onboarding/${row.id}`}
                      className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    >
                      {copy.open}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
