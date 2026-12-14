import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Email org context in the action layer.
 *
 * The white-label sweep moved the email layer onto `resolveEmailOrg`, but a
 * message is only branded correctly when the call site passes **the record's**
 * org. A caller's active org is not the record's org: an office holder working
 * in one tenant may decide another tenant's claim, booking or meeting, and a
 * platform super_admin has no active org at all.
 *
 * These are source-level contracts, not render tests: the action layer is a set
 * of `'use server'` modules, and the failure mode (a missing or wrong `orgId:`)
 * is visible in the call itself.
 */

const actionDir = fileURLToPath(new URL('../../src/server/actions/', import.meta.url))

const repoFile = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')

const actionFile = (name: string) => repoFile(`src/server/actions/${name}`)

/** Comments may name CQST (they explain a tenant fallback); only code matters. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function actionFiles(): string[] {
  const files: string[] = []
  for (const entry of readdirSync(actionDir)) {
    const full = `${actionDir}/${entry}`
    if (statSync(full).isFile() && entry.endsWith('.ts')) files.push(entry)
  }
  return files.sort()
}

interface CallBlock {
  file: string
  /** 1-based line of the call, for the failure message. */
  line: number
  callee: 'sendPortalEmail' | 'queueAndSendEmail'
  source: string
}

/**
 * Every workflow-mail call and its whole object literal. A call opens at its
 * own indentation and closes on the line that is that indentation plus `})`,
 * which is how every call in this layer is written.
 */
