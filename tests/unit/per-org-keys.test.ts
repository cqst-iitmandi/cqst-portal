import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Per-org natural keys (0069).
 *
 * `docs/MULTI_ORG_SCHEMA.md` §8 lists `events.slug`, `announcements.slug` and
 * `projects.code` as deliberately global, which stops a second org from reusing
 * a key the first org already uses. 0069 rebuilds those keys as
 * `unique (org_id, key)` (plus `resources.code`, which has the same shape) and
 * every slug/code lookup now resolves inside an org.
 *
 * Two layers are asserted:
 *  1. the migration contract, read from the SQL file, because the unit suite has
 *     no database; and
 *  2. the call sites, read from the source, because those are server actions and
 *     pages that cannot be imported into vitest.
 *
 * The SQL itself is exercised against a live Postgres when
 * `PER_ORG_KEYS_DATABASE_URL` is set (a scratch or local database). The check
 * applies the migration and the inserts inside one transaction and rolls back,
 * so it creates no org, no event and no project. Without the variable the suite
 * skips that part and `npm test` stays database-free.
 */

const MIGRATION = 'supabase/migrations/0069_per_org_natural_keys.sql'

function repoFile(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../${relative}`, import.meta.url)),
    'utf8',
  )
}

const migration = repoFile(MIGRATION)

/** One tenant key per table: the old global constraint and its new indexes. */
const KEYS = [
  {
    table: 'events',
    column: 'slug',
    globalConstraint: 'events_slug_key',
    orgIndex: 'events_org_slug_idx',
    platformIndex: 'events_platform_slug_idx',
  },
  {
    table: 'announcements',
    column: 'slug',
    globalConstraint: 'announcements_slug_key',
    orgIndex: 'announcements_org_slug_idx',
    platformIndex: 'announcements_platform_slug_idx',
  },
  {
    table: 'projects',
    column: 'code',
    globalConstraint: 'projects_code_key',
    orgIndex: 'projects_org_code_idx',
    platformIndex: 'projects_platform_code_idx',
  },
  {
    table: 'resources',
    column: 'code',
    globalConstraint: 'resources_code_key',
    orgIndex: 'resources_org_code_idx',
    platformIndex: 'resources_platform_code_idx',
  },
] as const

describe('0069 migration contract — a natural key is unique per org', () => {
  for (const key of KEYS) {
    it(`drops ${key.globalConstraint} and scopes ${key.table}.${key.column} to org_id`, () => {
      expect(migration).toContain(
        `alter table public.${key.table} drop constraint if exists ${key.globalConstraint};`,
      )

      const orgIndex = new RegExp(
        `create unique index if not exists ${key.orgIndex}\\s+on public\\.${key.table} \\(org_id, ${key.column}\\)\\s+where org_id is not null;`,
      )
      expect(migration).toMatch(orgIndex)
    })

    it(`keeps a NULL org_id row globally unique for ${key.table}.${key.column}`, () => {
      // NULLs are distinct in a btree unique index, so `unique (org_id, key)`
      // alone would let two platform rows share a key. The NULL-org partial
      // index is the safety net (a 0053 changelog is an org-less announcement).
      const platformIndex = new RegExp(
        `create unique index if not exists ${key.platformIndex}\\s+on public\\.${key.table} \\(${key.column}\\)\\s+where org_id is null;`,
      )
      expect(migration).toMatch(platformIndex)
    })
  }

  it('leaves org_units.code global — it names the org itself', () => {
    expect(migration).not.toContain('org_units_code_key')
    expect(migration).not.toContain('on public.org_units')
  })

  it('leaves delivery identity and ON CONFLICT keys alone', () => {
    for (const untouched of [
      'email_messages',
      'email_outbox',
      'email_suppressions',
      'server_provisioning',
      'leave_balances',
      'notifications',
    ]) {
      expect(migration).not.toMatch(
        new RegExp(`alter table public\\.${untouched} drop constraint`),
      )
    }
  })

  it('rewrites no data and seeds no org', () => {
    expect(migration).not.toMatch(/^\s*update\s+public\./im)
    expect(migration).not.toMatch(/^\s*(insert|delete)\s/im)
    expect(migration).not.toMatch(/insert into public\.org_units/i)
  })
})

describe('slug/code lookups resolve inside the org', () => {
  const calendarDetail = repoFile('src/app/(app)/calendar/[slug]/page.tsx')
  const calendarEdit = repoFile('src/app/(app)/calendar/[slug]/edit/page.tsx')
  const projectDetail = repoFile('src/app/(app)/projects/[code]/page.tsx')
  const publicEvent = repoFile('src/app/events/[slug]/page.tsx')
  const projectActions = repoFile('src/server/actions/projects.ts')
  const eventActions = repoFile('src/server/actions/events.ts')
  const announcementActions = repoFile('src/server/actions/announcements.ts')

  it('calendar detail scopes the slug to the active org', () => {
    expect(calendarDetail).toContain(".eq('slug', slug)")
    expect(calendarDetail).toContain("baseQuery.eq('org_id', session.orgId)")
  })

  it('calendar edit scopes the slug to the active org', () => {
    expect(calendarEdit).toContain(".eq('slug', slug)")
    expect(calendarEdit).toContain("baseQuery.eq('org_id', session.orgId)")
  })

  it('project detail scopes the code to the active org', () => {
    expect(projectDetail).toContain(".eq('code', code.toUpperCase())")
    expect(projectDetail).toContain("baseQuery.eq('org_id', session.orgId)")
  })

  it('the public event page never resolves a slug that two orgs share', () => {
    // No session and no org cookie on the public route, so the only safe rule
    // is "exactly one published public event with this slug".
    expect(publicEvent).toContain(".eq('slug', slug)")
    expect(publicEvent).toContain('.limit(2)')
    expect(publicEvent).toContain('matches.length !== 1')
    expect(publicEvent).not.toContain('.maybeSingle()')
  })

  it('the project duplicate pre-check is scoped to the active org', () => {
    expect(projectActions).toMatch(
      /\.eq\('code', code\)\s*\.eq\('org_id', session\.orgId\)/,
    )
  })

  it('the event and announcement actions do not resolve by slug', () => {
    // They insert, publish and cancel by id; the slug is only generated and
    // returned. Pinned so a future lookup cannot reintroduce a global one.
    expect(eventActions).not.toContain(".eq('slug'")
    expect(announcementActions).not.toContain(".eq('slug'")
  })
})

/* ------------------------------------------------------------------------- */
/* Live SQL: one transaction, rolled back                                     */
/* ------------------------------------------------------------------------- */

const DATABASE_URL = process.env.PER_ORG_KEYS_DATABASE_URL ?? null
const describeDb = DATABASE_URL ? describe : describe.skip

describeDb('0069 SQL on a live database (rolled back)', () => {
  const client = new Client({
    connectionString: DATABASE_URL ?? undefined,
    ssl:
      DATABASE_URL && !/127\.0\.0\.1|localhost/.test(DATABASE_URL)
        ? { rejectUnauthorized: true }
        : undefined,
  })

  beforeAll(async () => {
    await client.connect()
  })

  afterAll(async () => {
    await client.end().catch(() => {})
  })

  it('admits the same key in two orgs and still refuses a duplicate in one', async () => {
    await client.query('begin')
    try {
      // Apply the migration inside the transaction. It is idempotent, so this
      // is also safe against a database where 0069 already ran.
      await client.query(migration)

      const cqst = await client.query<{ id: string }>(
        `select id from public.org_units where code = 'CQST'`,
      )
      const cqstOrg = cqst.rows[0]?.id
      if (!cqstOrg) throw new Error('the local database needs the seeded CQST org')

      const author = await client.query<{ id: string }>(
        `select id from public.profiles order by created_at limit 1`,
      )
      const authorId = author.rows[0]?.id
      if (!authorId) throw new Error('the local database needs one profile to own the rows')

      const suffix = randomUUID().slice(0, 8)
      const second = await client.query<{ id: string }>(
        `insert into public.org_units (code, name, kind)
         values ($1, $2, 'school')
         returning id`,
        [`POK${suffix.toUpperCase()}`, `Per-org key test ${suffix}`],
      )
      const secondOrg = second.rows[0]?.id
      if (!secondOrg) throw new Error('could not create the scratch org')

      const duplicate = async (sql: string, params: unknown[]) => {
        await client.query('savepoint duplicate')
        try {
          await client.query(sql, params)
          await client.query('release savepoint duplicate')
          return false
        } catch (error) {
          await client.query('rollback to savepoint duplicate')
          expect((error as { code?: string }).code).toBe('23505')
          return true
        }
      }

      // ── events.slug ────────────────────────────────────────────────────
      const event = (org: string | null, slug: string) =>
        client.query(
          `insert into public.events (org_id, slug, title, starts_at, created_by)
           values ($1, $2, 'Per-org key', now(), $3)`,
          [org, slug, authorId],
        )

      await event(cqstOrg, `pok-event-${suffix}`)
      await event(secondOrg, `pok-event-${suffix}`) // second org may reuse it
      expect(
        await duplicate(
          `insert into public.events (org_id, slug, title, starts_at, created_by)
           values ($1, $2, 'Per-org key', now(), $3)`,
          [cqstOrg, `pok-event-${suffix}`, authorId],
        ),
      ).toBe(true)

      // ── announcements.slug ─────────────────────────────────────────────
      await client.query(
        `insert into public.announcements (org_id, slug, title, body_md, created_by)
         values ($1, $2, 'Per-org key', 'body', $3)`,
        [cqstOrg, `pok-notice-${suffix}`, authorId],
      )
      await client.query(
        `insert into public.announcements (org_id, slug, title, body_md, created_by)
         values ($1, $2, 'Per-org key', 'body', $3)`,
        [secondOrg, `pok-notice-${suffix}`, authorId],
      )
      expect(
        await duplicate(
          `insert into public.announcements (org_id, slug, title, body_md, created_by)
           values ($1, $2, 'Per-org key', 'body', $3)`,
          [cqstOrg, `pok-notice-${suffix}`, authorId],
        ),
      ).toBe(true)

      // A platform changelog is org-less: it keeps one global slug namespace.
      await client.query(
        `insert into public.announcements (org_id, slug, title, body_md, kind, created_by)
         values (null, $1, 'Changelog', 'body', 'changelog', $2)`,
        [`pok-changelog-${suffix}`, authorId],
      )
      expect(
        await duplicate(
          `insert into public.announcements (org_id, slug, title, body_md, kind, created_by)
           values (null, $1, 'Changelog', 'body', 'changelog', $2)`,
          [`pok-changelog-${suffix}`, authorId],
        ),
      ).toBe(true)

      // ── projects.code ──────────────────────────────────────────────────
      const project = (org: string, code: string) =>
        client.query(
          `insert into public.projects (org_id, code, title, status)
           values ($1, $2, 'Per-org key', 'active')`,
          [org, code],
        )

      await project(cqstOrg, `POK-${suffix}`)
      await project(secondOrg, `POK-${suffix}`) // second org may reuse it
      await client.query('savepoint project_dup')
      await expect(project(cqstOrg, `POK-${suffix}`)).rejects.toMatchObject({
        code: '23505',
      })
      await client.query('rollback to savepoint project_dup')

      // ── resources.code ─────────────────────────────────────────────────
      const resource = (org: string, code: string) =>
        client.query(
          `insert into public.resources (org_id, code, name, category, created_by)
           values ($1, $2, $3, 'server', $4)`,
          [org, code, `Per-org resource ${code}`, authorId],
        )

      await resource(cqstOrg, `POK-R-${suffix}`)
      await resource(secondOrg, `POK-R-${suffix}`)
      await client.query('savepoint resource_dup')
      await expect(resource(cqstOrg, `POK-R-${suffix}`)).rejects.toMatchObject({
        code: '23505',
      })
      await client.query('rollback to savepoint resource_dup')
    } finally {
      // Nothing above survives: the org, rows and rebuilt indexes all go.
      await client.query('rollback')
    }
  })
})
