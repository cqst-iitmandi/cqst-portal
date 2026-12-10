import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { CreateAccountForm } from '@/components/admin/create-account-form'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New account' }

export default async function NewAccountPage() {
  const session = await requirePageAccess('/admin')

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/users"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          All accounts
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">New account</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Accounts are invitation-only. The person receives a temporary password by email.
        </p>
      </div>

      <CreateAccountForm canCreateSuper={session.roles.includes('super_admin')} />
    </div>
  )
}
