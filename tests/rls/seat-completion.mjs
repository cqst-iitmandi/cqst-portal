#!/usr/bin/env node
/**
 * Seat-completion live checks (0067 / 0068).
 *
 * A standalone, self-contained proof of the last "boundary complete, authority
 * not" gaps the two-org fixture found. It builds its own two organisations, a
 * seat-only office in each, one row per tenant table per org, and asserts:
 *
 *   a. a seat-only office reads its own mail ledger, outbox, triage,
 *      provisioning and bug reports;
 *   b. it reads zero rows of the other org (and the other org's own office
 *      still reads its own, so the deny is tenancy, not a missing role);
 *   c. `expire_abandoned_onboarding(interval, org)` expires only the named org,
 *      and `authenticated` cannot execute it at all;
 *   d. after `submit_leave` the `app.leave_rpc` flag is empty and a direct
 *      PATCH is refused with 42501;
 *   e. a seat-only office can `insert ... returning` a `claim_approvals` row.
 *
 * Runs entirely inside `BEGIN ... ROLLBACK` on its own connection, so the
 * shared database is never mutated. It does not touch the CQST seat fixture and
 * therefore cannot collide with `rls-suite.mjs` or an E2E seed.
 *
 *   node tests/rls/seat-completion.mjs
 *   DATABASE_URL='postgresql://…' node tests/rls/seat-completion.mjs
 *
 * Exit code 1 on any failure. Requires the full migration chain through 0068.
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

// Name the statement an allow/deny assertion actually ran.
const rawQuery = client.query.bind(client)
client.query = (...args) => {
  const first = args[0]
  const text =
    typeof first === 'string' ? first : (first && typeof first === 'object' && first.text) || ''
  if (text && !/^\s*(savepoint|release savepoint|rollback to savepoint|reset role|select set_config\()/i.test(text)) {
    lastStatement = text
  }
  return rawQuery(...args)
}

function nextSavepoint() {
  savepointSeq += 1
  return `sc_sp_${savepointSeq}`
}

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  PASS  ${name}\n`)
  } catch (err) {
    failed += 1
    process.stderr.write(`  FAIL  ${name}\n`)
    process.stderr.write(`        ${err instanceof Error ? err.message : String(err)}\n`)
  }
}

/** Run `fn` as the authenticated actor (RLS applies) inside its own savepoint. */
async function asUser(userId, fn, headers) {
  const sp = nextSavepoint()
  await client.query(`savepoint ${sp}`)
  try {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ])
    if (headers !== undefined) {
      await client.query(`select set_config('request.headers', $1, true)`, [
        JSON.stringify(headers),
      ])
    }
    await client.query('set local role authenticated')
    const result = await fn()
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    if (headers !== undefined) {
      await client.query(`select set_config('request.headers', '', true)`)
    }
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    if (headers !== undefined) {
      await client.query(`select set_config('request.headers', '', true)`)
    }
    throw err
  }
}

/** A statement that must fail with one of `codes`; runs in its own savepoint. */
async function expectDeny(fn, codes = ['42501']) {
  const sp = nextSavepoint()
  await client.query(`savepoint ${sp}`)
  let error = null
  try {
    await fn()
    await client.query(`release savepoint ${sp}`)
  } catch (err) {
    error = err
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
  }

  assert.ok(
    error,
    `Expected a denial, but the statement succeeded: ${lastStatement.replace(/\s+/g, ' ').slice(0, 200)}`,
  )
  assert.ok(
    codes.includes(error.code),
    `Expected Postgres error in [${codes.join(', ')}], got ${error.code}: ${error.message}`,
  )
}

/** Always-future leave dates, like the main suite: the gate reads the clock. */
function seasonDate(offsetDays = 0) {
  const base = new Date(Date.UTC(new Date().getUTCFullYear() + 5, 7, 10))
  base.setUTCDate(base.getUTCDate() + offsetDays)
  return base.toISOString().slice(0, 10)
}

