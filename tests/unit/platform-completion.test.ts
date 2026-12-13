import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  canGrant,
  canSetStatus,
  accountCapabilities,
} from '@/components/admin/permissions'
import {
  ACCOUNT_STATUSES,
  type AdminActorShape,
  type AdminTargetShape,
} from '@/components/admin/types'

/**
 * 0066 platform completion: break-glass, organisation lifecycle, account
 * lifecycle and the idempotent changelog fan-out.
 *
 * The SQL is not executed here (the RLS suite owns behaviour); these tests pin
 * the contract so a later edit cannot silently drop the reason, the
 * compare-and-set, the chair protection or the audit row.
 */

const MIGRATION = new URL(
  '../../supabase/migrations/0066_platform_completion.sql',
  import.meta.url,
)
const PLATFORM_ACTION = new URL('../../src/server/actions/platform.ts', import.meta.url)
const ADMIN_ACTION = new URL('../../src/server/actions/admin.ts', import.meta.url)
const ACCOUNTS_ACTION = new URL('../../src/server/actions/accounts.ts', import.meta.url)
const NOTIFICATIONS_ACTION = new URL(
  '../../src/server/actions/notifications.ts',
  import.meta.url,
)
const ORG_SEAT_ACTION = new URL('../../src/server/actions/org-seat.ts', import.meta.url)
const ORG_PAGE = new URL('../../src/app/(app)/admin/org/page.tsx', import.meta.url)
const FLAG_MIGRATION = new URL(
  '../../supabase/migrations/0051_onboarding_toggle_lock.sql',
  import.meta.url,
)

function read(url: URL): string {
  return readFileSync(url, 'utf8')
}

const actor = (
  id: string,
  ...roles: AdminActorShape['roles'][number][]
): AdminActorShape => ({
  id,
  roles,
})

const target = (
  id: string,
  status: AdminTargetShape['status'],
  ...roles: AdminTargetShape['roles'][number][]
): AdminTargetShape => ({ id, status, roles })

describe('0066 break-glass lifecycle', () => {
  const sql = read(MIGRATION)

  it('treats a later end row as the end of the grant', () => {
    expect(sql).toMatch(
      /create or replace function app\.platform_break_glass_active\(\)/i,
    )
    expect(sql).toMatch(/platform\.break_glass\.end/i)
    expect(sql).toMatch(/e\.created_at >= s\.created_at/i)
    expect(sql).toMatch(/make_interval\(mins => s\.minutes\)/i)
  })

  it('adds an audited, super-admin-only early end', () => {
    expect(sql).toMatch(
      /create or replace function public\.end_platform_break_glass\(\)/i,
    )
    expect(sql).toMatch(/Only the platform administrator may end break-glass access/i)
    expect(sql).toMatch(/'platform\.break_glass\.end'/i)
    expect(sql).toMatch(
      /grant execute on function public\.end_platform_break_glass\(\)\s*to authenticated, service_role/i,
    )
  })

  it('keeps the request bounds it already had', () => {
    // 0054 holds the request; 0066 must not widen it.
    expect(sql).not.toMatch(
      /request_platform_break_glass[\s\S]{0,400}org_id\s*:\s*'CQST'/i,
    )
  })
})

