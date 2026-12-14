#!/usr/bin/env node
/**
 * Tenant-isolation proof (0081).
 *
 * Standalone: its own connection, one transaction, `BEGIN ... ROLLBACK`, so the
 * shared database (and any committed E2E fixture on it) is never mutated.
 *
 * What it proves
 *   1. Two organisations exist - CQST (seeded) and a second org created by
 *      `public.setup_org()` - and a member of one sees **zero** rows of the
 *      other in both directions for every tenant table the audit named:
 *      prof_groups, projects, announcements, rooms, directory, chat teams and
 *      channels, tasks, academic-calendar items, tickets, claims, leave and
 *      onboarding applications.
 *   2. A research group is readable and writable only inside its org: the
 *      `using (true)` leak is gone, an advisor/office/chair may still manage
 *      their own group, and a foreign group cannot be read, updated or targeted.
 *   3. `org_units` is restricted to the caller's memberships; the new narrow
 *      `org_units_public` view still resolves a display name but has no mailbox
 *      columns.
 *   4. `setup_org()` seeds no tenant data: the new org starts with two seats and
 *      two memberships, and the global `roles` / `leave_types` / `app_settings`
 *      catalogue is unchanged.
 *
 * Run: node tests/rls/tenant-isolation.mjs
 *      DATABASE_URL=postgresql://... node tests/rls/tenant-isolation.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const { Client } = pg

const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: true },
})

let passed = 0
let failed = 0
let savepointSeq = 0
let lastStatement = ''

const rawQuery = client.query.bind(client)
client.query = (...args) => {
  const first = args[0]
  const text =
    typeof first === 'string'
      ? first
      : (first && typeof first === 'object' && first.text) || ''
  if (
    text &&
    !/^\s*(savepoint|release savepoint|rollback to savepoint|reset role|select set_config\('request\.jwt\.claims')/i.test(
      text,
    )
  ) {
    lastStatement = text
  }
  return rawQuery(...args)
}

function nextSp() {
  savepointSeq += 1
  return `tiso_sp_${savepointSeq}`
}

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  PASS  ${name}\n`)
  } catch (err) {
    failed += 1
    console.error(`  FAIL  ${name}`)
    console.error('       ', err instanceof Error ? err.message : err)
    if (lastStatement) {
      console.error(
        '        statement:',
        lastStatement.replace(/\s+/g, ' ').slice(0, 220),
      )
    }
  }
}

async function withSavepoint(fn) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    const result = await fn()
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    throw err
  }
}

async function asUser(userId, fn) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ])
    await client.query('set local role authenticated')
    const result = await fn()
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    throw err
  }
}

async function expectDeny(fn, expectedCodes = ['42501']) {
  let threw = false
  try {
    await withSavepoint(fn)
  } catch (err) {
    threw = true
    const code = err && typeof err === 'object' ? err.code : undefined
    assert.ok(
      expectedCodes.includes(code),
      `Expected a denial in [${expectedCodes.join(', ')}], got ${code}: ${err.message}`,
    )
  }
  assert.ok(
    threw,
    `Expected a denial but the statement succeeded: ${lastStatement.replace(/\s+/g, ' ').slice(0, 200)}`,
  )
}

async function seedUser(email, fullName, status, roles) {
  const id = randomUUID()
  await client.query(
    `insert into auth.users
       (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
     values ($1, $2, 'test-hash', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated')`,
    [id, email],
  )
  await client.query(
    `insert into public.profiles (id, email, full_name, status)
     values ($1, $2, $3, $4)`,
    [id, email, fullName, status],
  )
  for (const roleKey of roles) {
    await client.query(
      `insert into public.user_roles (user_id, role_key) values ($1, $2)`,
      [id, roleKey],
    )
  }
  return id
}

async function addMembership(orgId, userId, memberType, isPrimary = true) {
  await client.query(
    `insert into public.org_memberships
       (org_id, user_id, member_type, is_primary, status, effective_from)
     values ($1, $2, $3, $4, 'active', current_date)`,
    [orgId, userId, memberType, isPrimary],
  )
}

async function ownerCount(sql, params = []) {
  const { rows } = await client.query(sql, params)
  return Number(rows[0].count)
}

/** RLS-filtered count, executed as the given person. */
async function countAs(userId, table, where = '', params = []) {
  return asUser(userId, async () => {
    const { rows } = await client.query(
      `select count(*)::int as count from public.${table} ${where}`,
      params,
    )
    return Number(rows[0].count)
  })
}