async function main() {
  await client.connect()
  process.stdout.write(`Seat-completion live checks (0067/0068) — ${url}\n`)

  await client.query('begin')
  try {
    const one = async (sql, params) => (await client.query(sql, params)).rows[0]
    const tag = randomUUID().replace(/-/g, '').slice(0, 8)

    // ── Fixture: two orgs, seat-only office in each ────────────────────────
    const orgA = (
      await one(
        `insert into public.org_units (code, name, kind)
         values ($1, 'Seat Completion A', 'centre') returning id`,
        [`SC-A-${tag}`],
      )
    ).id
    const orgB = (
      await one(
        `insert into public.org_units (code, name, kind)
         values ($1, 'Seat Completion B', 'centre') returning id`,
        [`SC-B-${tag}`],
      )
    ).id

    async function seedUser(email, fullName, roles = []) {
      const id = randomUUID()
      await client.query(
        `insert into auth.users (id, email, encrypted_password, email_confirmed_at,
           raw_app_meta_data, raw_user_meta_data, aud, role)
         values ($1, $2, 'test-hash', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated')`,
        [id, email],
      )
      await client.query(
        `insert into public.profiles (id, email, full_name, status)
         values ($1, $2, $3, 'active')`,
        [id, email, fullName],
      )
      for (const roleKey of roles) {
        await client.query(
          `insert into public.user_roles (user_id, role_key) values ($1, $2)`,
          [id, roleKey],
        )
      }
      return id
    }

    async function join(userId, orgId, memberType, isPrimary = true) {
      await client.query(`update public.profiles set org_id = $1 where id = $2`, [
        orgId,
        userId,
      ])
      await client.query(
        `insert into public.org_memberships
           (org_id, user_id, member_type, is_primary, status, effective_from)
         values ($1, $2, $3, $4, 'active', current_date)`,
        [orgId, userId, memberType, isPrimary],
      )
    }

    // No global `office` role anywhere: authority must come from the seat.
    const officeA = await seedUser(`sc-office-a-${tag}@local.test`, 'Seat Completion Office A')
    const officeB = await seedUser(`sc-office-b-${tag}@local.test`, 'Seat Completion Office B')
    const scholarA = await seedUser(
      `sc-scholar-a-${tag}@local.test`,
      'Seat Completion Scholar A',
      ['phd'],
    )
    const scholarB = await seedUser(
      `sc-scholar-b-${tag}@local.test`,
      'Seat Completion Scholar B',
      ['phd'],
    )
    const guideA = await seedUser(`sc-guide-a-${tag}@local.test`, 'Seat Completion Guide A', [
      'prof',
    ])

    await join(officeA, orgA, 'staff')
    await join(officeB, orgB, 'staff')
    await join(scholarA, orgA, 'scholar')
    await join(scholarB, orgB, 'scholar')
    await join(guideA, orgA, 'faculty')

    await client.query(
      `insert into public.org_role_seats (org_id, role_key, holder_id, starts_on)
       values ($1, 'office', $2, current_date), ($3, 'office', $4, current_date)`,
      [orgA, officeA, orgB, officeB],
    )
    await client.query(
      `insert into public.advisor_assignments
         (student_id, advisor_id, is_primary, status, effective_from, created_by)
       values ($1, $2, true, 'accepted', current_date, $3)`,
      [scholarA, guideA, officeA],
    )

    // One ledger row per org. The bug reporter is deliberately NOT the office
    // holder, so the allow assertion can only pass through the seat.
    const threadA = (
      await one(`insert into public.email_threads (subject_key, org_id) values ($1, $2) returning id`, [
        `seat-a-${tag}`,
        orgA,
      ])
    ).id
    const threadB = (
      await one(`insert into public.email_threads (subject_key, org_id) values ($1, $2) returning id`, [
        `seat-b-${tag}`,
        orgB,
      ])
    ).id

    const messageA = (
      await one(
        `insert into public.email_messages
           (direction, message_id, thread_id, from_email, to_emails, subject, org_id)
         values ('inbound', $1, $2, 'sender@seat.test', $3::citext[], 'Seat A mail', $4)
         returning id`,
        [`sc-a-${tag}@seat.test`, threadA, ['someone-else@seat.test'], orgA],
      )
    ).id
    const messageB = (
      await one(
        `insert into public.email_messages
           (direction, message_id, thread_id, from_email, to_emails, subject, org_id)
         values ('inbound', $1, $2, 'sender@seat.test', $3::citext[], 'Seat B mail', $4)
         returning id`,
        [`sc-b-${tag}@seat.test`, threadB, ['someone-else@seat.test'], orgB],
      )
    ).id

    const outboxA = (
      await one(
        `insert into public.email_outbox (template, to_email, subject, org_id)
         values ('seat_probe', 'to@seat.test', 'Seat A outbox', $1) returning id`,
        [orgA],
      )
    ).id
    const outboxB = (
      await one(
        `insert into public.email_outbox (template, to_email, subject, org_id)
         values ('seat_probe', 'to@seat.test', 'Seat B outbox', $1) returning id`,
        [orgB],
      )
    ).id

    const triageA = (
      await one(
        `insert into public.email_triage (message_id, reason, org_id)
         values ($1, 'seat probe A', $2) returning id`,
        [messageA, orgA],
      )
    ).id
    const triageB = (
      await one(
        `insert into public.email_triage (message_id, reason, org_id)
         values ($1, 'seat probe B', $2) returning id`,
        [messageB, orgB],
      )
    ).id

    const provisioningA = (
      await one(
        `insert into public.server_provisioning (user_id, linux_username, org_id)
         values ($1, $2, $3) returning id`,
        [scholarA, `sca${tag}`, orgA],
      )
    ).id
    const provisioningB = (
      await one(
        `insert into public.server_provisioning (user_id, linux_username, org_id)
         values ($1, $2, $3) returning id`,
        [scholarB, `scb${tag}`, orgB],
      )
    ).id

    const bugA = (
      await one(
        `insert into public.bug_reports (title, description, created_by, org_id)
         values ('Seat A bug', 'Bug report seeded for the seat-completion live test', $1, $2)
         returning id`,
        [scholarA, orgA],
      )
    ).id
    const bugB = (
      await one(
        `insert into public.bug_reports (title, description, created_by, org_id)
         values ('Seat B bug', 'Bug report seeded for the seat-completion live test', $1, $2)
         returning id`,
        [scholarB, orgB],
      )
    ).id

    // Abandoned applications: one per org, older than the sweep window.
    async function seedApplication(orgId, suffix) {
      return (
        await one(
          `insert into public.onboarding_applications
             (full_name, institute_email, personal_email, phone, role_key, affiliation,
              status, created_at, org_id)
           values ($1, $2, $3, '+919000000000', 'mtech', 'iitmandi', 'draft',
                   now() - interval '45 days', $4)
           returning id`,
          [
            `Seat Completion Applicant ${suffix}`,
            `sc-app-${suffix}-${tag}@iitmandi.ac.in`,
            `sc-app-${suffix}-${tag}@personal.test`,
            orgId,
          ],
        )
      ).id
    }

    const appA = await seedApplication(orgA, 'a')
    const applicationB = await seedApplication(orgB, 'b')

    // A claim routed to the office in each org, raised by the scholar.
    async function seedClaim(orgId, claimant) {
      return (
        await one(
          `insert into public.claims
             (claimant_id, title, incurred_on, total_amount, currency, status,
              raised_by, on_behalf_of, kind, stage, route, org_id)
           values ($1, 'Seat completion claim', current_date, 100, 'INR', 'submitted',
                   $1, $1, 'bill', 1, 'office', $2)
           returning id`,
          [claimant, orgId],
        )
      ).id
    }

    const claimA = await seedClaim(orgA, scholarA)
    const claimB = await seedClaim(orgB, scholarB)

    // A draft leave request for the org-A scholar (guide_chair route).
    const leaveStart = seasonDate()
    const leaveEnd = seasonDate(2)
    const leaveA = (
      await one(
        `insert into public.leave_requests
           (applicant_id, leave_type, starts_on, ends_on, reason, status,
            raised_by, on_behalf_of, org_id)
         values ($1, 'personal', $2::date, $3::date, 'Seat completion live test', 'draft',
                 $1, $1, $4)
         returning id`,
        [scholarA, leaveStart, leaveEnd, orgA],
      )
    ).id

    const headerA = { 'x-org-id': orgA }
    const headerB = { 'x-org-id': orgB }

    const countAs = (userId, headers, table, id) =>
      asUser(
        userId,
        async () =>
          (
            await client.query(`select count(*)::int as n from public.${table} where id = $1`, [
              id,
            ])
          ).rows[0].n,
        headers,
      )

    // ── Precondition: the fixture offices are seat-only ────────────────────
    await test('precondition: the office holders are seat-only (no global role)', async () => {
      const a = await asUser(
        officeA,
        async () =>
          (
            await client.query(
              `select app.has_role('office') as global_office,
                      app.is_org_office($1) as seat`,
              [orgA],
            )
          ).rows[0],
        headerA,
      )
      assert.equal(a.global_office, false, 'office A must not carry the legacy global role')
      assert.equal(a.seat, true, 'office A must hold the live seat')

      const b = await asUser(
        officeB,
        async () =>
          (
            await client.query(
              `select app.has_role('office') as global_office,
                      app.is_org_office($1) as seat`,
              [orgB],
            )
          ).rows[0],
        headerB,
      )
      assert.equal(b.global_office, false, 'office B must not carry the legacy global role')
      assert.equal(b.seat, true, 'office B must hold the live seat')
    })

    // ── (a) own-org reads, (b) cross-org deny ─────────────────────────────
    const ledger = [
      ['mail thread', 'email_threads', threadA, threadB],
      ['mail message', 'email_messages', messageA, messageB],
      ['mail outbox', 'email_outbox', outboxA, outboxB],
      ['mail triage', 'email_triage', triageA, triageB],
      ['server provisioning', 'server_provisioning', provisioningA, provisioningB],
      ['bug report', 'bug_reports', bugA, bugB],
    ]

    for (const [label, table, ownId, foreignId] of ledger) {
      await test(`(a) seat-only office reads its own org's ${label}`, async () => {
        const n = await countAs(officeA, headerA, table, ownId)
        assert.equal(n, 1, `expected 1 row in ${table}, read ${n}`)
      })

      await test(`(b) seat-only office cannot read the other org's ${label}`, async () => {
        const n = await countAs(officeA, headerA, table, foreignId)
        assert.equal(n, 0, `expected 0 rows of another org's ${table}, read ${n}`)
      })

      await test(`(b) the second org's own office still reads its ${label}`, async () => {
        const n = await countAs(officeB, headerB, table, foreignId)
        assert.equal(n, 1, `expected 1 row in ${table} for the second org, read ${n}`)
      })
    }

    // ── (c) the sweep is scoped to one org and is service-role only ─────────
    // 0068 revokes execute from `public, anon, authenticated` (the Supabase
    // default ACL otherwise grants authenticated), so a signed-in caller cannot
    // run an org-wide sweep at all.
    await test('(c) a signed-in member cannot execute the expiry sweep', async () => {
      await expectDeny(() =>
        asUser(scholarA, () =>
          client.query(`select public.expire_abandoned_onboarding(interval '30 days', $1)`, [
            orgA,
          ]),
        ),
      )
    })

    await test('(c) expire_abandoned_onboarding(interval, org) expires only that org', async () => {
      const first = (
        await client.query(`select public.expire_abandoned_onboarding(interval '30 days', $1) as n`, [
          orgA,
        ])
      ).rows[0].n
      assert.equal(first, 1, `expected 1 expired application in org A, got ${first}`)

      const rows = (
        await client.query(
          `select id, org_id, status from public.onboarding_applications
           where id = any($1::uuid[])`,
          [[appA, applicationB]],
        )
      ).rows
      const byId = new Map(rows.map((row) => [row.id, row]))
      assert.equal(byId.get(appA)?.status, 'expired', 'org A application must be expired')
      assert.equal(byId.get(applicationB)?.status, 'draft', 'org B application must be untouched')

      // The other direction: the same call on B must now release B and leave A.
      const second = (
        await client.query(`select public.expire_abandoned_onboarding(interval '30 days', $1) as n`, [
          orgB,
        ])
      ).rows[0].n
      assert.equal(second, 1, `expected 1 expired application in org B, got ${second}`)
      const after = (
        await client.query(`select status from public.onboarding_applications where id = $1`, [
          applicationB,
        ])
      ).rows[0].status
      assert.equal(after, 'expired', 'org B application must be expired by its own sweep')
    })

    // ── (d) submit_leave clears the RPC flag; direct PATCH is refused ──────
    await test('(d) submit_leave leaves app.leave_rpc empty', async () => {
      const result = await asUser(
        scholarA,
        async () => {
          const submitted = (
            await client.query(`select public.submit_leave($1) as out`, [leaveA])
          ).rows[0].out
          const flag = (
            await client.query(`select current_setting('app.leave_rpc', true) as flag`)
          ).rows[0].flag
          return { submitted, flag }
        },
        headerA,
      )
      assert.equal(result.submitted.status, 'advisor_review')
      assert.equal(result.flag, '', 'the workflow flag must be reset before the RPC returns')
    })

    await test('(d) a direct status PATCH after submit raises 42501', async () => {
      await asUser(
        scholarA,
        () =>
          expectDeny(() =>
            client.query(`update public.leave_requests set status = 'approved' where id = $1`, [
              leaveA,
            ]),
          ),
        headerA,
      )
    })

    // ── (e) insert ... returning on claim_approvals ───────────────────────
    await test('(e) seat-only office can insert ... returning a claim_approvals row', async () => {
      const inserted = await asUser(
        officeA,
        () =>
          client.query(
            `insert into public.claim_approvals
               (claim_id, stage, approver_id, decision, comments)
             values ($1, 1, $2, 'approve', 'Seat-completion live test')
             returning id`,
            [claimA, officeA],
          ),
        headerA,
      )
      assert.equal(inserted.rowCount, 1, 'insert ... returning must return the new row')
      assert.ok(inserted.rows[0]?.id, 'the new approval id must be visible to its writer')
    })

    await test('(e) seat-only office cannot decide another org\'s claim', async () => {
      await asUser(
        officeA,
        () =>
          expectDeny(() =>
            client.query(
              `insert into public.claim_approvals
                 (claim_id, stage, approver_id, decision, comments)
               values ($1, 1, $2, 'approve', 'Seat-completion cross-org test')`,
              [claimB, officeA],
            ),
          ),
        headerA,
      )
    })
  } finally {
    // Nothing survives the run: the fixture orgs, accounts and rows are all
    // inside this transaction.
    await client.query('rollback')
    await client.end()
  }

  process.stdout.write(`\nPassed: ${passed}  Failed: ${failed}\n`)
  if (failed > 0) process.exitCode = 1
}

main().catch(async (err) => {
  process.stderr.write(`seat-completion: ${err instanceof Error ? err.message : String(err)}\n`)
  try {
    await client.query('rollback')
  } catch {
    // The connection may already be gone; the server rolls back on disconnect.
  }
  try {
    await client.end()
  } catch {
    // Already closed.
  }
  process.exitCode = 1
})
