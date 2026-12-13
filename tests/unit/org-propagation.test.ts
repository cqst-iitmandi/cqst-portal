import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  auditInsertRow,
  auditRpcArgs,
  isMissingAuditRpc,
  writeAuditRow,
  type AuditClient,
  type AuditError,
  type AuditRowInput,
} from '@/server/services/audit-writer'
import {
  administeredOrgIds,
  canAdministerOrg,
  resolveRecordOrg,
  withOrgId,
} from '@/server/services/org-scope'

/**
 * Tenant propagation for service-role writes (audit 07 C2/H5, 0060 §1/§3/§6).
 *
 * The service role bypasses RLS. A child row it inserts without an explicit
 * `org_id` takes the column default - the actor's primary org, or CQST when
 * there is no JWT - so an approval for org B could create org B's profile but
 * CQST's membership, guide history, project and provisioning row. The pure
 * helpers below are the rule; the source contracts pin the call sites that must
 * use them, because those files are server actions that cannot run in vitest.
 */

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const APP = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

describe('withOrgId — a child row follows its parent', () => {
  it('adds the parent org', () => {
    expect(withOrgId({ scholar_id: 'u1' }, APP)).toEqual({
      scholar_id: 'u1',
      org_id: APP,
    })
  })

  it('omits the column when the parent has no org', () => {
    // Omitting, not NULL: the column default still applies on a database that
    // predates the 0045 backfill (single-org CQST is unchanged).
    expect(withOrgId({ scholar_id: 'u1' }, null)).not.toHaveProperty('org_id')
    expect(withOrgId({ scholar_id: 'u1' }, undefined)).not.toHaveProperty('org_id')
    expect(withOrgId({ scholar_id: 'u1' }, '   ')).not.toHaveProperty('org_id')
  })

  it('never lets the caller row override the parent', () => {
    expect(withOrgId({ org_id: OTHER }, APP).org_id).toBe(APP)
  })

  it('does not mutate its input', () => {
    const row = { scholar_id: 'u1' }
    withOrgId(row, APP)
    expect(row).not.toHaveProperty('org_id')
  })
})

describe('resolveRecordOrg — record org, then recipient, then caller', () => {
  it('takes the first real id', () => {
    expect(resolveRecordOrg(APP, OTHER)).toBe(APP)
    expect(resolveRecordOrg(null, OTHER)).toBe(OTHER)
    expect(resolveRecordOrg(undefined, undefined, APP)).toBe(APP)
  })

  it('treats blank as absent', () => {
    expect(resolveRecordOrg('', '  ', null)).toBeNull()
    expect(resolveRecordOrg(' ', APP)).toBe(APP)
  })
})

describe('canAdministerOrg — no cross-org decisions', () => {
  it('allows the administered org', () => {
    expect(canAdministerOrg(APP, { orgIds: [APP, OTHER] })).toBe(true)
  })

  it('denies another org', () => {
    expect(canAdministerOrg(OTHER, { orgIds: [APP] })).toBe(false)
  })

  it('denies a stale global role once the org plane exists', () => {
    // A transferred-out holder keeps `user_roles.office` for the audit trail but
    // has no seat, so `administeredOrgIds` is empty on a live org plane - the
    // legacy bridge must not reopen it.
    expect(canAdministerOrg(APP, { orgIds: [OTHER], legacyAdmin: true })).toBe(false)
  })

  it('keeps the pre-0045 bridge for a database with no org rows', () => {
    expect(canAdministerOrg(APP, { orgIds: [], legacyAdmin: true })).toBe(true)
    expect(canAdministerOrg(APP, { orgIds: [] })).toBe(false)
  })

  it('lets a platform super_admin act anywhere', () => {
    expect(canAdministerOrg(OTHER, { orgIds: [], isSuperAdmin: true })).toBe(true)
  })

  it('reads a pre-backfill row as transitional, not as a hole', () => {
    expect(canAdministerOrg(null, { orgIds: [APP] })).toBe(true)
  })
})

describe('administeredOrgIds — seat first, never rank', () => {
  it('keeps only office/chair seats', () => {
    expect(
      administeredOrgIds([
        { id: APP, office: true, chair: false },
        { id: OTHER, office: false, chair: true },
        { id: '33333333-3333-3333-3333-333333333333' },
      ]),
    ).toEqual([APP, OTHER])
  })
})

