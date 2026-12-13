import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  adminScopeFor,
  orgIdFilterFor,
  sessionMayAdministerOrg,
} from '@/server/services/org-scope'

/**
 * Service-role tenant propagation, second wave (audit 07 C2/H5, 0060 §1/§3).
 *
 * The service role bypasses RLS, and `org_id`'s column default is
 * `coalesce(app.active_org_id(), app.default_org_id())`. With no JWT - a public
 * form, a cron job, or any admin-client write - that default resolves to CQST.
 * A child row written for a second org therefore landed in CQST and was either
 * invisible to its parent or visible to the wrong tenant.
 *
 * These are **source contracts**: the actions and mail modules import
 * `server-only`/`next/cache` and cannot run in vitest, so the test pins the call
 * sites that must carry the parent record's org. The pure helpers are tested
 * directly.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const APP = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

const session = (input: {
  orgId?: string | null
  roles?: string[]
  orgs?: Array<{ id: string; office?: boolean; chair?: boolean }>
}) => ({
  orgId: input.orgId ?? null,
  roles: input.roles ?? [],
  orgs: input.orgs ?? [],
})

describe('adminScopeFor — seat first, legacy bridge last', () => {
  it('collects only the orgs with a live office/chair seat', () => {
    const scope = adminScopeFor(
      session({
        orgId: APP,
        roles: ['office'],
        orgs: [{ id: APP, office: true }, { id: OTHER }],
      }),
    )
    expect(scope.orgIds).toEqual([APP])
    expect(scope.isSuperAdmin).toBe(false)
    expect(scope.legacyAdmin).toBe(false)
  })

  it('keeps the pre-0045 bridge only with no org plane at all', () => {
    expect(
      adminScopeFor(session({ roles: ['office'], orgs: [] })).legacyAdmin,
    ).toBe(true)
    // A live org plane with no seat for this person is not a bridge: a
    // transferred-out holder keeps the role row but must not administer.
    expect(
      adminScopeFor(session({ orgId: OTHER, roles: ['office'], orgs: [{ id: OTHER }] }))
        .legacyAdmin,
    ).toBe(false)
  })
})

describe('sessionMayAdministerOrg — no cross-org writes', () => {
  it('allows the administered org and denies another', () => {
    const actor = session({ orgId: APP, roles: ['office'], orgs: [{ id: APP, office: true }] })
    expect(sessionMayAdministerOrg(actor, APP)).toBe(true)
    expect(sessionMayAdministerOrg(actor, OTHER)).toBe(false)
  })

  it('lets a platform super_admin act outside the org plane', () => {
    const actor = session({ roles: ['super_admin'] })
    expect(sessionMayAdministerOrg(actor, OTHER)).toBe(true)
  })

  it('reads a pre-backfill row (no org) as transitional', () => {
    const actor = session({ orgs: [{ id: APP, office: true }] })
    expect(sessionMayAdministerOrg(actor, null)).toBe(true)
  })
})

describe('orgIdFilterFor — the predicate a tenant read carries', () => {
  it('narrows to the administered orgs', () => {
    const actor = session({ orgs: [{ id: APP, office: true }, { id: OTHER, chair: true }] })
    expect(orgIdFilterFor(actor)).toEqual([APP, OTHER])
  })

  it('leaves a super_admin and a pre-org database unscoped', () => {
    expect(orgIdFilterFor(session({ roles: ['super_admin'] }))).toBeUndefined()
    expect(orgIdFilterFor(session({ roles: ['office'], orgs: [] }))).toBeUndefined()
  })
})

// ── The tables that carry org_id (verified against the live schema) ──────────

const ORG_TABLES = new Set([
  'academic_calendar_items',
  'announcements',
  'audit_log',
  'booking_invites',
  'bug_reports',
  'chat_channel_members',
  'chat_channels',
  'chat_messages',
  'claim_approvals',
  'claim_cycles',
  'claims',
  'conference_approvals',
  'conference_budget_lines',
  'conference_requests',
  'digests',
  'email_action_tokens',
  'email_attachments',
  'email_messages',
  'email_outbox',
  'email_threads',
  'email_triage',
  'event_occurrences',
  'event_registrations',
  'event_reminders',
  'event_speakers',
  'events',
  'freeze_windows',
  'hall_bookings',
  'internships',
  'invitations',
  'leave_attachments',
  'leave_balances',
  'leave_comments',
  'leave_delegations',
  'leave_requests',
  'meeting_invitees',
  'meeting_minutes',
  'meetings',
  'mtp_students',
  'notification_preferences',
  'notifications',
  'office_requests',
  'onboarding_applications',
  'profiles',
  'progress_report_decisions',
  'project_members',
  'projects',
  'reimbursements',
  'resources',
  'review_cycles',
  'rooms',
  'scholar_committee_members',
  'scholar_committees',
  'scholar_progress_reports',
  'server_provisioning',
  'ta_duties',
  'ta_incharge_assignments',
  'ta_guide_history',
  'tickets',
  'travel_itineraries',
  'workspace_tasks',
])

/** Tables in these files whose insert payload is built by a helper above. */
const PAYLOAD_EXEMPTIONS = new Map<string, string>([
  [
    'src/server/actions/onboarding-admin.ts:profiles',
    'insert(profileRow): org_id is in the row literal below',
  ],
  [
    'src/server/email/queue.ts:email_outbox',
    'upsert(insert): org_id is applied by withOrgId when the payload is built',
  ],
  [
    'src/server/email/recipient-policy.ts:notifications',
    'upsert(chunkRows): NotificationInsert requires org_id on every row',
  ],
])

