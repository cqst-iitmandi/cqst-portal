import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Download, FileText, Route } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { ClaimDecisionForm } from '@/components/claims/claim-decision-form'
import { ClaimCorrectionForm } from '@/components/claims/claim-correction-form'
import { CLAIM_COPY } from '@/components/claims/copy'
import {
  canDecideClaim,
  claimPeople,
  listClaimApprovals,
} from '@/components/claims/data'
import { attemptLabel, canCorrectReturnedClaim, isAwaitingCorrection } from '@/components/claims/lifecycle'
import { day, inr, moment } from '@/components/claims/format'
import {
  awaitingLabel,
  isFinalStage,
  routeLabel,
  stageCount,
  stageLabel,
} from '@/components/claims/routing'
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

function decisionLabel(
  decision: 'approve' | 'reject' | 'return',
  final: boolean,
): string {
  if (decision === 'approve') return final ? 'Approved' : 'Recommended'
  if (decision === 'return') return 'Returned'
  return 'Rejected'
}

export default async function ClaimDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/claims')
  const { id } = await params
  if (!UUID.test(id)) notFound()
  const supabase = await createClient()

  const { data: claim } = await supabase
    .from('claims')
    .select(
      'id, ref, kind, scheme, title, purpose, incurred_on, total_amount, status, submitted_at, decision_note, claimant_id, raised_by, on_behalf_of, raised_by_note, stage, route, org_id, returned_at, resubmitted_at, attempt',
    )
    .eq('id', id)
    .maybeSingle()

  if (!claim) notFound()

  const isProxy = claim.raised_by !== claim.claimant_id

  const [people, approvals] = await Promise.all([
    claimPeople(
      supabase,
      [claim.claimant_id, claim.raised_by].filter(
        (personId): personId is string => typeof personId === 'string',
      ),
    ),
    listClaimApprovals(supabase, claim.id),
  ])

  const claimant = people.get(claim.claimant_id)
  const raiser = people.get(claim.raised_by)

  const live = claim.status === 'submitted' || claim.status === 'under_review'
  const canDecide = live
    ? await canDecideClaim(supabase, session, {
        route: claim.route,
        stage: claim.stage,
        claimantId: claim.claimant_id,
        raisedBy: claim.raised_by,
        orgId: claim.org_id,
      })
    : false

  const finalStage = isFinalStage(claim.route, claim.stage)
  const stageTotal = stageCount(claim.route)

  const lifecycle = {
    status: claim.status,
    route: claim.route,
    stage: claim.stage,
    claimantId: claim.claimant_id,
    raisedBy: claim.raised_by,
    returnedAt: claim.returned_at,
    resubmittedAt: claim.resubmitted_at,
    attempt: claim.attempt,
  }

  const awaitingResubmit = canCorrectReturnedClaim(session, lifecycle)
  const awaitingCorrection = isAwaitingCorrection(lifecycle)
  const showDecision = canDecide && !awaitingCorrection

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

  const byStage = new Map(approvals.map((approval) => [approval.stage, approval]))
  const trailStages = Array.from({ length: stageTotal }, (_, index) => index + 1)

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
          <div className="flex items-center gap-2">
            <a
              href={`/claims/${claim.id}/record/pdf`}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              Export PDF
            </a>
            {claim.attempt > 1 ? (
              <span className="text-stamp text-ink-400">{attemptLabel(claim)}</span>
            ) : null}
            <StatusStamp variant={stamp(claim.status)}>{LABELS[claim.status]}</StatusStamp>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-sm border border-line bg-surface px-4 py-3">
        <p className="flex items-center gap-2 text-[12px] text-ink-600">
          <Route aria-hidden="true" strokeWidth={1.75} className="size-3.5 text-ink-300" />
          <span className="text-stamp text-ink-400">Route</span>
          {routeLabel(claim.route)}
        </p>
        <p className="text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">Stage</span>
          {awaitingCorrection
            ? `returned for correction · ${claim.stage} of ${stageTotal}`
            : live
              ? `${claim.stage} of ${stageTotal} · awaiting ${awaitingLabel(claim.route, claim.stage)}`
              : `${claim.stage} of ${stageTotal}`}
        </p>
        <p className="text-[12px] text-ink-600">
          <span className="text-stamp mr-2 text-ink-400">Claimant</span>
          {claimant?.fullName ?? 'Unknown member'}
        </p>
      </div>

      {isProxy ? (
        <div role="note" className="border-l-2 border-gold bg-gold-50/50 px-4 py-3">
          <p className="text-stamp text-gold-700">Raised on behalf</p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            Entered by <strong>{raiser?.fullName ?? 'the office'}</strong> for{' '}
            <strong>{claimant?.fullName ?? 'the applicant'}</strong>.
          </p>
          {claim.raised_by_note ? (
            <p className="mt-1 text-[12px] italic leading-relaxed text-ink-500">
              “{claim.raised_by_note}”
            </p>
          ) : null}
        </div>
      ) : null}

      {awaitingCorrection && !awaitingResubmit ? (
        <div role="note" className="border-l-2 border-gold bg-gold-50/50 px-4 py-3">
          <p className="text-stamp text-gold-700">Awaiting the claimant’s correction</p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            The claim was returned for correction and cannot be decided again until
            the claimant resubmits it.
          </p>
        </div>
      ) : null}

      {showDecision ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{CLAIM_COPY.decisionHeading}</CardTitle>
            <p className="text-[12px] text-ink-500">
              {finalStage
                ? CLAIM_COPY.decisionHintFinal
                : claim.route === 'guide_chair'
                  ? CLAIM_COPY.decisionHintGuide
                  : CLAIM_COPY.decisionHintStage1}
            </p>
          </CardHeader>
          <CardContent>
            <ClaimDecisionForm
              claimId={claim.id}
              reference={claim.ref ?? claim.id}
              finalStage={finalStage}
              approveLabel={finalStage ? undefined : CLAIM_COPY.approveGuide}
            />
          </CardContent>
        </Card>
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

      {awaitingResubmit ? (
        <ClaimCorrectionForm
          claimId={claim.id}
          reference={claim.ref ?? claim.id}
          items={(items ?? []).map((item) => ({
            id: item.id,
            description: item.description,
            category: item.category,
            amount: Number(item.amount),
          }))}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{CLAIM_COPY.trailHeading}</CardTitle>
          <p className="text-[12px] text-ink-500">
            {routeLabel(claim.route)} · {stageTotal === 1 ? 'single stage' : `${stageTotal} stages`}
          </p>
        </CardHeader>
        <CardContent className="p-0">
          {approvals.length === 0 ? (
            <p className="px-4 py-4 text-[12px] text-ink-400">{CLAIM_COPY.trailEmpty}</p>
          ) : null}

          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {['Stage', 'Approver', 'Decision', 'Date', 'Comments'].map((heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className="px-4 py-2.5 text-stamp font-normal text-ink-400"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {trailStages.map((stage) => {
                const approval = byStage.get(stage)
                const notReached =
                  !approval && live && claim.stage < stage

                return (
                  <tr key={stage} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-[12px] text-ink">
                      {stageLabel(claim.route, stage)}
                      {stageTotal > 1 ? (
                        <span className="ml-1 text-[10px] text-ink-400">
                          {stage}/{stageTotal}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-600">
                      {approval ? approval.approverName : '—'}
                      {approval?.approverTitle ? (
                        <span className="block text-[10px] text-ink-400">
                          {approval.approverTitle}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      {approval ? (
                        <StatusStamp
                          variant={
                            approval.decision === 'reject'
                              ? 'rejected'
                              : approval.decision === 'return'
                                ? 'pending'
                                : 'approved'
                          }
                        >
                          {decisionLabel(approval.decision, stage >= stageTotal)}
                        </StatusStamp>
                      ) : (
                        <span className="text-[11px] text-ink-400">
                          {notReached
                            ? 'Not reached'
                            : live && claim.stage === stage
                              ? 'Awaiting decision'
                              : '—'}
                        </span>
                      )}
                    </td>
                    <td className="tnum px-4 py-3 text-[12px] text-ink-500">
                      {approval ? moment(approval.decidedAt) : '—'}
                    </td>
                    <td className="max-w-[20rem] px-4 py-3 text-[12px] leading-relaxed text-ink-500">
                      {approval?.comments ?? '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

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
