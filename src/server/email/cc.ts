import 'server-only'

import { resolvableCcRoles } from '@/lib/notification-policy'

import { dedupeRecipients } from './broadcast'
import { chairRecipients, officeRecipients } from './recipients'
import type { EmailAddress } from './types'

/**
 * The CC half of the To/CC/BCC matrix (docs/NOTIFICATIONS_AND_SCALE.md §3).
 *
 * **To** is the person who must act, **CC** is the accountable role. The call
 * site already knows the addressees; the only slots the runtime can add without
 * the record are the office and chair seats. A guide, applicant, invitee or
 * audience is deliberately not guessed here, so a decision is never copied to
 * the wrong person.
 *
 * The seats are resolved through `recipients.ts`, so a transfer moves the CC
 * line exactly as it moves the addressees. A person who is both the addressee
 * and the office holder receives one copy.
 */
const MAX_CC = 10

export async function resolveCcRecipients(
  eventKey: string,
  to: readonly EmailAddress[],
  orgId?: string | null,
): Promise<EmailAddress[]> {
  const roles = resolvableCcRoles(eventKey)
  if (roles.length === 0) return []

  const [office, chair] = await Promise.all([
    roles.includes('office_seat') ? officeRecipients(orgId) : Promise.resolve([]),
    roles.includes('chair_seat') ? chairRecipients(orgId) : Promise.resolve([]),
  ])

  const alreadyAddressed = new Set(
    to.map((recipient) => recipient.email.trim().toLowerCase()),
  )

  return dedupeRecipients([...office, ...chair])
    .filter((recipient) => !alreadyAddressed.has(recipient.email.trim().toLowerCase()))
    .slice(0, MAX_CC)
}
