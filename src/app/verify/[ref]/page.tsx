import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react'

import {
  daysLabel,
  formatMoment,
  formatRange,
  sanctioningAuthorityLabel,
  STATUS_LABELS,
  statusVariant,
} from '@/components/leave/copy'
import { StatusStamp } from '@/components/ui/stamp'
import { sha256Hex } from '@/lib/crypto'
import { createAdminClient } from '@/lib/supabase/server'
import type { LeaveDecision, LeaveStatus } from '@/types/database'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Verify Leave Record',
  robots: { index: false, follow: false },
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface VerifyRequestRow {
  id: string
  ref: string | null
  status: LeaveStatus
  starts_on: string
  ends_on: string
  total_days: number
  sanctioning_authority: 'chair' | 'dean_academics'
  decided_at: string | null
}

interface ApprovalChainRow {
  id: string
  request_id: string
  stage: number
  attempt: number
  approver_id: string
  decision: LeaveDecision
  comments: string | null
  decided_at: string
  signature_hash: string
  prev_chain_hash: string | null
}

/**
 * Formats a PostgreSQL `timestamptz` string identically to
 * `to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`
 * in `app.approval_signature()` (`0001_schema.sql`).
 */
function formatUtcMicroseconds(iso: string): string {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      iso.trim(),
    )
  if (!match) {
    const fallback = new Date(iso)
    return Number.isNaN(fallback.getTime())
      ? iso
      : `${fallback.toISOString().slice(0, 19)}.000000`
  }

  const base = match[1] ?? ''
  const frac = (match[2] ?? '').padEnd(6, '0').slice(0, 6)
  const tz = match[3] ?? 'Z'
  const utc = new Date(`${base}${tz}`)
  if (Number.isNaN(utc.getTime())) return `${base}.${frac}`

  return `${utc.toISOString().slice(0, 19)}.${frac}`
}

function recomputeApprovalChain(
  rows: readonly ApprovalChainRow[],
  expectedHeadHash?: string,
): {
  seal: 'VALID' | 'MISMATCH' | 'PENDING'
  headHash: string | null
  stageCount: number
} {
  if (rows.length === 0) {
    return {
      seal: expectedHeadHash ? 'MISMATCH' : 'PENDING',
      headHash: null,
      stageCount: 0,
    }
  }

  let prev: string | null = null

  for (const row of rows) {
    if (row.prev_chain_hash !== prev) {
      return { seal: 'MISMATCH', headHash: rows.at(-1)?.signature_hash ?? null, stageCount: rows.length }
    }

    const parts = [
      prev ?? '',
      row.request_id,
      String(row.stage),
      String(row.attempt),
      row.approver_id,
      row.decision,
      row.comments ?? '',
      formatUtcMicroseconds(row.decided_at),
    ]
    if (prev !== null) {
      parts.push(prev)
    }

    const expected = sha256Hex(parts.join('|'))
    if (expected !== row.signature_hash) {
      return { seal: 'MISMATCH', headHash: rows.at(-1)?.signature_hash ?? null, stageCount: rows.length }
    }

    prev = row.signature_hash
  }

  if (expectedHeadHash && prev && !prev.startsWith(expectedHeadHash)) {
    return { seal: 'MISMATCH', headHash: prev, stageCount: rows.length }
  }

  return { seal: 'VALID', headHash: prev, stageCount: rows.length }
}

/**
 * Public minimal hash verifier (`PLAN §4.1.7`).
 *
 * Intentionally displays ZERO PII: no applicant name, roll number, email,
 * reason, destination, documents, or correspondence.
 */
