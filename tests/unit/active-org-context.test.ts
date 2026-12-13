import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ORG_CODE_PATTERN,
  ORG_COOKIE,
  ORG_HEADER,
  orgIdFromCookieString,
  parseOrgId,
  pickActiveOrg,
  type ActiveOrgChoice,
} from '@/lib/org-context'

/**
 * Active-org context (0061).
 *
 * Audit 01 H4 and audit 07 M2: the switcher wrote a cookie Postgres could not
 * see, so a member of two orgs read and wrote the primary org while the chrome
 * showed the other one. 0061 makes the choice a request fact — the proxy stamps
 * `x-org-id` after re-validating membership, the clients forward it, and
 * `app.active_org_id()` accepts it only inside a live active membership.
 *
 * The live RLS suite is the real proof that Postgres agrees; these pin the
 * resolver, the cookie format and the source shape the layer must keep.
 */

const CQST = '11111111-1111-4111-8111-111111111111'
const SPACE = '22222222-2222-4222-8222-222222222222'
const UNKNOWN = '33333333-3333-4333-8333-333333333333'

const dualMember: ActiveOrgChoice[] = [
  { id: CQST, code: 'CQST', isPrimary: true },
  { id: SPACE, code: 'SPACE', isPrimary: false },
]

describe('pickActiveOrg — a dual-org member can act in either org', () => {
  it('honours a requested org that is one of their memberships', () => {
    expect(pickActiveOrg(dualMember, SPACE)?.code).toBe('SPACE')
    expect(pickActiveOrg(dualMember, CQST)?.code).toBe('CQST')
  })

  it('is case-insensitive on the id and never returns an org they lack', () => {
    expect(pickActiveOrg(dualMember, SPACE.toUpperCase())?.id).toBe(SPACE)
    expect(pickActiveOrg(dualMember, UNKNOWN)?.id).toBe(CQST)
  })

  it('falls back to the primary membership for no cookie and for an unknown id', () => {
    expect(pickActiveOrg(dualMember, null)?.code).toBe('CQST')
    expect(pickActiveOrg(dualMember, undefined)?.code).toBe('CQST')
    expect(pickActiveOrg(dualMember, '')?.code).toBe('CQST')
    expect(pickActiveOrg(dualMember, UNKNOWN)?.code).toBe('CQST')
  })

  it('ignores the pre-0061 code-valued cookie instead of guessing a tenant', () => {
    // A stale `co_org=SPACE` from the old format must not be read as a code.
    // Postgres gets no header either, so both fall back to the primary org.
    expect(pickActiveOrg(dualMember, 'SPACE')?.code).toBe('CQST')
    expect(pickActiveOrg(dualMember, 'space')?.code).toBe('CQST')
  })

  it('keeps a single-org member exactly where they were', () => {
    const single = [{ id: CQST, code: 'CQST', isPrimary: true }]
    expect(pickActiveOrg(single, null)?.code).toBe('CQST')
    expect(pickActiveOrg(single, SPACE)?.code).toBe('CQST')
  })

  it('returns null for no memberships (a platform super_admin)', () => {
    expect(pickActiveOrg([], SPACE)).toBeNull()
    expect(pickActiveOrg([], null)).toBeNull()
  })
})

describe('parseOrgId — only a canonical uuid is a tenant', () => {
  it('accepts a canonical uuid in either case and trims', () => {
    expect(parseOrgId(` ${SPACE} `)).toBe(SPACE)
    expect(parseOrgId(SPACE.toUpperCase())).toBe(SPACE)
  })

  it('rejects codes, partial ids and junk', () => {
    for (const value of ['', '   ', 'CQST', 'space-2', 'not-a-uuid', `${SPACE}x`, null, undefined]) {
      expect(parseOrgId(value), String(value)).toBeNull()
    }
  })
})

describe('orgIdFromCookieString — the browser reads only the org cookie', () => {
  it('reads co_org from a real cookie string', () => {
    expect(orgIdFromCookieString(`theme=dark; ${ORG_COOKIE}=${SPACE}; sb=abc`)).toBe(SPACE)
  })

  it('returns null for a legacy code, a missing cookie or a malformed value', () => {
    expect(orgIdFromCookieString(`${ORG_COOKIE}=SPACE`)).toBeNull()
    expect(orgIdFromCookieString('sb=abc')).toBeNull()
    expect(orgIdFromCookieString('')).toBeNull()
    expect(orgIdFromCookieString(null)).toBeNull()
  })
})

describe('org codes — the switcher still speaks codes', () => {
  it('names the header Postgres reads (0061)', () => {
    expect(ORG_HEADER).toBe('x-org-id')
  })

  it('keeps the database code shape', () => {
    expect(ORG_CODE_PATTERN.test('CQST')).toBe(true)
    expect(ORG_CODE_PATTERN.test('space-2')).toBe(true)
    expect(ORG_CODE_PATTERN.test(' space')).toBe(false)
    expect(ORG_CODE_PATTERN.test('x')).toBe(false)
  })
})

// ── Source contracts ────────────────────────────────────────────────────────

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const migration = read('../../supabase/migrations/0061_active_org_context.sql')
const middleware = read('../../src/lib/supabase/middleware.ts')
const serverClient = read('../../src/lib/supabase/server.ts')
const browserClient = read('../../src/lib/supabase/client.ts')
const org = read('../../src/lib/org.ts')
const orgAction = read('../../src/server/actions/org.ts')
const layout = read('../../src/app/(app)/layout.tsx')
const session = read('../../src/server/auth/session.ts')

function stripLineComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      const index = line.indexOf('--')
      return index === -1 ? line : line.slice(0, index)
    })
    .join('\n')
}

describe('0061 — active org as a validated request fact', () => {
  it('reads the header from the PostgREST request context', () => {
    expect(migration).toContain("current_setting('request.headers', true)")
    expect(migration).toContain("v_headers::jsonb ->> 'x-org-id'")
    expect(migration).toContain('create or replace function app.request_org_id()')
  })

  it('accepts the header only inside a live active membership', () => {
    expect(migration).toContain('v_requested := app.request_org_id();')
    expect(migration).toContain('from public.org_memberships m')
    expect(migration).toContain("m.status = 'active'")
    expect(migration).toContain('m.effective_from <= current_date')
    expect(migration).toContain('m.effective_to >= current_date')
    // The membership predicate must gate the return, not follow it.
    const requestAt = migration.indexOf('v_requested := app.request_org_id();')
    const returnAt = migration.indexOf('return v_requested;')
    const memberAt = migration.indexOf('from public.org_memberships m', requestAt)
    expect(requestAt).toBeGreaterThan(-1)
    expect(memberAt).toBeGreaterThan(requestAt)
    expect(returnAt).toBeGreaterThan(memberAt)
  })

  it('keeps the pre-0061 fallback order when no header validates', () => {
    expect(migration).toContain('order by m.is_primary desc, m.effective_from desc, m.created_at asc')
    expect(migration).toContain("ur.role_key = 'super_admin'")
    expect(migration).toContain('app.default_org_id()')
  })

  it('pins the legacy global-role bridge to the primary membership', () => {
    expect(migration).toContain('create or replace function app.is_org_office(p_org uuid)')
    expect(migration).toContain('create or replace function app.is_org_chair(p_org uuid)')
    expect(migration).toContain('and m.is_primary')
    expect(migration).toContain('not exists (')
    // The header must not be able to widen the legacy marker.
    expect(migration).not.toContain("and p_org = app.active_org_id()\n        and app.has_role")
  })

  it('creates no org, account, password or mailbox and re-grants the helpers', () => {
    expect(migration).not.toContain('insert into public.org_units')
    expect(migration).not.toContain('insert into public.roles')
    expect(migration).not.toContain('auth.users')
    expect(migration).not.toContain('auth.admin')
    expect(migration).toContain('grant execute on function app.request_org_id()')
    expect(migration).toContain('grant execute on function app.active_org_id()')
  })

  it('balances dollar quotes and parentheses', () => {
    const sql = stripLineComments(migration)
    expect((sql.match(/\$\$/g) ?? []).length % 2).toBe(0)
    expect((sql.match(/\(/g) ?? []).length).toBe((sql.match(/\)/g) ?? []).length)
    expect((sql.match(/as \$\$[\s\S]*?\$\$;/g) ?? []).length).toBe(
      (sql.match(/create or replace function /g) ?? []).length,
    )
  })
})

describe('proxy and clients — the header is stamped, forwarded and never trusted raw', () => {
  it('the proxy validates membership and strips any inbound x-org-id', () => {
    expect(middleware).toContain('parseOrgId(requested)')
    expect(middleware).toContain(".from('org_memberships')")
    expect(middleware).toContain(".eq('status', 'active')")
    expect(middleware).toContain(".eq('active', true)")
    expect(middleware).toContain('forwarded.delete(ORG_HEADER)')
    expect(middleware).toContain('forwarded.set(ORG_HEADER, activeOrgId)')
  })

  it('the server client forwards the proxy header and nothing else', () => {
    expect(serverClient).toContain('headers()')
    expect(serverClient).toContain('parseOrgId(requestHeaders.get(ORG_HEADER))')
    expect(serverClient).toContain('global: { headers: { [ORG_HEADER]: activeOrgId } }')
  })

  it('the browser client echoes the cookie on every PostgREST call', () => {
    expect(browserClient).toContain('orgIdFromCookieString')
    expect(browserClient).toContain('headers.set(ORG_HEADER, orgId)')
    expect(browserClient).toContain('global: { fetch: withActiveOrgHeader }')
  })
})

describe('switch and shell — the UI follows the server', () => {
  it('stores an org id, never a code, and only for a live membership', () => {
    expect(org).toContain('pickActiveOrg(orgs, requested)')
    expect(org).toContain('cookieStore.set(ORG_COOKIE, match.id')
    expect(org).not.toContain('cookieStore.set(ORG_COOKIE, match.code')
    expect(org).toContain('const orgs = await listMyOrgs()')
  })

  it('requires a session and revalidates the shell after a switch', () => {
    expect(orgAction).toContain('await getSession()')
    expect(orgAction).toContain("revalidatePath('/', 'layout')")
  })

  it('remounts the shell when the active org changes', () => {
    expect(layout).toContain("key={session.orgId ?? 'platform'}")
  })

  it('keeps the TypeScript legacy bridge equal to the 0061 SQL predicate', () => {
    expect(session).toContain('const legacyApplies = org.isPrimary')
    expect(migration).toContain('and m.is_primary')
  })
})