function mailCalls(file: string): CallBlock[] {
  const lines = stripComments(actionFile(file)).split(/\r?\n/)
  const calls: CallBlock[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index]?.match(
      /^(\s*)(?:await )?(sendPortalEmail|queueAndSendEmail)\(\{\s*$/,
    )
    if (!match) continue

    const indent = match[1] ?? ''
    const callee = match[2] as CallBlock['callee']
    const body: string[] = []
    for (let cursor = index; cursor < lines.length; cursor += 1) {
      body.push(lines[cursor] ?? '')
      if (cursor > index && (lines[cursor] ?? '').startsWith(`${indent}})`)) break
    }

    calls.push({
      file,
      line: index + 1,
      callee,
      source: body.join('\n'),
    })
  }

  return calls
}

const allCalls = actionFiles().flatMap((file) => mailCalls(file))

describe('every workflow email carries the record org', () => {
  it('finds the whole action-layer mail inventory', () => {
    // A floor, not an exact count: the assertion below is what matters, but a
    // parser regression that silently finds nothing would otherwise pass.
    expect(allCalls.length).toBeGreaterThanOrEqual(40)
    const files = new Set(allCalls.map((call) => call.file))
    for (const domain of [
      'leave.ts',
      'claims.ts',
      'bookings.ts',
      'meetings.ts',
      'minutes.ts',
      'onboarding.ts',
      'progress.ts',
      'office-requests.ts',
      'tickets.ts',
      'events.ts',
      'announcements.ts',
      'compute.ts',
      'resources.ts',
      'tasks.ts',
    ]) {
      expect(files, `${domain} must send workflow mail`).toContain(domain)
    }
  })

  it('passes orgId on every sendPortalEmail / queueAndSendEmail call', () => {
    const missing = allCalls
      .filter((call) => !/\borgId:/.test(call.source))
      .map((call) => `${call.file}:${call.line}`)

    expect(missing).toEqual([])
  })

  it('builds no CQST-tagged subject or body in any mail call', () => {
    const offenders = allCalls
      .filter((call) => /CQST/.test(call.source))
      .map((call) => `${call.file}:${call.line}`)

    expect(offenders).toEqual([])
  })

  it('does not brand a record from the caller’s active org', () => {
    // The anti-pattern the sweep existed to remove: `orgCode`/`orgName` from
    // the session on a call about a record.
    for (const file of actionFiles()) {
      const source = stripComments(actionFile(file))
      expect(source, file).not.toMatch(/orgCode:\s*session\./)
      expect(source, file).not.toMatch(/orgName:\s*session\./)
    }
  })

  it('keeps one shared resolver rather than per-file copies', () => {
    const helper = stripComments(actionFile('email-org.ts'))
    expect(helper).toContain('export async function actionEmailOrg')
    expect(helper).toContain('export function actionSubjectTag')
    expect(helper).toContain('resolveEmailOrg({ orgId })')
    // Never mix a record id with the caller's code: the resolver prefers code.
    expect(helper).toContain('const org = orgId')
    expect(helper).not.toContain("'CQST'")

    for (const file of actionFiles()) {
      if (file === 'email-org.ts') continue
      const source = stripComments(actionFile(file))
      if (!/sendPortalEmail|queueAndSendEmail/.test(source)) continue
      // Either the shared resolver, or the account/record resolver the auth
      // layer already used before the sweep.
      expect(source, file).toMatch(/from '\.\/email-org'|resolveEmailOrg\(/)
    }
  })
})

describe('the record org is resolved from the row, one pin per domain', () => {
  const recorded: ReadonlyArray<
    readonly [domain: string, file: string, pattern: RegExp, why: string]
  > = [
    [
      'leave',
      'leave.ts',
      /actionEmailOrg\(\{\s*orgId:\s*request\.org_id/,
      'a decision is about leave_requests.org_id, not the decider’s org',
    ],
    [
      'claims',
      'claims.ts',
      /actionEmailOrg\(\{\s*orgId:\s*claim\.org_id/,
      'a claim decision follows claims.org_id',
    ],
    [
      'bookings',
      'bookings.ts',
      /actionEmailOrg\(\{\s*orgId:\s*booking\.org_id/,
      'a booking decision follows hall_bookings.org_id',
    ],
    [
      'meetings',
      'meetings.ts',
      /actionEmailOrg\(\{\s*orgId:\s*meeting\.org_id/,
      'a meeting change follows meetings.org_id',
    ],
    [
      'onboarding',
      'onboarding.ts',
      /orgId: applicant\.orgId/,
      'public application mail follows onboarding_applications.org_id',
    ],
    [
      'progress',
      'progress.ts',
      /actionEmailOrg\(\{\s*orgId:\s*scholar\.org_id/,
      'committee mail follows the scholar profile’s org_id',
    ],
    [
      'office requests',
      'office-requests.ts',
      /actionEmailOrg\(\{\s*orgId:\s*session\.orgId/,
      'the ledger is gated to the active org, so that org is the record org',
    ],
  ]

  for (const [domain, file, pattern, why] of recorded) {
    it(`${domain}: ${why}`, () => {
      expect(stripComments(actionFile(file))).toMatch(pattern)
    })
  }

  it('office requests resolve the org only after the active-org gate', () => {
    const source = stripComments(actionFile('office-requests.ts'))
    // The gate is what makes `session.orgId` the record's org: no action can
    // reach a send unless the active org is the request's own tenant.
    expect(source).toContain('async function requireCqstMember')
    expect(source).toContain("active.code.trim().toUpperCase() !== 'CQST'")
    const gate = source.indexOf('async function requireCqstMember')
    const resolution = source.indexOf('actionEmailOrg({ orgId: session.orgId')
    expect(resolution).toBeGreaterThan(gate)
    // Four actions gate themselves; the decider requires the same member gate.
    expect([...source.matchAll(/requireCqstMember\(\)/g)].length).toBeGreaterThanOrEqual(
      4,
    )
    expect(source).toContain('const gate = await requireDecider()')
  })

  it('tickets follow the ticket row’s org, not the actor’s', () => {
    const source = stripComments(actionFile('tickets.ts'))
    expect(source).toContain('async function ticketOrgId')
    expect(source).toMatch(/ticketOrgId\(supabase, ticket\.id\)/)
  })

  it('events and announcements follow their own row', () => {
    expect(stripComments(actionFile('events.ts'))).toMatch(/orgId: event\.orgId/)
    expect(stripComments(actionFile('announcements.ts'))).toMatch(
      /orgId: announcement\.orgId/,
    )
  })

  it('tasks read workspace_tasks.org_id rather than the actor’s org', () => {
    const source = stripComments(actionFile('tasks.ts'))
    expect(source).toContain("from('workspace_tasks')")
    expect(source).toContain('orgRows?.[0]?.org_id ?? session.orgId')
  })
})

describe('direct provider sends in the action layer are branded too', () => {
  it('account recovery and onboarding mail resolve the account/application org', () => {
    const accounts = stripComments(actionFile('accounts.ts'))
    expect(accounts).toContain('resolveEmailOrg({ orgId: profile.org_id })')
    expect(accounts).toMatch(/subject:\s*isWelcome[\s\S]{0,120}portalLabel/)

    const onboardingAdmin = stripComments(actionFile('onboarding-admin.ts'))
    expect(onboardingAdmin).toContain('actionEmailOrg({ orgId: args.orgId })')
    expect(onboardingAdmin).toMatch(
      /subject:\s*`\$\{actionSubjectTag\(mail\.org, ref\)\}/,
    )
    // The three mail builders take the application org from the caller.
    expect(onboardingAdmin).toMatch(/orgId: row\.org_id/)
    expect(onboardingAdmin).toMatch(/orgId: row\.org_id \?\? orgId/)
  })

  it('no provider.send block in the action layer hard-codes CQST copy', () => {
    for (const file of actionFiles()) {
      const source = stripComments(actionFile(file))
      if (!source.includes('getEmailProvider().send(')) continue
      const lines = source.split('\n')
      for (let index = 0; index < lines.length; index += 1) {
        if (!(lines[index] ?? '').includes('getEmailProvider().send(')) continue
        const block = lines.slice(index, index + 30).join('\n')
        expect(block, `${file}:${index + 1}`).not.toMatch(/CQST/)
      }
    }
  })
})

describe('source-wide: no action builds a bracketed CQST subject tag', () => {
  it('never writes [CQST…] in code', () => {
    const offenders = actionFiles()
      .filter((file) => /\[\s*CQST[\s/]/.test(stripComments(actionFile(file))))
      .map((file) => file)
    expect(offenders).toEqual([])
  })

  it('keeps the DB-minted reference fallbacks (they are not copy)', () => {
    // A ref minted by the database is `CQST/APP/2026/0001`; the literal only
    // appears as a fallback value and never as a subject/body tag.
    expect(stripComments(actionFile('onboarding.ts'))).toContain("row.ref ?? 'CQST/APP'")
    expect(stripComments(actionFile('bug-reports.ts'))).toContain(
      "created.ref ?? 'CQST/BUG'",
    )
  })
})