describe('write_audit — one writer, one fallback', () => {
  const base: AuditRowInput = {
    actorId: APP,
    actorRole: 'office',
    action: 'onboarding.approve',
    entityType: 'onboarding_application',
    entityId: 'application-1',
    before: { status: 'office_review' },
    after: { status: 'approved' },
    orgId: APP,
  }

  it('sends the RPC arguments with the record org and no actor', () => {
    const args = auditRpcArgs(base)
    expect(args).toEqual({
      p_action: 'onboarding.approve',
      p_entity_type: 'onboarding_application',
      p_entity_id: 'application-1',
      p_before: { status: 'office_review' },
      p_after: { status: 'approved' },
      p_org_id: APP,
    })
    // The actor is derived from auth.uid() inside the RPC; a caller-supplied id
    // was the forgeable part of the old path.
    expect(args).not.toHaveProperty('actor_id')
    expect(args).not.toHaveProperty('p_actor')
  })

  it('keeps an explicit platform row null and an unknown org absent', () => {
    expect(auditRpcArgs({ ...base, orgId: null }).p_org_id).toBeNull()
    expect(auditInsertRow({ ...base, orgId: null })).toHaveProperty('org_id', null)
    expect(auditInsertRow({ ...base, orgId: undefined })).not.toHaveProperty('org_id')
  })

  it('recognises only a missing function as "fall back"', () => {
    expect(isMissingAuditRpc({ code: 'PGRST202', message: 'nope' })).toBe(true)
    expect(isMissingAuditRpc({ code: '42883', message: 'nope' })).toBe(true)
    expect(
      isMissingAuditRpc({
        message:
          'Could not find the function public.write_audit(p_action, p_entity_type) in the schema cache',
      }),
    ).toBe(true)
    expect(isMissingAuditRpc(null)).toBe(false)
    // A denial is not an absent function: falling back would be the forgeable
    // service-role insert the RPC exists to replace.
    expect(
      isMissingAuditRpc({
        code: '42501',
        message: 'You cannot write an audit row for that organisation',
      }),
    ).toBe(false)
  })

  function fakeClient(steps: { rpc?: AuditError | null; insert?: AuditError | null }): {
    client: AuditClient
    rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>
    inserts: Array<Record<string, unknown>>
  } {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
    const inserts: Array<Record<string, unknown>> = []

    const client: AuditClient = {
      rpc(fn, args) {
        rpcCalls.push({ fn, args })
        return Promise.resolve({ error: steps.rpc ?? null })
      },
      from(table) {
        expect(table).toBe('audit_log')
        return {
          insert(row) {
            inserts.push(row)
            return Promise.resolve({ error: steps.insert ?? null })
          },
        }
      },
    }

    return { client, rpcCalls, inserts }
  }

  it('uses the RPC and never inserts directly when it succeeds', async () => {
    const user = fakeClient({})
    const admin = fakeClient({})
    await expect(
      writeAuditRow(base, { user: user.client, admin: admin.client }),
    ).resolves.toBe(true)
    expect(user.rpcCalls).toHaveLength(1)
    expect(user.rpcCalls[0]?.fn).toBe('write_audit')
    expect(user.inserts).toHaveLength(0)
    expect(admin.inserts).toHaveLength(0)
  })

  it('falls back only when the function is absent, and carries the org', async () => {
    const user = fakeClient({ rpc: { code: 'PGRST202', message: 'not found' } })
    const admin = fakeClient({})

    await expect(
      writeAuditRow(base, { user: user.client, admin: admin.client }),
    ).resolves.toBe(true)
    expect(user.inserts).toHaveLength(1)
    expect(user.inserts[0]).toMatchObject({
      actor_id: APP,
      action: 'onboarding.approve',
      org_id: APP,
    })
  })

  it('reports a policy denial instead of routing around it', async () => {
    const denial = { code: '42501', message: 'denied' }
    const user = fakeClient({ rpc: denial })
    const admin = fakeClient({})

    await expect(
      writeAuditRow(base, { user: user.client, admin: admin.client }),
    ).resolves.toBe(false)
    expect(user.rpcCalls).toHaveLength(1)
    expect(user.inserts).toHaveLength(0)
    expect(admin.inserts).toHaveLength(0)
  })

  it('tries the service role last only in the absent-RPC fallback', async () => {
    const user = fakeClient({
      rpc: { code: '42883', message: 'does not exist' },
      insert: { code: '42501', message: 'denied' },
    })
    const admin = fakeClient({})

    await expect(
      writeAuditRow(base, { user: user.client, admin: admin.client }),
    ).resolves.toBe(true)
    expect(admin.inserts).toHaveLength(1)
    expect(admin.inserts[0]).toHaveProperty('org_id', APP)
  })
})