export default async function PublicVerifyLeavePage({
  params,
  searchParams,
}: {
  params: Promise<{ ref: string }>
  searchParams: Promise<{ h?: string }>
}) {
  const { ref } = await params
  const { h } = await searchParams
  const value = ref.trim()
  if (!value) notFound()

  const admin = createAdminClient()

  let query = admin
    .from('leave_requests')
    .select(
      'id, ref, status, starts_on, ends_on, total_days, sanctioning_authority, decided_at',
    )

  if (UUID.test(value)) {
    query = query.eq('id', value)
  } else if (value.includes('/')) {
    query = query.eq('ref', value)
  } else {
    const serial = value.replace(/[%_]/g, '')
    query = query.like('ref', `CQST/LV/%/${serial}`)
  }

  const { data: requestRows } = await query
    .limit(1)
    .overrideTypes<VerifyRequestRow[], { merge: false }>()

  const record = requestRows?.[0]
  if (!record) notFound()

  const { data: approvalRows } = await admin
    .from('leave_approvals')
    .select(
      'id, request_id, stage, attempt, approver_id, decision, comments, decided_at, signature_hash, prev_chain_hash',
    )
    .eq('request_id', record.id)
    .order('seq', { ascending: true })
    .overrideTypes<ApprovalChainRow[], { merge: false }>()

  const verification = recomputeApprovalChain(
    approvalRows ?? [],
    h?.trim() || undefined,
  )

  return (
    <div className="min-h-dvh bg-paper px-4 py-12 text-ink">
      <main className="mx-auto max-w-lg space-y-6 rounded-sm border border-line bg-surface p-6 sm:p-8">
        <header className="flex items-center justify-between gap-4 border-b border-line pb-5">
          <div className="flex items-center gap-3">
            <Image
              src="/brand/cqst-logo.png"
              alt="CQST"
              width={36}
              height={36}
              unoptimized
              className="size-9 shrink-0 object-contain"
            />
            <div>
              <p className="text-stamp text-gold-700">IIT Mandi · CQST</p>
              <h1 className="mt-0.5 font-display text-xl text-ink">
                Leave Record Verification
              </h1>
            </div>
          </div>
          <StatusStamp variant={statusVariant(record.status)}>
            {STATUS_LABELS[record.status]}
          </StatusStamp>
        </header>

        <div
          role="status"
          className={
            verification.seal === 'VALID'
              ? 'flex items-start gap-3 rounded-xs border border-success/40 bg-success-soft/50 p-4 text-success'
              : verification.seal === 'MISMATCH'
                ? 'flex items-start gap-3 rounded-xs border border-danger/40 bg-danger-soft/50 p-4 text-danger'
                : 'flex items-start gap-3 rounded-xs border border-line bg-paper p-4 text-ink-600'
          }
        >
          {verification.seal === 'VALID' ? (
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          ) : verification.seal === 'MISMATCH' ? (
            <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          ) : (
            <ShieldQuestion aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          )}
          <div>
            <p className="text-stamp">Seal: {verification.seal}</p>
            <p className="mt-1 text-[12px] leading-relaxed">
              {verification.seal === 'VALID'
                ? `Approval hash chain verified across ${verification.stageCount} recorded decision${verification.stageCount === 1 ? '' : 's'}.`
                : verification.seal === 'MISMATCH'
                  ? 'The stored approval hash chain or supplied digest did not match.'
                  : 'No signed approval entries have been recorded yet.'}
            </p>
          </div>
        </div>

        <dl className="divide-y divide-line rounded-xs border border-line text-[13px]">
          <VerifyRow label="Reference" value={record.ref ?? record.id} mono />
          <VerifyRow label="Status" value={STATUS_LABELS[record.status]} />
          <VerifyRow
            label="Dates"
            value={formatRange(record.starts_on, record.ends_on)}
          />
          <VerifyRow
            label="Duration"
            value={daysLabel(Number(record.total_days))}
          />
          <VerifyRow
            label="Sanctioning Authority"
            value={sanctioningAuthorityLabel(record.sanctioning_authority)}
          />
          <VerifyRow
            label="Decided At"
            value={formatMoment(record.decided_at)}
            mono
          />
          {verification.headHash ? (
            <VerifyRow
              label="Chain Head Digest"
              value={`${verification.headHash.slice(0, 24)}…`}
              mono
            />
          ) : null}
        </dl>

        <p className="text-[11px] leading-relaxed text-ink-400">
          For privacy, this public verification endpoint displays only reference dates,
          status, sanctioning authority, and cryptographic chain integrity — no personal
          or medical details are exposed.
        </p>
      </main>
    </div>
  )
}

function VerifyRow({
  label,
  value,
  mono = false,
}: {
  label: string
  value: string
  mono?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
      <dt className="text-[12px] text-ink-400">{label}</dt>
      <dd
        className={
          mono
            ? 'tnum text-right font-mono text-[12px] text-ink'
            : 'tnum text-right text-[13px] text-ink'
        }
      >
        {value}
      </dd>
    </div>
  )
}