const TABLES = [
  'prof_groups',
  'projects',
  'announcements',
  'rooms',
  'workspace_tasks',
  'academic_calendar_items',
  'tickets',
  'claims',
  'leave_requests',
  'onboarding_applications',
  'chat_teams',
  'chat_channels',
]

try {
  await client.connect()
  await client.query('begin')

  // ── Fixture: two orgs, one member each side ────────────────────────────────
  const { rows: cqstRows } = await client.query(
    `select id from public.org_units where code = 'CQST'`,
  )
  assert.equal(cqstRows.length, 1, 'the seed must contain exactly one CQST org')
  const cqstOrg = cqstRows[0].id

  const superAdmin = await seedUser(
    'tiso-super@local.test',
    'TISO Super Admin',
    'active',
    ['super_admin'],
  )
  const cqstProf = await seedUser(
    'tiso-cqst-prof@local.test',
    'TISO CQST Prof',
    'active',
    ['prof'],
  )
  const cqstProf2 = await seedUser(
    'tiso-cqst-prof2@local.test',
    'TISO CQST Prof Two',
    'active',
    ['prof'],
  )
  const cqstScholar = await seedUser(
    'tiso-cqst-scholar@local.test',
    'TISO CQST Scholar',
    'active',
    ['phd'],
  )
  const newOffice = await seedUser(
    'tiso-new-office@local.test',
    'TISO New Office',
    'active',
    ['office'],
  )
  const newChair = await seedUser(
    'tiso-new-chair@local.test',
    'TISO New Chair',
    'active',
    ['prof'],
  )

  await client.query(
    `update public.profiles set org_id = $2 where id = any($1::uuid[])`,
    [[cqstProf, cqstProf2, cqstScholar], cqstOrg],
  )
  await addMembership(cqstOrg, cqstProf, 'faculty')
  await addMembership(cqstOrg, cqstProf2, 'faculty')
  await addMembership(cqstOrg, cqstScholar, 'scholar')

  const rolesBefore = await ownerCount(`select count(*) from public.roles`)
  const leaveTypesBefore = await ownerCount(`select count(*) from public.leave_types`)
  const settingsBefore = await ownerCount(`select count(*) from public.app_settings`)

  // A real organisation setup, through the supported RPC.
  const { rows: setupRows } = await asUser(superAdmin, () =>
    client.query(
      `select public.setup_org(
         'TISO', 'Tenant Isolation Centre', 'centre', null, null, $1, $2
       ) as id`,
      [newOffice, newChair],
    ),
  )
  const newOrg = setupRows[0].id
  assert.ok(newOrg && newOrg !== cqstOrg, 'setup_org must return the new org id')

  // ── 1. New-org emptiness ──────────────────────────────────────────────────
  await test('setup_org seeds no tenant data: tenant tables are empty for the new org', async () => {
    for (const table of TABLES) {
      const count = await ownerCount(
        `select count(*) from public.${table} where org_id = $1`,
        [newOrg],
      )
      assert.equal(count, 0, `${table} was copied from CQST into the new org`)
    }
  })

  await test('setup_org creates only the two seats and the two holder memberships', async () => {
    const seats = await ownerCount(
      `select count(*) from public.org_role_seats where org_id = $1 and ends_on is null`,
      [newOrg],
    )
    assert.equal(seats, 2, 'one office and one chair seat')
    const members = await ownerCount(
      `select count(*) from public.org_memberships where org_id = $1`,
      [newOrg],
    )
    assert.equal(members, 2, 'one membership per holder, nothing else')
  })

  await test('the global reference catalogue is shared, never copied', async () => {
    assert.equal(await ownerCount(`select count(*) from public.roles`), rolesBefore)
    assert.equal(
      await ownerCount(`select count(*) from public.leave_types`),
      leaveTypesBefore,
    )
    assert.equal(
      await ownerCount(`select count(*) from public.app_settings`),
      settingsBefore,
    )
  })

  const newMember = await seedUser(
    'tiso-new-member@local.test',
    'TISO New Member',
    'active',
    ['phd'],
  )
  await client.query(
    `update public.profiles set org_id = $2 where id = any($1::uuid[])`,
    [[newOffice, newChair, newMember], newOrg],
  )
  await addMembership(newOrg, newMember, 'scholar')

  // ── Fixture: one row per tenant table on each side ────────────────────────
  const { rows: cqstGroupRows } = await client.query(
    `insert into public.prof_groups (org_id, name, advisor_id)
     values ($1, 'TISO CQST Group', $2) returning id`,
    [cqstOrg, cqstProf],
  )
  const cqstGroup = cqstGroupRows[0].id

  const { rows: newGroupRows } = await client.query(
    `insert into public.prof_groups (org_id, name, advisor_id)
     values ($1, 'TISO New Group', $2) returning id`,
    [newOrg, newChair],
  )
  const newGroup = newGroupRows[0].id

  await client.query(
    `insert into public.projects (org_id, code, title, status, pi_id)
     values ($1, 'TISO-CQST-01', 'TISO CQST Project', 'active', $2),
            ($3, 'TISO-NEW-01', 'TISO New Project', 'active', $4)`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )
  const { rows: cqstProjectRows } = await client.query(
    `select id from public.projects where code = 'TISO-NEW-01'`,
  )
  const newProject = cqstProjectRows[0].id

  await client.query(
    `insert into public.announcements (org_id, title, body_md, kind, status, audience, slug, created_by)
     values ($1, 'TISO CQST Notice', 'cqst body', 'news', 'published', 'all', 'tiso-cqst-notice', $2),
            ($3, 'TISO New Notice', 'new body', 'news', 'published', 'all', 'tiso-new-notice', $4)`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.rooms (org_id, name, capacity)
     values ($1, 'TISO CQST Room', 4), ($2, 'TISO New Room', 4)`,
    [cqstOrg, newOrg],
  )

  await client.query(
    `insert into public.workspace_tasks (org_id, title, created_by)
     values ($1, 'TISO CQST Task', $2), ($3, 'TISO New Task', $4)`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.academic_calendar_items
       (org_id, item_type, title, starts_on, ends_on, created_by)
     values ($1, 'holiday', 'TISO CQST Holiday', current_date, current_date, $2),
            ($3, 'holiday', 'TISO New Holiday', current_date, current_date, $4)`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.tickets (org_id, created_by, category, subject, description)
     values ($1, $2, 'other', 'TISO CQST Ticket', 'A CQST support request.'),
            ($3, $4, 'other', 'TISO New Ticket', 'A new-org support request.')`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.claims (org_id, claimant_id, raised_by, on_behalf_of, title, incurred_on)
     values ($1, $2, $2, $2, 'TISO CQST Claim', current_date),
            ($3, $4, $4, $4, 'TISO New Claim', current_date)`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.leave_requests
       (org_id, applicant_id, raised_by, on_behalf_of, leave_type, starts_on, ends_on, reason)
     values ($1, $2, $2, $2, 'medical', current_date + 400, current_date + 401, 'TISO CQST leave'),
            ($3, $4, $4, $4, 'medical', current_date + 410, current_date + 411, 'TISO New leave')`,
    [cqstOrg, cqstProf, newOrg, newChair],
  )

  await client.query(
    `insert into public.onboarding_applications
       (org_id, full_name, institute_email, personal_email, phone, role_key)
     values ($1, 'TISO CQST Applicant', 'tiso-cqst-applicant@local.test',
             'tiso-cqst-applicant@example.test', '9000000001', 'phd'),
            ($2, 'TISO New Applicant', 'tiso-new-applicant@local.test',
             'tiso-new-applicant@example.test', '9000000002', 'phd')`,
    [cqstOrg, newOrg],
  )

  const { rows: cqstTeamRows } = await client.query(
    `insert into public.chat_teams (org_id, name, visibility, created_by)
     values ($1, 'TISO CQST Team', 'public', $2) returning id`,
    [cqstOrg, cqstProf],
  )
  const { rows: newTeamRows } = await client.query(
    `insert into public.chat_teams (org_id, name, visibility, created_by)
     values ($1, 'TISO New Team', 'public', $2) returning id`,
    [newOrg, newChair],
  )
  await client.query(
    `insert into public.chat_channels (org_id, team_id, kind, name, created_by)
     values ($1, $2, 'standard', 'TISO CQST Channel', $3),
            ($4, $5, 'standard', 'TISO New Channel', $6)`,
    [cqstOrg, cqstTeamRows[0].id, cqstProf, newOrg, newTeamRows[0].id, newChair],
  )

  // ── 2. Cross-org probes: zero rows in both directions ─────────────────────
  await test('new-org member reads zero CQST rows in every tenant table', async () => {
    for (const table of TABLES) {
      const count = await countAs(newMember, table, `where org_id = $1`, [cqstOrg])
      assert.equal(count, 0, `${table}: a new-org member can read a CQST row`)
    }
  })

  await test('CQST member reads zero new-org rows in every tenant table', async () => {
    for (const table of TABLES) {
      const count = await countAs(cqstProf, table, `where org_id = $1`, [newOrg])
      assert.equal(count, 0, `${table}: a CQST member can read a new-org row`)
    }
  })

  await test('the foreign counts are real: the owner sees one row per table per org', async () => {
    for (const table of TABLES) {
      assert.equal(
        (await ownerCount(`select count(*) from public.${table} where org_id = $1`, [
          cqstOrg,
        ])) >= 1,
        true,
        `${table}: no CQST fixture row`,
      )
      assert.equal(
        await ownerCount(`select count(*) from public.${table} where org_id = $1`, [
          newOrg,
        ]),
        1,
        `${table}: expected exactly one new-org fixture row`,
      )
    }
  })

  await test('each org still sees its own row (the boundary allows the tenant)', async () => {
    assert.ok((await countAs(newMember, 'rooms')) >= 1)
    assert.ok((await countAs(newMember, 'academic_calendar_items')) >= 1)
    assert.ok((await countAs(cqstScholar, 'rooms')) >= 1)
    assert.ok((await countAs(cqstProf, 'workspace_tasks')) >= 1)
    assert.equal(
      await countAs(cqstProf, 'projects', `where id = $1`, [newProject]),
      0,
      'a foreign project is invisible even to a professor',
    )
  })

  // ── 3. Research groups ────────────────────────────────────────────────────
  await test('group leak closed: a foreign group is invisible in both directions', async () => {
    assert.equal(
      await countAs(newMember, 'prof_groups', `where id = $1`, [cqstGroup]),
      0,
      'new org read a CQST group',
    )
    assert.equal(
      await countAs(cqstScholar, 'prof_groups', `where id = $1`, [newGroup]),
      0,
      'CQST read a new-org group',
    )
    assert.equal(
      await countAs(cqstScholar, 'prof_groups', `where id = $1`, [cqstGroup]),
      1,
      'a CQST member must still read a CQST group',
    )
    assert.equal(
      await countAs(newMember, 'prof_groups', `where id = $1`, [newGroup]),
      1,
      'a new-org member must read their own group',
    )
  })

  await test('a group cannot be created into another org', async () => {
    await expectDeny(() =>
      asUser(newMember, () =>
        client.query(
          `insert into public.prof_groups (org_id, name, advisor_id)
           values ($1, 'TISO Foreign Write', $2)`,
          [cqstOrg, cqstProf],
        ),
      ),
    )

    // The office seat may create a group, but only inside its own org.
    await expectDeny(() =>
      asUser(newOffice, () =>
        client.query(
          `insert into public.prof_groups (name, advisor_id) values ('TISO Pulled Prof', $1)`,
          [cqstProf],
        ),
      ),
    )
  })

  await test('the advisor and office rules still allow a group in their own org', async () => {
    const { rows } = await asUser(cqstProf2, () =>
      client.query(
        `insert into public.prof_groups (name, advisor_id)
         values ('TISO Advisor Own Group', $1) returning org_id`,
        [cqstProf2],
      ),
    )
    assert.equal(rows[0].org_id, cqstOrg, 'the default org must be the advisor org')

    const updated = await asUser(newOffice, () =>
      client.query(
        `update public.prof_groups set description = 'office edit' where id = $1 returning id`,
        [newGroup],
      ),
    )
    assert.equal(updated.rowCount, 1, 'the office seat manages its own org group')
  })

  await test('a foreign group cannot be updated or deleted', async () => {
    const updated = await asUser(newOffice, () =>
      client.query(
        `update public.prof_groups set name = 'TISO Stolen' where id = $1 returning id`,
        [cqstGroup],
      ),
    )
    assert.equal(updated.rowCount, 0)

    const deleted = await asUser(cqstProf, () =>
      client.query(`delete from public.prof_groups where id = $1 returning id`, [
        newGroup,
      ]),
    )
    assert.equal(deleted.rowCount, 0)
  })

  await test('a platform super_admin still reads both orgs; nobody else does', async () => {
    assert.equal(
      await countAs(superAdmin, 'prof_groups', `where id = any($1::uuid[])`, [
        [cqstGroup, newGroup],
      ]),
      2,
    )
    assert.equal(await countAs(cqstProf, 'prof_groups', `where id = $1`, [newGroup]), 0)
    assert.equal(await countAs(newChair, 'prof_groups', `where id = $1`, [cqstGroup]), 0)
  })

  // ── 4. org_units and the narrow public view ───────────────────────────────
  await test('org_units lists only the caller organisations', async () => {
    assert.equal(
      await countAs(newMember, 'org_units', `where id = $1`, [cqstOrg]),
      0,
      'the new org can read the CQST unit and its mailboxes',
    )
    assert.equal(await countAs(newMember, 'org_units'), 1)
    assert.equal(
      await countAs(cqstProf, 'org_units', `where id = $1`, [newOrg]),
      0,
      'CQST can read the new org unit',
    )
    assert.ok((await countAs(superAdmin, 'org_units')) >= 2)
  })

  await test('org_units_public resolves a foreign name but exposes no mailbox', async () => {
    const { rows } = await asUser(newMember, () =>
      client.query(
        `select code, name, kind, logo_path from public.org_units_public where code = 'CQST'`,
      ),
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].code, 'CQST')

    let threw = false
    try {
      await asUser(newMember, () =>
        client.query(`select office_email from public.org_units_public`),
      )
    } catch (err) {
      threw = true
      assert.equal(err.code, '42703', `expected an undefined column, got ${err.code}`)
    }
    assert.ok(threw, 'org_units_public must not expose office_email')
  })

  // ── 5. Directory ──────────────────────────────────────────────────────────
  await test('directory shows the caller org and nothing from another org', async () => {
    const { rows: newRows } = await asUser(newMember, () =>
      client.query(`select id from public.directory where id = any($1::uuid[])`, [
        [cqstProf, newChair, newMember],
      ]),
    )
    const newIds = new Set(newRows.map((r) => r.id))
    assert.ok(newIds.has(newChair), 'the new org member directory is empty')
    assert.ok(newIds.has(newMember))
    assert.ok(!newIds.has(cqstProf), 'the directory leaked a CQST profile')

    const { rows: cqstRows } = await asUser(cqstScholar, () =>
      client.query(`select id from public.directory where id = any($1::uuid[])`, [
        [cqstProf, newChair],
      ]),
    )
    const cqstIds = new Set(cqstRows.map((r) => r.id))
    assert.ok(cqstIds.has(cqstProf))
    assert.ok(!cqstIds.has(newChair), 'the CQST directory leaked a new-org profile')
  })

  await client.query('rollback')
} catch (err) {
  failed += 1
  console.error('\nFixture or harness failure:')
  console.error(' ', err instanceof Error ? err.message : err)
  await client.query('rollback').catch(() => {})
} finally {
  await client.end().catch(() => {})
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exit(1)
