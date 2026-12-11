import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { CancelRequestButton } from '@/components/requests/cancel-request-button'
import {
  REQUEST_COPY,
  requestCategoryLabel,
  requestIsLive,
  requestStatusLabel,
  requestStatusVariant,
} from '@/components/requests/copy'
import { DecisionPanel } from '@/components/requests/decision-panel'
import { requestDay, requestMoment, requestMoney } from '@/components/requests/format'
import { SupportForm } from '@/components/requests/support-form'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Request' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const REQUEST_COLUMNS =
  'id, ref, title, description, category, requested_by, needed_by, estimated_cost, currency, justification, status, office_note, decided_by, decided_at, created_at, updated_at' as const

export default async function OfficeRequestDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/requests')
  const { id } = await params
  if (!UUID.test(id)) notFound()

  const supabase = await createClient()
  const { data: request } = await supabase
    .from('office_requests')
    .select(REQUEST_COLUMNS)
    .eq('id', id)
    .maybeSingle()

  if (!request) notFound()

  const { data: supportRows } = await supabase
    .from('office_request_supporters')
    .select('id, user_id, comment, created_at')
    .eq('request_id', request.id)
    .order('created_at', { ascending: true })

  const supporters = supportRows ?? []

  const peopleIds = [
    ...new Set([
      request.requested_by,
      ...(request.decided_by ? [request.decided_by] : []),
      ...supporters.map((row) => row.user_id),
    ]),
  ]

  // A scholar cannot read another member's profile row through RLS.
  const admin = createAdminClient()
  const { data: people } = await admin
    .from('profiles')
    .select('id, full_name')
    .in('id', peopleIds)

  const nameOf = new Map((people ?? []).map((person) => [person.id, person.full_name]))
  const mySupport = supporters.find((row) => row.user_id === session.id) ?? null

  const canDecide = hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])
  const live = requestIsLive(request.status)
  const canCancel = request.requested_by === session.id && live

  const copy = REQUEST_COPY
  const supporterLabel =
    supporters.length === 1 ? copy.list.supporterOne : copy.list.supporterMany

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/requests"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {copy.detail.back}
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-mono text-[11px] text-ink-400">
              {request.ref ?? request.id.slice(0, 8)} · {requestCategoryLabel(request.category)}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {request.title}
            </h1>
            <p className="mt-1.5 text-[12px] text-ink-500">
              {nameOf.get(request.requested_by) ?? copy.detail.unknownMember}
              <span aria-hidden="true" className="mx-1.5 text-ink-300">
                ·
              </span>
              {requestMoment(request.created_at)}
            </p>
          </div>
          <StatusStamp variant={requestStatusVariant(request.status)}>
            {requestStatusLabel(request.status)}
          </StatusStamp>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-sm border border-line bg-surface px-4 py-3">
        <p className="text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">{copy.detail.raisedBy}</span>
          {nameOf.get(request.requested_by) ?? copy.detail.unknownMember}
        </p>
        <p className="text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">{copy.detail.neededBy}</span>
          {request.needed_by ? requestDay(request.needed_by) : copy.detail.notNeeded}
        </p>
        <p className="tnum text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">{copy.detail.estimate}</span>
          {request.estimated_cost !== null
            ? requestMoney(request.estimated_cost, request.currency)
            : '—'}
        </p>
        <p className="text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">{copy.detail.supportCount}</span>
          {supporters.length} {supporterLabel}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{copy.detail.description}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-[14px] leading-relaxed text-ink">
          <p className="whitespace-pre-wrap">{request.description}</p>
          {request.justification ? (
            <div className="border-t border-line pt-3 text-[13px] text-ink-600">
              <p className="text-stamp text-ink-400">{copy.detail.justification}</p>
              <p className="mt-1 whitespace-pre-wrap">{request.justification}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {request.office_note || request.decided_at ? (
        <section
          aria-labelledby="office-note-heading"
          className="rounded-sm border border-line bg-paper px-4 py-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="office-note-heading"
              className="font-display text-base leading-snug text-ink"
            >
              {copy.officeNote.heading}
            </h2>
            <StatusStamp variant={requestStatusVariant(request.status)}>
              {requestStatusLabel(request.status)}
            </StatusStamp>
          </div>

          {request.office_note ? (
            <div className="mt-2">
              <p className="text-stamp text-ink-400">{copy.officeNote.note}</p>
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-600">
                {request.office_note}
              </p>
            </div>
          ) : null}

          <p className="mt-2 text-[11px] text-ink-400">
            {request.decided_by
              ? `${copy.officeNote.decidedBy} ${
                  nameOf.get(request.decided_by) ?? 'the office'
                }`
              : null}
            {request.decided_by && request.decided_at ? ' · ' : null}
            {request.decided_at
              ? `${copy.officeNote.decidedAt} ${requestMoment(request.decided_at)}`
              : null}
          </p>
        </section>
      ) : null}

      <section aria-labelledby="supporters-heading" className="space-y-3">
        <h2 id="supporters-heading" className="font-display text-xl text-ink">
          {copy.detail.supporters}
        </h2>

        {supporters.length === 0 ? (
          <p className="rounded-sm border border-line bg-surface p-5 text-[13px] text-ink-400">
            {copy.detail.supportersEmpty}
          </p>
        ) : (
          <div className="divide-y divide-line rounded-sm border border-line bg-surface">
            {supporters.map((row) => (
              <div key={row.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13px] font-medium text-ink">
                    {nameOf.get(row.user_id) ?? copy.detail.unknownMember}
                    {row.user_id === session.id ? (
                      <span className="ml-2 text-[11px] font-normal text-ink-400">
                        {copy.detail.you}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-[11px] text-ink-400">{requestMoment(row.created_at)}</p>
                </div>
                {row.comment ? (
                  <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-600">
                    {row.comment}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {live && session.status === 'active' ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{copy.detail.supportHeading}</CardTitle>
            <p className="text-[12px] leading-relaxed text-ink-500">
              {copy.detail.supportHint}
            </p>
          </CardHeader>
          <CardContent>
            <SupportForm
              requestId={request.id}
              supported={mySupport !== null}
              canSupport={live}
            />
          </CardContent>
        </Card>
      ) : null}

      {canDecide ? (
        <Card>
          <CardContent>
            <DecisionPanel
              requestId={request.id}
              status={request.status}
              note={request.office_note}
            />
          </CardContent>
        </Card>
      ) : null}

      {canCancel ? (
        <section className="rounded-sm border border-line bg-surface px-4 py-3.5">
          <h2 className="font-display text-base text-ink">{copy.detail.cancelHeading}</h2>
          <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
            {copy.detail.cancelHint}
          </p>
          <div className="mt-3">
            <CancelRequestButton requestId={request.id} />
          </div>
        </section>
      ) : null}
    </div>
  )
}