// ── Source contracts for the service-role call sites ─────────────────────────

describe('onboarding approval writes every child row in the application org', () => {
  const source = repoFile('src/server/actions/onboarding-admin.ts')

  it('resolves the application org once and gates the decision on it', () => {
    expect(source).toContain('let orgId = row.org_id')
    expect(source).toContain('mayDecideApplication(gate.session, row.org_id)')
    expect(source).toContain('onboardingOrgFilter(gate.session)')
  })

  it('carries org_id on the profile and the membership', () => {
    expect(source).toContain('...(orgId ? { org_id: orgId } : {})')
    expect(source).toMatch(/\.from\('org_memberships'\)\s*\.insert\(\{\s*org_id: orgId,/)
  })

  it('carries org_id on guide history, project membership, projects and provisioning', () => {
    expect(source).toMatch(/from\('ta_guide_history'\)[\s\S]{0,300}?withOrgId\(/)
    expect(source).toMatch(/from\('project_members'\)[\s\S]{0,300}?withOrgId\(/)
    expect(source).toMatch(/from\('projects'\)[\s\S]{0,300}?withOrgId\(/)
    expect(source).toMatch(/from\('server_provisioning'\)[\s\S]{0,300}?withOrgId\(/)
    expect(source).toMatch(/from\('scholar_committees'\)[\s\S]{0,300}?withOrgId\(/)
  })

  it('never inserts into audit_log directly', () => {
    expect(source).not.toContain(".from('audit_log')")
    expect(source).toContain('writeAuditRow(')
  })

  it('scopes the service-role application read to the actor orgs', () => {
    expect(repoFile('src/server/queries/onboarding.ts')).toContain(
      "query = query.in('org_id', orgIds)",
    )
  })
})

describe('public event registration and its mail use the event org', () => {
  const source = repoFile('src/server/actions/public-events.ts')

  it('reads the event org', () => {
    expect(source).toMatch(/audience,\s*org_id/)
    expect(source).toMatch(/join_url,\s*status,\s*org_id/)
  })

  it('writes each registration into the event org', () => {
    const inserts =
      source.match(
        /\.from\('event_registrations'\)\s*\.insert\([\s\S]{0,200}?withOrgId\(/g,
      ) ?? []
    expect(inserts).toHaveLength(2)
    expect(source).toContain('event.org_id')
  })

  it('queues the ticket mail in the event org', () => {
    expect(source).toContain('orgId: args.event.org_id')
  })
})

describe('email outbox rows carry the record org', () => {
  const queue = repoFile('src/server/email/queue.ts')

  it('accepts an org from the caller', () => {
    expect(queue).toMatch(
      /export interface QueueEmailInput \{[\s\S]*orgId\?: string \| null/,
    )
  })

  it('resolves the record org then the recipient org for the outbox row', () => {
    expect(queue).toContain('resolveRecordOrg(input.orgId, entry?.meta.orgId)')
    expect(queue).toContain('withOrgId(')
    expect(queue).toMatch(/template,\s*org_id/)
  })

  it('keeps a changelog digest in the recipient org', () => {
    const changelog = repoFile('src/server/email/changelog.ts')
    expect(changelog).toContain('profile.org_id ?? input.orgId ?? null')
    expect(changelog).toContain(
      'if (input.orgId && profile.org_id && profile.org_id !== input.orgId) continue',
    )
  })
})

describe('admin and platform audit rows go through the RPC', () => {
  it('admin writes via writeAuditRow with the target org', () => {
    const admin = repoFile('src/server/actions/admin.ts')
    expect(admin).not.toContain(".from('audit_log')")
    expect(admin).toContain('writeAuditRow(')
    expect(admin).toContain('orgId: auditOrgFor(actor, target)')
  })

  it('platform writes a platform row through writeAuditRow', () => {
    const platform = repoFile('src/server/actions/platform.ts')
    expect(platform).not.toContain(".from('audit_log')")
    expect(platform).toContain('writeAuditRow(')
    expect(platform).toContain('orgId: null')
  })

  it('matches the 0060 migration contract', () => {
    const migration = repoFile('supabase/migrations/0060_org_completeness.sql')
    expect(migration).toContain('create or replace function public.write_audit(')
    expect(migration).toContain('revoke insert on public.audit_log from authenticated')
    expect(migration).toContain('app.guard_audit_insert()')
  })
})
