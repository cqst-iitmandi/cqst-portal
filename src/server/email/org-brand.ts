import 'server-only'

import { cache } from 'react'

import { orgBranding, type OrgBranding } from '@/lib/branding'
import { createAdminClient } from '@/lib/supabase/server'

/**
 * Email branding from a record.
 *
 * Email call sites know different things: a session knows the org id and code, a
 * queued row knows only the id, and a public action may know neither. This
 * resolves whatever is available into one `OrgBranding` and never invents a
 * tenant — an unresolvable org becomes the neutral "Portal" mark, not CQST.
 *
 * The row lookup is request-cached so a workflow that sends five messages to
 * five people reads `org_units` once.
 */

const orgRowById = cache(async (orgId: string) => {
  try {
    const admin = createAdminClient()
    const { data } = await admin
      .from('org_units')
      .select('code, name')
      .eq('id', orgId)
      .maybeSingle()
    return data
  } catch {
    // A missing service role (a probe, a test) is not a reason to fail mail.
    return null
  }
})

export interface EmailOrgInput {
  /** Active org code, when the caller has it. */
  orgCode?: string | null
  /** Org name from the session, when the caller has it. */
  orgName?: string | null
  /** Record org id; used only when no code was supplied. */
  orgId?: string | null
}

export async function resolveEmailOrg(input: EmailOrgInput = {}): Promise<OrgBranding> {
  if (!input.orgCode?.trim() && input.orgId) {
    const row = await orgRowById(input.orgId)
    if (row) return orgBranding({ code: row.code, name: row.name })
  }

  return orgBranding({ code: input.orgCode, name: input.orgName })
}

/**
 * "<short> Portal" for a resolved org, or just "Portal" when nothing is known
 * (so the neutral fallback never reads "Portal Portal").
 */
export function emailPortalLabel(org: OrgBranding): string {
  return org.code ? `${org.shortName} Portal` : org.shortName
}

/** "the CQST office" for a known org, "your office" when none is resolved. */
export function emailOfficeLabel(org: OrgBranding): string {
  return org.code ? `the ${org.shortName} office` : 'your office'
}