describe('0066 organisation lifecycle', () => {
  const sql = read(MIGRATION)

  it('allows only a super admin to activate or deactivate an org', () => {
    expect(sql).toMatch(/create or replace function public\.set_org_active\(/i)
    expect(sql).toMatch(
      /if not app\.has_role\('super_admin'\) then\s*raise exception 'Only the platform super administrator may change an organisation''s state'/i,
    )
    expect(sql).toMatch(
      /grant execute on function public\.set_org_active\(uuid, boolean, text\)\s*to authenticated, service_role/i,
    )
  })

  it('requires a reason, protects the home org and audits both directions', () => {
    expect(sql).toMatch(/char_length\(v_reason\) < 5/i)
    expect(sql).toMatch(/The home organisation cannot be deactivated/i)
    expect(sql).toMatch(/'org\.activate'/)
    expect(sql).toMatch(/'org\.deactivate'/)
  })

  it('never creates an account, password or mailbox', () => {
    expect(sql).not.toMatch(/auth\.users|auth\.admin|encrypted_password|create user\b/i)
    expect(sql).not.toMatch(/office_email|chair_email/i)
    expect(sql).not.toMatch(/insert into public\.org_units/i)
  })

  it('backfills the seeded org setup bookkeeping', () => {
    expect(sql).toMatch(/set setup_completed_at = o\.created_at/i)
    expect(sql).toMatch(/code = 'CQST'::citext/i)
  })
})

describe('0066 account lifecycle', () => {
  const sql = read(MIGRATION)

  it('is a compare-and-set with the five states and alumni as terminal', () => {
    expect(sql).toMatch(/create or replace function public\.set_account_status\(/i)
    expect(sql).toMatch(/errcode = '40001'/i)
    expect(sql).toMatch(/An alumni account is terminal and cannot change status/i)
    expect(sql).toMatch(/Only an active account can become alumni/i)
  })

  it('reserves suspension for the platform role and protects the chair', () => {
    expect(sql).toMatch(/Only a platform super administrator may suspend an account/i)
    expect(sql).toMatch(
      /Only a platform super administrator may change the chair''s account status/i,
    )
    expect(sql).toMatch(
      /Transfer the office and chair seats before marking this account alumni/i,
    )
  })

  it('guards the last active super administrator in the database', () => {
    expect(sql).toMatch(
      /The last active super administrator cannot be held, blocked or suspended/i,
    )
    expect(sql).toMatch(/ur\.role_key = 'super_admin'/i)
  })

  it('writes the status audit row and graduates the memberships', () => {
    expect(sql).toMatch(/'account\.status\.change'/i)
    expect(sql).toMatch(/set status = 'alumni'/i)
    expect(sql).toMatch(/where m\.user_id = p_user\s*and m\.status = 'active'/i)
  })

  it('grants the RPC to signed-in users, never anon', () => {
    expect(sql).toMatch(
      /revoke all on function public\.set_account_status\([\s\S]{0,120}from public, anon/i,
    )
    expect(sql).toMatch(
      /grant execute on function public\.set_account_status\([\s\S]{0,120}to authenticated, service_role/i,
    )
  })
})

describe('platform actions use the database contracts', () => {
  const platform = read(PLATFORM_ACTION)
  const admin = read(ADMIN_ACTION)
  const accounts = read(ACCOUNTS_ACTION)

  it('exposes request/end break-glass and org activation', () => {
    expect(platform).toMatch(/export async function requestBreakGlassAction/)
    expect(platform).toMatch(/export async function endBreakGlassAction/)
    expect(platform).toMatch(/export async function setOrgActiveAction/)
    expect(platform).toMatch(/rpc\('request_platform_break_glass'/)
    expect(platform).toMatch(/rpc\('end_platform_break_glass'/)
    expect(platform).toMatch(/rpc\('set_org_active'/)
  })

  it('keeps every platform mutation behind the super-admin + AAL2 gate', () => {
    const actions = [
      'setupOrgAction',
      'setOrgActiveAction',
      'setFeatureFlagAction',
      'publishPlatformChangelogAction',
      'requestBreakGlassAction',
      'endBreakGlassAction',
    ]

    for (const name of actions) {
      const start = platform.indexOf(`export async function ${name}`)
      expect(start, `${name} must exist`).toBeGreaterThan(-1)
      const body = platform.slice(start, start + 900)
      expect(body, `${name} must call requirePlatformAdmin`).toMatch(
        /requirePlatformAdmin\(\)/,
      )
    }
  })

  it('makes the audit a precondition for a flag change', () => {
    expect(platform).toMatch(/writePlatformAudit/)
    expect(platform).toMatch(
      /The flag was not changed: its audit row could not be written/,
    )
  })

  it('writes status changes through the lifecycle RPC with an expected state', () => {
    expect(admin).toMatch(/rpc\('set_account_status'/)
    expect(admin).toMatch(/p_expected_status: target\.status/)
    expect(admin).toMatch(/ban_duration: requiresBan \? '876000h' : 'none'/)
  })

  it('audits credential issuance instead of floating the row', () => {
    expect(accounts).toMatch(/account\.credential\.reset/)
    expect(accounts).toMatch(/account\.credential\.welcome/)
    expect(accounts).not.toMatch(
      /\bawait admin\s*\.from\('audit_log'\)[\s\S]{0,400}\.then\(/,
    )
  })
})

describe('changelog fan-out is idempotent', () => {
  const platform = read(PLATFORM_ACTION)
  const notifications = read(NOTIFICATIONS_ACTION)

  it('uses one stable event key per announcement', () => {
    expect(platform).toMatch(/platform\.changelog\.\$\{args\.id\}/)
  })

  it('relies on the notification unique key to skip duplicates', () => {
    // 0072: the key is (org_id, user_id, event_key), so the same changelog in
    // a second org is its own row while a retry stays a no-op.
    expect(notifications).toMatch(
      /onConflict: NOTIFICATION_ON_CONFLICT,\s*ignoreDuplicates: true/,
    )
  })
})

describe('seat transfer is org-selectable', () => {
  const action = read(ORG_SEAT_ACTION)
  const page = read(ORG_PAGE)

  it('accepts the selected org and checks authority in that org', () => {
    expect(action).toMatch(
      /orgId: z\.string\(\)\.regex\(UUID, 'Choose a valid organisation\.'\)\.optional\(\)/,
    )
    expect(action).toMatch(/managedOrgs/)
    expect(action).toMatch(/managesSelected/)
  })

  it('resolves the org from the query string instead of hard-coding CQST', () => {
    expect(page).toMatch(/searchParams: Promise<\{ org\?: string \| string\[\] \}>/)
    expect(page).not.toMatch(/let org = session\.orgs\.find/)
    expect(page).toMatch(/orgOptions\.find/)
    expect(page).toMatch(/<SeatTransferForm[\s\S]{0,400}orgId=\{orgUnit\.id\}/)
  })
})

describe('feature flags remain super-admin-only', () => {
  const flags = read(FLAG_MIGRATION)

  it('grants writes to no office or chair branch', () => {
    expect(flags).toMatch(/create policy feature_flags_write/i)
    expect(flags).toMatch(/using \(app\.has_role\('super_admin'\)\)/i)
    expect(flags).toMatch(/with check \(app\.has_role\('super_admin'\)\)/i)
    expect(flags).not.toMatch(/feature_flags_write[\s\S]{0,200}is_org_(office|chair)/i)
  })
})

describe('account lifecycle matrix', () => {
  it('offers all five states to the console', () => {
    expect([...ACCOUNT_STATUSES]).toEqual([
      'active',
      'on_hold',
      'blocked',
      'suspended',
      'alumni',
    ])
  })

  it('never lets the office block the chair, even a seat-only one', () => {
    const office = actor('u-office', 'office')
    const chair = target('u-chair', 'active', 'chair')
    const seatOnlyChair: AdminTargetShape = {
      ...target('u-seat-chair', 'active'),
      isChairHolder: true,
    }

    expect(canSetStatus(office, chair, 'blocked')).toBe(false)
    expect(canSetStatus(office, seatOnlyChair, 'blocked')).toBe(false)
    expect(canSetStatus(office, seatOnlyChair, 'on_hold')).toBe(false)

    const caps = accountCapabilities(office, seatOnlyChair)
    expect(caps.canBlock).toBe(false)
    expect(caps.canHold).toBe(false)
  })

  it('lets the platform role act on the chair and suspend', () => {
    const superAdmin = actor('u-sa', 'super_admin')
    const chair = target('u-chair', 'active', 'chair')

    expect(canSetStatus(superAdmin, chair, 'blocked')).toBe(true)
    expect(canSetStatus(superAdmin, target('u-1', 'active', 'phd'), 'suspended')).toBe(
      true,
    )
  })

  it('never reopens alumni', () => {
    const superAdmin = actor('u-sa', 'super_admin')
    const alumni = target('u-alumni', 'alumni', 'phd')

    expect(canSetStatus(superAdmin, alumni, 'active')).toBe(false)
    expect(canGrant(superAdmin, alumni, 'prof')).toBe(false)
  })
})
