/**
 * Record-scoped email branding for the action layer.
 *
 * `src/server/email/org-brand.ts` resolves an org id into a letterhead, but an
 * action is the only place that knows *which record* a message is about. The
 * caller's active org is not that record's org: an office holder working in one
 * org may decide a claim, booking or meeting in another, and a platform
 * super_admin has no active org at all. Passing `session.orgCode` for another
 * org's record would print the wrong letterhead, and passing the session id to
 * `sendPortalEmail`'s `orgId` would stamp the `email_outbox` row (and the bell)
 * in the wrong tenant.
 *
 * Call sites therefore take the org from the row they just read, or from the
 * target account's `profiles.org_id`. The session's org is passed only where the
 * record was just created in it (the insert default is the active org), or
 * where the record is genuinely org-less and the neutral "Portal" is correct.
 *
 * Not a `'use server'` module: these are helpers, not actions.
 */

import type { OrgBranding } from '@/lib/branding'
import {
  emailOfficeLabel,
  emailPortalLabel,
  resolveEmailOrg,
} from '@/server/email/org-brand'

export interface ActionEmailOrg {
  /** The record's org id: the outbox row and the in-app notification carry it. */
  orgId: string | null
  org: OrgBranding
  /** "<short> Portal" for a resolved org, "Portal" when none is known. */
  portalLabel: string
  /** "the CQST office" / "your office" — mid-sentence. */
  officeLabel: string
  /** "The CQST office" / "The office" — sentence start. */
  officeSentenceLabel: string
  /** "CQST member" / "member" — after an article. */
  memberLabel: string
  /** The org's full name, or "the organisation" when none is known. */
  orgLabel: string
  /** "CQST, IIT Mandi" / "IIT Mandi" — plain-text sign-off. */
  signOff: string
}

/**
 * Resolve the org a record belongs to. Never mix a record's `orgId` with the
 * caller's `orgCode`: `resolveEmailOrg` prefers a supplied code, so doing that
 * would silently brand another org's record as the caller's tenant.
 */
export async function actionEmailOrg(
  input: {
    orgId?: string | null
    orgCode?: string | null
    orgName?: string | null
  } = {},
): Promise<ActionEmailOrg> {
  const orgId = input.orgId?.trim() || null
  const org = orgId
    ? await resolveEmailOrg({ orgId })
    : await resolveEmailOrg({ orgCode: input.orgCode, orgName: input.orgName })

  return {
    orgId,
    org,
    portalLabel: emailPortalLabel(org),
    officeLabel: emailOfficeLabel(org),
    officeSentenceLabel: org.code ? `The ${org.shortName} office` : 'The office',
    memberLabel: org.code ? `${org.shortName} member` : 'member',
    orgLabel: org.code ? org.name : 'the organisation',
    signOff: org.code ? `${org.shortName}, IIT Mandi` : 'IIT Mandi',
  }
}

/**
 * Subject tag: a DB-minted reference (`CQST/LV/2026/0042`) is kept as it is,
 * a bare number is prefixed with the record org's code, and a message with no
 * reference is tagged with the org ("Portal" when none is known).
 */
export function actionSubjectTag(org: OrgBranding, reference?: string | null): string {
  const ref = reference?.trim() ?? ''
  if (!ref) return `[${org.shortName}]`
  if (ref.includes('/')) return `[${ref}]`
  return `[${org.shortName}/${ref}]`
}
