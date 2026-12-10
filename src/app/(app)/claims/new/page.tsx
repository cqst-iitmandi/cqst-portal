import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { ClaimForm } from '@/components/claims/claim-form'
import { canRaiseFor as canRaiseForRole, canSubmitClaims } from '@/lib/access'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Submit bills' }

export default async function NewClaimPage() {
  const session = await requirePageAccess('/claims/new')
  const canRaiseFor = canRaiseForRole(session.roles)
  const canSelfSubmit = canSubmitClaims(session.roles)
  const requireOnBehalfOf = canRaiseFor && !canSelfSubmit

  const supabase = await createClient()
  let people: Array<{ id: string; full_name: string; email: string }> = []

  if (canRaiseFor && session.status === 'active') {
    const { data } = await supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('status', 'active')
      .neq('id', session.id)
      .order('full_name')
      .limit(500)

    people = data ?? []
  }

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
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          {requireOnBehalfOf ? 'Raise bill on behalf' : 'Submit bills'}
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          One receipt per bill. Accepted formats are JPEG, PNG and PDF, up to
          10 MB each.
        </p>
      </div>

      {session.status !== 'active' ? (
        <p
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] text-warning"
        >
          Your account is not active, so new bills cannot be submitted.
        </p>
      ) : (
        <ClaimForm
          canRaiseFor={canRaiseFor}
          requireOnBehalfOf={requireOnBehalfOf}
          people={people}
        />
      )}
    </div>
  )
}
