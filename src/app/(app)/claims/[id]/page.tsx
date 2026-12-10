import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, FileText } from 'lucide-react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { ClaimStatus } from '@/types/database'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const metadata: Metadata = { title: 'Claim' }

const LABELS: Record<ClaimStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  under_review: 'In review',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
}

function stamp(status: ClaimStatus): StampVariant {
  if (status === 'approved') return 'approved'
  if (status === 'rejected' || status === 'cancelled') return 'rejected'
  if (status === 'under_review') return 'info'
  if (status === 'draft') return 'neutral'
  return 'pending'
}

function inr(value: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(value)
}

function day(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export default async function ClaimDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requirePageAccess('/claims')
  const { id } = await params
  if (!UUID.test(id)) notFound()
  const supabase = await createClient()

  const { data: claim } = await supabase
    .from('claims')
    .select(
      'id, ref, kind, scheme, title, purpose, incurred_on, total_amount, status, submitted_at, decision_note, claimant_id, raised_by, on_behalf_of, raised_by_note',
    )
    .eq('id', id)
    .maybeSingle()

  if (!claim) notFound()

  const isProxy = claim.raised_by !== claim.claimant_id

  let raiserName: string | null = null
  let subjectName: string | null = null

  if (isProxy) {
    const { data: people } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', [claim.raised_by, claim.claimant_id])

    raiserName = people?.find((p) => p.id === claim.raised_by)?.full_name ?? null
    subjectName =
      people?.find((p) => p.id === claim.claimant_id)?.full_name ?? null
  }

  const { data: items } = await supabase
    .from('claim_items')
    .select('id, description, category, amount, receipt_path, receipt_mime')
    .eq('claim_id', id)
    .order('created_at', { ascending: true })

  const paths = (items ?? [])
    .map((item) => item.receipt_path)
    .filter((path): path is string => Boolean(path))

  const { data: signed } = paths.length
    ? await supabase.storage.from('receipts').createSignedUrls(paths, 60)
    : { data: null }

  const urlFor = (path: string | null) =>
    signed?.find((entry) => entry.path === path)?.signedUrl ?? null

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/claims"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All claims
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] text-ink-400">
              {claim.ref ?? claim.id.slice(0, 8)}
            </p>
            <p className="mt-1 text-[12px] text-ink-500">
              {claim.kind === 'contingency' ? 'Contingency claim' : 'Bill'}
              {claim.kind === 'contingency' && claim.scheme
                ? ` · Scheme: ${claim.scheme}`
                : ''}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {claim.title}
            </h1>
            <p className="tnum mt-1 text-[13px] text-ink-500">
              {day(claim.incurred_on)} · {inr(Number(claim.total_amount))}
            </p>
          </div>
          <StatusStamp variant={stamp(claim.status)}>{LABELS[claim.status]}</StatusStamp>
        </div>
      </div>

      {isProxy ? (
        <div
          role="note"
          className="border-l-2 border-gold bg-gold-50/50 px-4 py-3"
        >
          <p className="text-stamp text-gold-700">Raised on behalf</p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            Entered by <strong>{raiserName ?? 'the office'}</strong> for{' '}
            <strong>{subjectName ?? 'the applicant'}</strong>.
          </p>
          {claim.raised_by_note ? (
            <p className="mt-1 text-[12px] italic leading-relaxed text-ink-500">
              “{claim.raised_by_note}”
            </p>
          ) : null}
        </div>
      ) : null}

      {claim.purpose ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Purpose</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-600">{claim.purpose}</p>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {(items ?? []).map((item) => {
          const url = urlFor(item.receipt_path)
          const isPdf = item.receipt_mime === 'application/pdf'

          return (
            <div key={item.id} className="overflow-hidden rounded-sm border border-line bg-surface">
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-ink">
                    {item.description}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-400 capitalize">
                    {item.category.replace('_', ' ')}
                  </p>
                </div>
                <p className="tnum shrink-0 font-mono text-[12px] text-ink">
                  {inr(Number(item.amount))}
                </p>
              </div>

              <div className="bg-paper">
                {url ? (
                  isPdf ? (
                    <object
                      data={url}
                      type="application/pdf"
                      className="h-64 w-full"
                      aria-label={`Receipt for ${item.description}`}
                    >
                      <div className="flex h-64 flex-col items-center justify-center gap-2 p-6 text-center">
                        <FileText
                          aria-hidden="true"
                          strokeWidth={1.5}
                          className="size-5 text-ink-300"
                        />
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[12px] text-ink underline underline-offset-4"
                        >
                          Open the PDF receipt
                        </a>
                      </div>
                    </object>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={url}
                      alt={`Receipt for ${item.description}`}
                      className="max-h-64 w-full object-contain"
                    />
                  )
                ) : (
                  <div className="flex h-40 items-center justify-center text-[12px] text-ink-400">
                    Receipt unavailable
                  </div>
                )}
              </div>

              <div className="border-t border-line px-4 py-2 text-[10px] text-ink-400">
                Signed link valid for 60 seconds
              </div>
            </div>
          )
        })}
      </div>

      {claim.decision_note ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Decision note</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-600">
              {claim.decision_note}
            </p>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
