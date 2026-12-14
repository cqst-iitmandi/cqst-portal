import type { ReactNode } from 'react'
import Link from 'next/link'
import { LockKeyhole } from 'lucide-react'

import { Card, CardContent } from '@/components/ui/card'
import { orgBranding } from '@/lib/branding'
import { isCqstOrg } from '@/lib/org-features'
import { getSession } from '@/server/auth/session'

/**
 * CQST-only boundary for the Server & HPC guide.
 *
 * Every page under `/guide/server` documents one tenant's machine: its
 * addresses, shared account names, NAS layout, fair-use limits and who
 * provisions access. A member of another org must not read it, whether they
 * arrive from the guide index or type the URL. The gate sits in the segment
 * layout so a new sub-page cannot be added without it — the page bodies keep
 * their CQST-specific content and are never rendered for another org.
 */
export default async function ServerGuideLayout({ children }: { children: ReactNode }) {
  const session = await getSession()

  if (session && isCqstOrg(session.orgCode)) return <>{children}</>

  const org = orgBranding({ code: session?.orgCode, name: session?.orgName })
  const orgLabel = session
    ? session.orgName?.trim() || org.shortName
    : 'your organisation'

  return (
    <div className="mx-auto w-full max-w-xl py-10">
      <Card>
        <CardContent className="space-y-3 pt-6">
          <p className="flex items-center gap-2 text-stamp text-gold-700">
            <LockKeyhole aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Reference
          </p>
          <h1 className="font-display text-2xl leading-tight text-ink">
            Not available for this organisation
          </h1>
          <p className="text-[13px] leading-relaxed text-ink-500">
            The Server &amp; HPC guide documents CQST&apos;s own machine — its addresses,
            shared accounts and fair-use limits — so it is not shown to {orgLabel}. Ask
            your office about compute access for your organisation.
          </p>
          <Link
            href="/guide"
            className="inline-block text-[13px] font-medium text-ink underline decoration-gold underline-offset-4"
          >
            Back to the roles guide
          </Link>
        </CardContent>
      </Card>
    </div>
  )
}
