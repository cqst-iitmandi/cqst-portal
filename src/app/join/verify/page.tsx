import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Join the portal',
  robots: { index: false, follow: false, nocache: true },
}

/**
 * The emailed-code step is gone: the public form only accepts the two IIT Mandi
 * institute domains, so the address is the verification. Links in mail sent
 * before that change still point here, so the route forwards to the form rather
 * than dead-ending.
 */
export default function VerifyPage() {
  redirect('/join')
}