const OWNED_FILES = [
  'src/server/actions/onboarding-admin.ts',
  'src/server/actions/public-events.ts',
  'src/server/actions/student-access.ts',
  'src/server/actions/accounts.ts',
  'src/server/actions/admin.ts',
  'src/server/email/queue.ts',
  'src/server/email/notify.ts',
  'src/server/email/changelog.ts',
  'src/server/email/recipient-policy.ts',
  'src/server/queries/onboarding.ts',
  'src/server/queries/org-context.ts',
] as const

interface WriteSite {
  file: string
  table: string
  kind: 'insert' | 'upsert'
  carried: boolean
}

/**
 * Every `.insert(`/`.upsert(` in the owned files that names a table carrying
 * `org_id`, and whether the payload carries the org.
 *
 * The table is resolved from the nearest preceding `.from('...')` so a read
 * that happens to precede another statement's insert is not misattributed.
 */
function writeSites(source: string, file: string): WriteSite[] {
  const sites: WriteSite[] = []

  for (const match of source.matchAll(/\.(insert|upsert)\(/g)) {
    const kind = match[1] === 'upsert' ? 'upsert' : 'insert'
    const index = match.index ?? 0
    const before = source.slice(Math.max(0, index - 240), index)
    const fromMatch = [...before.matchAll(/\.from\('([a-z_]+)'\)/g)].pop()
    const table = fromMatch?.[1] ?? ''
    if (!ORG_TABLES.has(table)) continue

    const after = source.slice(index, index + 700)
    const wrapped = source.slice(Math.max(0, index - 300), index)

    const carried =
      /\borg_id\s*:/.test(after) || /withOrgId\(/.test(after) || /withOrgId\(/.test(wrapped)

    sites.push({ file, table, kind, carried })
  }

  return sites
}

describe('service-role writes carry the parent org', () => {
  for (const file of OWNED_FILES) {
    it(`${file} — every org-table insert names org_id`, () => {
      const source = repoFile(file)
      const unpatched = writeSites(source, file).filter(
        (site) => !site.carried && !PAYLOAD_EXEMPTIONS.has(`${file}:${site.table}`),
      )

      expect(
        unpatched.map((site) => `${site.table}.${site.kind}`),
        'a service-role write into a tenant table without an explicit org_id ' +
          "takes the column default, which is CQST when there is no JWT",
      ).toEqual([])
    })
  }

  it('covers every owned call site rather than silently finding none', () => {
    const total = OWNED_FILES.reduce(
      (count, file) => count + writeSites(repoFile(file), file).length,
      0,
    )
    expect(total).toBeGreaterThan(15)
  })

  it('documents the payload-variable exemptions, not bare inserts', () => {
    const onboarding = repoFile('src/server/actions/onboarding-admin.ts')
    expect(onboarding).toContain('...(orgId ? { org_id: orgId } : {})')
    expect(onboarding).toMatch(/\.insert\(profileRow as TablesInsert<'profiles'>\)/)

    const queue = repoFile('src/server/email/queue.ts')
    expect(queue).toContain('const outboxOrgId = resolveRecordOrg(')
    expect(queue).toMatch(/withOrgId\(\s*\{/)
    expect(queue).toContain('outboxOrgId,')

    const policy = repoFile('src/server/email/recipient-policy.ts')
    expect(policy).toMatch(/export interface NotificationInsert \{\s*user_id: string\s*org_id/)
  })
})

// ── Onboarding approval: every child row follows the application org ────────

describe('onboarding-admin — the application org is resolved once and reused', () => {
  const source = repoFile('src/server/actions/onboarding-admin.ts')

  it('resolves the org from the application and gates the decision on it', () => {
    expect(source).toContain('let orgId = row.org_id')
    expect(source).toContain('mayDecideApplication(gate.session, row.org_id)')
    expect(source).toContain('orgIdFilterFor(session)')
  })

  it('writes the profile and the membership into that org', () => {
    expect(source).toContain('...(orgId ? { org_id: orgId } : {})')
    const memberships = source.match(/\.from\('org_memberships'\)/g) ?? []
    expect(memberships.length).toBeGreaterThan(0)
    expect(source).toMatch(
      /\.from\('org_memberships'\)[\s\S]{0,400}?\.insert\(\{\s*org_id: orgId,/,
    )
  })

  it('carries org_id on every other tenant child row', () => {
    for (const table of [
      'ta_guide_history',
      'project_members',
      'scholar_committees',
      'projects',
      'server_provisioning',
    ]) {
      expect(source).toMatch(
        new RegExp(`from\\('${table}'\\)[\\s\\S]{0,400}?withOrgId\\(`),
      )
    }
  })

  it('leaves the org-less tables alone', () => {
    // `user_roles`, `prof_groups` and `advisor_assignments` have no org_id
    // column (live schema); their tenant is the profile they hang from, so an
    // org_id field here would be a type error, not a fix.
    expect(source).toMatch(/\.from\('user_roles'\)\.insert\(\{/)
    expect(source).toMatch(/\.from\('prof_groups'\)/)
    expect(source).toMatch(/\.from\('advisor_assignments'\)/)
  })

  it('looks a project code up inside the application org (0069)', () => {
    // `projects.code` became unique per org in 0069. A global lookup would let
    // another org's code look taken and silently skip the applicant's project.
    expect(source).toMatch(
      /\.from\('projects'\)\s*\.select\('id'\)\s*\.eq\('code', project\.code\)/,
    )
    expect(source).toContain("if (orgId) existingQuery = existingQuery.eq('org_id', orgId)")
    expect(source).toMatch(/existingQuery\.maybeSingle\(\)/)
    expect(repoFile('supabase/migrations/0069_per_org_natural_keys.sql')).toContain(
      'create unique index if not exists projects_org_code_idx',
    )
  })

  it('audits through the one writer with the record org', () => {
    expect(source).not.toContain(".from('audit_log')")
    expect(source).toContain('writeAuditRow(')
    expect(source).toMatch(/orgId,\n\s*\}\)\n\s*\n\s*\/\/ ── Mail/)
  })
})

// ── Student access: an assignment only in an org the actor administers ──────

describe('student-access — every assignment write is org-gated', () => {
  const source = repoFile('src/server/actions/student-access.ts')

  it('reuses the shared seat rule instead of a local copy', () => {
    expect(source).toContain('sessionMayAdministerOrg(session, orgId)')
    expect(source).toContain('function mayManageAssignmentOrg(')
  })

  it('gates create, extend and end on the record org', () => {
    const actionBody = (name: string): string => {
      const start = source.indexOf(`export async function ${name}`)
      expect(start, `${name} is present`).toBeGreaterThan(-1)
      const next = source.indexOf('export async function', start + 1)
      return source.slice(start, next === -1 ? undefined : next)
    }

    for (const name of [
      'createMtpAssignment',
      'createInternship',
      'extendAssignment',
      'endAssignment',
    ]) {
      expect(actionBody(name), `${name} must refuse another org`).toContain(
        'mayManageAssignmentOrg(',
      )
    }

    // create MTP, external-intern account branch, create internship, extend MTP,
    // extend internship, end MTP, end internship.
    expect((source.match(/mayManageAssignmentOrg\(session,/g) ?? []).length).toBeGreaterThanOrEqual(5)
    expect(source).toMatch(/mayManageAssignmentOrg\(session, row\.org_id\)/)
  })

  it('writes the assignment, membership and audit rows in that org', () => {
    expect(source).toMatch(/\.from\('mtp_students'\)[\s\S]{0,400}?\.insert\(\{\s*org_id: orgId,/)
    expect(source).toMatch(/\.from\('internships'\)[\s\S]{0,400}?\.insert\(\{\s*org_id: orgId,/)
    expect(source).toMatch(
      /\.from\('org_memberships'\)\s*\.insert\(\{\s*org_id: input\.orgId,/,
    )
    expect(source).toMatch(/\.from\('audit_log'\)[\s\S]{0,300}?org_id: orgId,/)
  })

  it('keeps a guide or supervisor inside the same org', () => {
    expect(source).toMatch(/const \{ data: guide \} = await admin/)
    expect(source).toMatch(/guide\.org_id !== orgId/)
    expect(source).toMatch(/supervisor\.org_id !== orgId/)
  })
})

// ── Accounts: the target account's org, not the actor's active org ──────────

describe('accounts — credential and guide writes follow the target org', () => {
  const source = repoFile('src/server/actions/accounts.ts')

  it('refuses a credential link for another org', () => {
    expect(source).toMatch(/select\('email, full_name, org_id'\)/)
    expect(source).toContain('sessionMayAdministerOrg(actor, profile.org_id)')
    expect(source).toContain(
      'const auditOrgId = profile.org_id ?? (actor.isSuperAdmin ? null : actor.orgId)',
    )
    expect(source).toMatch(/org_id: auditOrgId,/)
  })

  it('refuses a guide assignment across orgs and audits the scholar org', () => {
    expect(source).toContain('sessionMayAdministerOrg(session, studentProfile.org_id)')
    expect(source).toMatch(/advisorProfile\.org_id !== studentProfile\.org_id/)
    expect(source).toMatch(
      /org_id: studentProfile\.org_id \?\? \(session\.isSuperAdmin \? null : session\.orgId\)/,
    )
  })

  it('still writes the new account into the console org', () => {
    expect(source).toContain('org_id: platformAccount ? null : orgId,')
    expect(source).toMatch(
      /\.from\('org_memberships'\)\.insert\(\{\s*org_id: orgId,/,
    )
    expect(source).toMatch(/org_id: platformAccount \? null : orgId,\n\s*\}\)/)
  })
})

// ── Email: the outbox row and the bell follow the record org ───────────────

describe('email queue — record org, then recipient org, never the default', () => {
  const queue = repoFile('src/server/email/queue.ts')
  const notify = repoFile('src/server/email/notify.ts')
  const changelog = repoFile('src/server/email/changelog.ts')

  it('accepts and resolves the caller org for the outbox row', () => {
    expect(queue).toMatch(/orgId\?: string \| null/)
    expect(queue).toContain('const outboxOrgId = resolveRecordOrg(')
    expect(queue).toMatch(/withOrgId\(\s*\{[\s\S]{0,400}?outboxOrgId,/)
  })

  it('writes in-app rows in the record org, then the recipient org', () => {
    const rows = queue.match(/org_id: resolveRecordOrg\(input\.orgId, [a-z]+\.orgId\)/g) ?? []
    expect(rows).toHaveLength(2)
  })

  it('keeps digest items in the record org too', () => {
    expect(queue).toMatch(/org_id: resolveRecordOrg\(input\.orgId, profile\.org_id\)/)
    expect(queue).toMatch(/org_id: resolveRecordOrg\(row\.org_id, info\.orgId\)/)
  })

  it('passes the caller org through the workflow mail', () => {
    expect(notify).toContain('orgId: input.orgId ?? null,')
    expect(notify).toMatch(/org_id: resolveRecordOrg|org_id: content\.orgId \?\? item\.meta\.orgId/)
  })

  it('keeps a changelog digest in the recipient org', () => {
    expect(changelog).toContain('profile.org_id ?? input.orgId ?? null')
    expect(changelog).toContain(
      'if (input.orgId && profile.org_id && profile.org_id !== input.orgId) continue',
    )
  })
})

// ── Public events: the event org is the registration's org ─────────────────

describe('public-events — registration and ticket mail use the event org', () => {
  const source = repoFile('src/server/actions/public-events.ts')

  it('reads the event org and writes it on both insert paths', () => {
    expect(source).toMatch(/audience,\s*org_id/)
    const inserts = source.match(
      /\.from\('event_registrations'\)\s*\.insert\([\s\S]{0,300}?withOrgId\(/g,
    )
    expect(inserts).toHaveLength(2)
  })

  it('queues the ticket mail in the event org', () => {
    expect(source).toContain('orgId: args.event.org_id')
  })
})

// ── Admin console: audit rows follow the target profile ───────────────────

describe('admin console — audit rows carry the target org', () => {
  const source = repoFile('src/server/actions/admin.ts')

  it('never inserts into the audit ledger directly', () => {
    expect(source).not.toContain(".from('audit_log')")
    expect(source).toContain('writeAuditRow(')
    expect(source).toContain('orgId: auditOrgFor(actor, target)')
  })

  it('resolves the audit org from the target, then the actor', () => {
    expect(source).toContain(
      'return target.primaryOrgId ?? actor.orgId',
    )
  })
})
