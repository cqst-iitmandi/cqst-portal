import QRCode from 'qrcode'

import { claimPeople, listClaimApprovals } from '@/components/claims/data'
import { day } from '@/components/claims/format'
import { env } from '@/lib/env'
import { getActiveOrg } from '@/lib/org'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { buildClaimRecordDocument, claimApprovalRole } from '@/server/reports/claim'
import { renderReportPdf } from '@/server/reports/pdf'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await requirePageAccess('/claims')
  const { id } = await context.params
  if (!UUID.test(id)) {
    return new Response('Claim not found.', { status: 404 })
  }

  const supabase = await createClient()

  // RLS enforces role-based visibility: claimant, accepted guide, office, chair, super_admin.
  const { data: claim } = await supabase
    .from('claims')
    .select(
      'id, ref, kind, scheme, title, purpose, incurred_on, total_amount, status, submitted_at, decided_at, decided_by, decision_note, claimant_id, raised_by, route, attempt',
    )
    .eq('id', id)
    .maybeSingle()

  if (!claim) {
    return new Response('Claim not found or not accessible to your role.', { status: 404 })
  }

  const org = await getActiveOrg()

  const [{ data: items }, people, approvals] = await Promise.all([
    supabase
      .from('claim_items')
      .select('description, category, amount')
      .eq('claim_id', claim.id)
      .order('created_at', { ascending: true }),
    claimPeople(
      supabase,
      [claim.claimant_id, claim.decided_by, claim.raised_by].filter(
        (p): p is string => typeof p === 'string',
      ),
    ),
    listClaimApprovals(supabase, claim.id),
  ])

  const claimant = people.get(claim.claimant_id)
  const raiser = claim.raised_by ? people.get(claim.raised_by) : null

  // The guide's name is evidence, not a guess: it comes from the guide stage's
  // recorded approval. A claim that no guide has recommended prints a dash.
  const guideApproval = approvals.find(
    (approval) => claimApprovalRole(claim.route, approval.stage) === 'guide',
  )

  const verifyUrl = `${env.appUrl}/claims/${claim.id}`
  const qrPng = await QRCode.toBuffer(verifyUrl, {
    type: 'png',
    margin: 1,
    width: 240,
    color: { dark: '#0B2545', light: '#FFFFFF' },
  })

  const doc = buildClaimRecordDocument({
    claim: {
      reference: claim.ref ?? claim.id,
      status: claim.status,
      statusLabel: claim.status.replace('_', ' '),
      kind: claim.kind,
      scheme: claim.scheme,
      title: claim.title,
      purpose: claim.purpose,
      incurredOn: day(claim.incurred_on),
      submittedAt: claim.submitted_at ? day(claim.submitted_at) : '—',
      totalAmount: Number(claim.total_amount),
      decidedAt: claim.decided_at ? day(claim.decided_at) : null,
      decidedBy: claim.decided_by ? (people.get(claim.decided_by)?.fullName ?? null) : null,
      decisionNote: claim.decision_note,
    },
    claimant: {
      name: claimant?.fullName ?? 'Member',
      programme: claimant?.roleTitle ?? null,
      advisorName: guideApproval?.approverName ?? null,
    },
    items: (items ?? []).map((item) => ({
      description: item.description,
      category: item.category,
      amount: Number(item.amount),
    })),
    approvals: approvals.map((approval) => ({
      stage: approval.stage,
      role: claimApprovalRole(claim.route, approval.stage),
      decision: approval.decision,
      actorName: approval.approverName,
      actorTitle: approval.approverTitle,
      decidedAt: day(approval.decidedAt),
      comments: approval.comments,
    })),
    attempt: claim.attempt,
    verifyUrl,
    orgCode: org?.code ?? null,
    orgName: org?.name ?? null,
    proxy:
      claim.raised_by !== claim.claimant_id
        ? { raiserName: raiser?.fullName ?? 'CQST Office' }
        : null,
  })

  const pdf = await renderReportPdf(doc, new Uint8Array(qrPng))
  const filename = `${(claim.ref ?? claim.id).replace(/[^A-Za-z0-9]+/g, '-')}-claim-record.pdf`

  return new Response(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}
