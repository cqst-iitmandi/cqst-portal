import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { Mail } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { orgBranding } from '@/lib/branding'
import { signOutAction } from '@/server/actions/auth'
import { getSession } from '@/server/auth/session'

export const metadata: Metadata = { title: 'Portal access ended' }

/**
 * The explanation a course-based student reads when there is no live MTP or
 * internship (0049). It lives outside the `(app)` shell on purpose: the shell
 * itself requires the access this page is explaining the absence of.
 *
 * The org comes from the session, not a constant: a school's student must not
 * be told to write to the CQST office. An org that publishes no office contact
 * gets the neutral "portal office" wording instead of a borrowed address.
 */
export default async function AccessEndedPage() {
  const session = await getSession()

  if (!session) redirect('/login')

  // A person with access has no reason to be here; do not show a dead end.
  if (session.hasActiveStudentAccess) redirect('/dashboard')

  const org = orgBranding({ code: session.orgCode, name: session.orgName })
  const officeLabel = org.code ? `${org.shortName} office` : 'portal office'
  const office = org.office

  return (
    <div className="text-center">
      <span aria-hidden="true" className="mx-auto block h-px w-10 bg-gold" />
      <h1 className="mt-6 font-display text-[30px] leading-tight text-ink">
        Portal access has ended
      </h1>
      <p className="mt-3 text-[13px] leading-relaxed text-ink-600">
        You are signed in as{' '}
        <span className="font-medium text-ink">{session.fullName}</span>, but access for
        this programme is granted only while an MTP or internship is active, or while a
        recorded postdoctoral or project-staff tenure is in date.
      </p>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
        Your account has not been deleted and your records are kept. If an assignment or
        tenure was extended, ask the {officeLabel} to update the end date; if it is
        complete, no further action is needed.
      </p>

      <div className="mt-7 flex flex-col items-center gap-2.5">
        {office ? (
          <a
            href={`mailto:${office.email}?subject=Portal%20access%20ended`}
            className={buttonVariants({ variant: 'primary', size: 'md' })}
          >
            <Mail aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Contact the {officeLabel}
          </a>
        ) : null}
        <form action={signOutAction}>
          <button
            type="submit"
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            Sign out
          </button>
        </form>
      </div>

      <p className="mt-6 text-[11px] leading-relaxed text-ink-400">
        {office ? (
          <>
            Office: {office.email}
            {office.phone ? ` · ${office.phone}` : ''}
            <br />
          </>
        ) : null}
        <Link
          href="/join"
          className="mt-1 inline-block underline-offset-4 hover:underline"
        >
          Read about joining
        </Link>
      </p>
    </div>
  )
}
