#!/usr/bin/env node
/**
 * Comprehensive live Postgres RLS & SQL authorization verification suite.
 *
 * Exercises allow AND deny paths across all 7 roles (super_admin, chair, prof,
 * office, phd, mtech, project_staff), anon, and all 5 profile states (active,
 * on_hold, blocked, suspended, alumni).
 *
 * Runs inside a single top-level transaction (`BEGIN ... ROLLBACK`) with
 * per-check SAVEPOINTs so zero database state is mutated.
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
// The seeded actor map is assigned inside the fixture transaction but the
// two-org fixture helper (declared below) reads it too.
let u = null
// The last statement a check ran, so a failed allow/deny assertion names the
// exact SQL instead of only the check title.
let lastStatement = ''
const rawQuery = client.query.bind(client)
client.query = (...args) => {
  const first = args[0]
  const text =
    typeof first === 'string' ? first : (first && typeof first === 'object' && first.text) || ''
  // Ignore the suite's own savepoint/claim bookkeeping so the message names the
  // statement the check actually ran.
  if (text && !/^\s*(savepoint|release savepoint|rollback to savepoint|reset role|select set_config\('request\.jwt\.claims')/i.test(text)) {
    lastStatement = text
  }
  return rawQuery(...args)
}

function nextSp() {
  savepointSeq += 1
  return `sp_${savepointSeq}`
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
  }
}

async function asUser(userId, fn, options = {}) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ])
    // 0061 reads the active org from `request.headers -> 'x-org-id'`, the GUC
    // PostgREST populates from the real request. A test sets the same GUC so a
    // header-scoped write is exercised exactly as the proxy's header would be.
    if (options.headers !== undefined) {
      await client.query(`select set_config('request.headers', $1, true)`, [
        JSON.stringify(options.headers),
      ])
    }
    await client.query('set local role authenticated')
    const result = await fn()
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    if (options.headers !== undefined) {
      await client.query(`select set_config('request.headers', '', true)`)
    }
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    // A leaked header would scope every later statement of that actor to an org
    // the test did not ask for, so clear it on the failure path too.
    if (options.headers !== undefined) {
      await client.query(`select set_config('request.headers', '', true)`)
    }
    throw err
  }
}

async function asAnon(fn) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    await client.query(`select set_config('request.jwt.claims', '{}', true)`)
    await client.query('set local role anon')
    const result = await fn()
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    await client.query('reset role')
    throw err
  }
}

/**
 * Contain a statement that is expected to fail. `asUser()` already owns a
 * savepoint for a role-scoped check; a privileged statement (a duplicate key,
 * a cross-tenant insert run as the owner) needs its own, or the raised error
 * aborts the whole assertion transaction and every later check fails with
 * `25P02`.
 */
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

async function expectDeny(fn, expectedCodes = ['42501', '23P01', '22023', '42883']) {
  let threw = false
  try {
    await withSavepoint(fn)
  } catch (err) {
    threw = true
    const code = err && typeof err === 'object' ? err.code : undefined
    assert.ok(
      expectedCodes.includes(code),
      `Expected Postgres error in [${expectedCodes.join(', ')}], got ${code}: ${err.message}`,
    )
  }
  assert.ok(threw, `Expected query/RPC to be denied with a Postgres error, but it succeeded: ${lastStatement.replace(/\s+/g, ' ').slice(0, 240)}`)
}

/**
 * UPDATE/DELETE policies deny by filtering rows, not by raising. Assert the
 * statement affected nothing instead of expecting an error.
 */
async function expectNoRows(fn) {
  const result = await fn()
  assert.equal(
    result?.rowCount,
    0,
    `Expected the statement to affect no rows, but it affected ${result?.rowCount}`,
  )
  return result
}

/**
 * A cross-tenant write may be refused in two shapes: a RESTRICTIVE policy with
 * `with check` raises `42501`, while the older `using`-only policies filter the
 * row so the statement affects nothing. Both mean "the other org's row is
 * untouchable"; a statement that changed a row is the failure.
 */
async function expectDeniedOrNoRows(fn) {
  let result
  try {
    result = await withSavepoint(fn)
  } catch (err) {
    const code = err && typeof err === 'object' ? err.code : undefined
    assert.ok(
      ['42501', '23P01', '22023', '23514'].includes(code),
      `Expected a denial (42501/23P01/22023/23514) or zero affected rows, got ${code}: ${err.message}`,
    )
    return { rowCount: 0 }
  }
  assert.equal(
    result?.rowCount,
    0,
    `A cross-tenant write reached a row: it affected ${result?.rowCount}`,
  )
  return result
}

async function seedUser(email, fullName, status, roles) {
  const id = randomUUID()
  await client.query(
    `insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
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

/**
 * A stable, always-future leave date. `submit_leave` validates against the
 * real clock (start >= IST today, plus the leave type's advance notice), so a
 * hard-coded 2027 fixture would silently rot. The base is August 10 in
 * (current year + 5): always ahead of the 10-day personal-leave notice and in
 * an academic year of its own, so the balance assertions on the fixed 2027
 * fixtures stay independent.
 */
function seasonDate(offsetDays = 0) {
  const base = new Date(Date.UTC(new Date().getUTCFullYear() + 5, 7, 10))
  base.setUTCDate(base.getUTCDate() + offsetDays)
  return base.toISOString().slice(0, 10)
}

/**
 * One second organisation with a member, an office seat, a chair seat, a peer
 * and a dual-org member, plus one row in **every** table that acquired `org_id`
 * (0045, 0048, 0059 and 0060). It is created lazily inside the rolled-back
 * assertion transaction, so the shared database never sees it.
 *
 * The rows are written by the plain database role (the suite connects as the
 * owner, like the service role), which is the only way to seed a second org
 * without first being a member of it. Every assertion afterwards runs through
 * `asUser()` so RLS is the thing under test.
 *
 * Where a table's *permissive* rule is still keyed on a legacy global role
 * (`bug_reports`, `email_*`, `server_provisioning`), the fixture also adds a
 * cross-org relationship row (an invitee, an assignee, a committee member) so
 * the deny assertion fails on the tenant boundary, not on a missing role.
 */
let twoOrgFixturePromise = null

function twoOrgFixture() {
  if (!twoOrgFixturePromise) twoOrgFixturePromise = createTwoOrgFixture()
  return twoOrgFixturePromise
}

async function createTwoOrgFixture() {
  const one = async (sql, params) => (await client.query(sql, params)).rows[0]

  const cqst = await one(`select id from public.org_units where code = 'CQST'`)
  assert.ok(cqst, 'the seed must contain the CQST org (run supabase db reset)')
  const cqstOrgId = cqst.id

  const org = await one(
    `insert into public.org_units (code, name, kind)
     values ('RLS-EXT', 'RLS Extended Centre', 'centre') returning id`,
  )
  const orgId = org.id

  // Seat-only office/chair: the shape `setup_org()` produces, and the shape the
  // 0054/0055/0058 seat tests were written for. The chair also holds `prof`
  // because 0054 hands the chair a professor rank rather than a global role.
  const scholar = await seedUser('rls-ext-scholar@local.test', 'RLS Org2 Scholar', 'active', ['phd'])
  const office = await seedUser('rls-ext-office@local.test', 'RLS Org2 Office', 'active', [])
  const chair = await seedUser('rls-ext-chair@local.test', 'RLS Org2 Chair', 'active', ['prof'])
  const peer = await seedUser('rls-ext-peer@local.test', 'RLS Org2 Peer', 'active', ['phd'])
  const dual = await seedUser('rls-ext-dual@local.test', 'RLS Org2 Dual', 'active', ['mtech'])
  // Eligible seat targets (0074): the office needs staff/faculty membership and
  // the chair needs the professor rank.
  const staff2 = await seedUser('rls-ext-staff@local.test', 'RLS Org2 Staff', 'active', [])
  const prof2 = await seedUser('rls-ext-prof@local.test', 'RLS Org2 Prof', 'active', ['prof'])

  await client.query(`update public.profiles set org_id = $1 where id = any($2::uuid[])`, [
    orgId,
    [scholar, office, chair, peer, staff2, prof2],
  ])

  // Primary membership is what `app.active_org_id()` falls back to when no
  // request header is present (0061).
  for (const [userId, memberType, isPrimary] of [
    [scholar, 'scholar', true],
    [office, 'staff', true],
    [chair, 'faculty', true],
    [peer, 'scholar', true],
    [staff2, 'staff', true],
    [prof2, 'faculty', true],
    // The dual member's primary stays CQST; org 2 is a deliberate second home.
    [dual, 'scholar', false],
  ]) {
    await client.query(
      `insert into public.org_memberships
         (org_id, user_id, member_type, is_primary, status, effective_from)
       values ($1, $2, $3, $4, 'active', current_date)`,
      [orgId, userId, memberType, isPrimary],
    )
  }
  await client.query(
    `insert into public.org_memberships
       (org_id, user_id, member_type, is_primary, status, effective_from)
     values ($1, $2, 'scholar', true, 'active', current_date)`,
    [cqstOrgId, dual],
  )

  // A CQST seat-only member, used where an allow-side assertion must be
  // seat-correct instead of relying on the legacy global-role bridge (which is
  // switched off the moment any live CQST seat exists).
  const cqstSeat = await seedUser('rls-ext-cqst-seat@local.test', 'RLS Ext CQST Seat', 'active', [])
  await client.query(
    `insert into public.org_memberships
       (org_id, user_id, member_type, is_primary, status, effective_from)
     values ($1, $2, 'staff', true, 'active', current_date)`,
    [cqstOrgId, cqstSeat],
  )

  await client.query(
    `insert into public.org_role_seats (org_id, role_key, holder_id, starts_on)
     values ($1, 'office', $2, current_date), ($1, 'chair', $3, current_date)`,
    [orgId, office, chair],
  )

  // The chair is the scholar's primary guide inside the second org, so the
  // committee and progress rows below have a real relationship to read.
  await client.query(
    `insert into public.advisor_assignments (student_id, advisor_id, is_primary, created_by)
     values ($1, $2, true, $3)`,
    [scholar, chair, office],
  )

  const orgRoom = await one(
    `insert into public.rooms (name, capacity, org_id) values ('RLS Org2 Room', 8, $1) returning id`,
    [orgId],
  )
  const cqstRoom = await one(
    `insert into public.rooms (name, capacity, org_id) values ('RLS CQST Room', 8, $1) returning id`,
    [cqstOrgId],
  )

  // ── one row per newly scoped table, for each org ──────────────────────────
  const event = await one(
    `insert into public.events
       (org_id, slug, title, kind, audience, status, starts_at, published_at, created_by)
     values ($1, 'rls-org2-public-seminar', 'RLS Org2 Public Seminar', 'seminar', 'public',
             'published', now() - interval '2 days', now() - interval '3 days', $2)
     returning id`,
    [orgId, chair],
  )
  const cqstEvent = await one(
    `insert into public.events
       (org_id, slug, title, kind, audience, status, starts_at, published_at, created_by)
     values ($1, 'rls-cqst-public-seminar', 'RLS CQST Public Seminar', 'seminar', 'public',
             'published', now() - interval '2 days', now() - interval '3 days', $2)
     returning id`,
    [cqstOrgId, u.profAdvisor],
  )

  const project = await one(
    `insert into public.projects (org_id, code, title, status, pi_id)
     values ($1, 'RLS-ORG2-01', 'RLS Org2 Project', 'active', $2) returning id`,
    [orgId, chair],
  )

  const meeting = await one(
    `insert into public.meetings (org_id, title, starts_at, ends_at, status, called_by)
     values ($1, 'RLS Org2 Review', now() - interval '1 day',
             now() - interval '1 day' + interval '1 hour', 'scheduled', $2)
     returning id`,
    [orgId, chair],
  )
  const cqstMeeting = await one(
    `insert into public.meetings (org_id, title, starts_at, ends_at, status, called_by)
     values ($1, 'RLS CQST Review', now() - interval '1 day',
             now() - interval '1 day' + interval '1 hour', 'scheduled', $2)
     returning id`,
    [cqstOrgId, u.profAdvisor],
  )
  await client.query(
    `insert into public.meeting_invitees (org_id, meeting_id, user_id)
     values ($1, $2, $3), ($1, $4, $5)`,
    [orgId, meeting.id, scholar, meeting.id, u.mtech],
  )
  await client.query(
    `insert into public.meeting_invitees (org_id, meeting_id, user_id)
     values ($1, $2, $3), ($1, $4, $5)`,
    [cqstOrgId, cqstMeeting.id, u.mtech, cqstMeeting.id, peer],
  )

  const minutes = await one(
    `insert into public.meeting_minutes (org_id, meeting_id, submitted_by, summary)
     values ($1, $2, $3, 'Org 2 minutes recorded for the isolation fixture.')
     returning id`,
    [orgId, meeting.id, scholar],
  )
  const cqstMinutes = await one(
    `insert into public.meeting_minutes (org_id, meeting_id, submitted_by, summary)
     values ($1, $2, $3, 'CQST minutes recorded for the isolation fixture.')
     returning id`,
    [cqstOrgId, cqstMeeting.id, u.mtech],
  )

  // 0076: the compute queue joined the org plane. One job per org so a
  // resources_manager (a global role) can be proved to stay inside its tenant.
  const computeJob = await one(
    `insert into public.compute_jobs (org_id, submitted_by, title, command_summary)
     values ($1, $2, 'Org 2 compute job', 'python train.py') returning id`,
    [orgId, scholar],
  )
  const cqstComputeJob = await one(
    `insert into public.compute_jobs (org_id, submitted_by, title, command_summary)
     values ($1, $2, 'CQST compute job', 'python eval.py') returning id`,
    [cqstOrgId, u.mtech],
  )

  const committee = await one(
    `insert into public.scholar_committees (org_id, scholar_id, kind, created_by)
     values ($1, $2, 'dc', $3) returning id`,
    [orgId, scholar, chair],
  )
  await client.query(
    `insert into public.scholar_committee_members (org_id, committee_id, user_id, member_role, added_by)
     values ($1, $2, $3, 'member', $4)`,
    [orgId, committee.id, u.profOther, chair],
  )
  // The mirror image, so the reverse direction has a real relationship to deny.
  const cqstCommittee = await one(
    `insert into public.scholar_committees (org_id, scholar_id, kind, created_by)
     values ($1, $2, 'dc', $3) returning id`,
    [cqstOrgId, u.phd, u.profAdvisor],
  )
  await client.query(
    `insert into public.scholar_committee_members (org_id, committee_id, user_id, member_role, added_by)
     values ($1, $2, $3, 'member', $4)`,
    [cqstOrgId, cqstCommittee.id, peer, u.profAdvisor],
  )

  const report = await one(
    `insert into public.scholar_progress_reports
       (org_id, scholar_id, period_label, summary, status, guide_id, approved_at)
     values ($1, $2, 'Jul-Dec 2027', 'Org 2 progress report for the isolation fixture.',
             'approved', $3, now())
     returning id`,
    [orgId, scholar, chair],
  )
  const cqstReport = await one(
    `insert into public.scholar_progress_reports
       (org_id, scholar_id, period_label, summary, status, guide_id, approved_at)
     values ($1, $2, 'Jul-Dec 2027', 'CQST progress report for the isolation fixture.',
             'approved', $3, now())
     returning id`,
    [cqstOrgId, u.phd, u.profAdvisor],
  )

  // The notification carries the reader (a CQST member) but the second org's
  // id, so only the tenant boundary can refuse it.
  const notification = await one(
    `insert into public.notifications (org_id, user_id, title, body, event_key)
     values ($1, $2, 'Org 2 notice', 'Isolation fixture notice.', 'rls.org2.fixture')
     returning id`,
    [orgId, u.mtech],
  )
  const orgNotification = await one(
    `insert into public.notifications (org_id, user_id, title, body, event_key)
     values ($1, $2, 'Org 2 own notice', 'Isolation fixture notice.', 'rls.org2.own')
     returning id`,
    [orgId, scholar],
  )
  await one(
    `insert into public.notifications (org_id, user_id, title, body, event_key)
     values ($1, $2, 'CQST notice', 'Isolation fixture notice.', 'rls.cqst.fixture')
     returning id`,
    [cqstOrgId, u.mtech],
  )

  const channel = await one(
    `insert into public.chat_channels (org_id, kind, name, created_by)
     values ($1, 'standard', 'RLS Org2 Channel', $2) returning id`,
    [orgId, chair],
  )
  const cqstChannel = await one(
    `insert into public.chat_channels (org_id, kind, name, created_by)
     values ($1, 'standard', 'RLS CQST Channel', $2) returning id`,
    [cqstOrgId, u.profAdvisor],
  )
  await client.query(
    `insert into public.chat_channel_members (org_id, channel_id, user_id, added_by)
     values ($1, $2, $3, $4), ($1, $2, $5, $4)`,
    [orgId, channel.id, scholar, chair, u.mtech],
  )
  await client.query(
    `insert into public.chat_channel_members (org_id, channel_id, user_id, added_by)
     values ($1, $2, $3, $4)`,
    [cqstOrgId, cqstChannel.id, peer, u.profAdvisor],
  )
  // The creator-membership trigger runs without a JWT, so its row takes the
  // default org. Pin every membership row to its channel's org.
  await client.query(
    `update public.chat_channel_members m set org_id = c.org_id
       from public.chat_channels c where c.id = m.channel_id`,
  )
  const message = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Org 2 channel message.') returning id`,
    [orgId, channel.id, scholar],
  )
  const cqstMessage = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'CQST channel message.') returning id`,
    [cqstOrgId, cqstChannel.id, u.profAdvisor],
  )

  const emailThread = await one(
    `insert into public.email_threads (org_id, subject_key)
     values ($1, 'rls-org2-thread') returning id`,
    [orgId],
  )
  const emailMessage = await one(
    `insert into public.email_messages
       (org_id, direction, message_id, from_email, to_emails, subject, hash, thread_id)
     values ($1, 'inbound', '<rls-org2@local.test>', 'office@org2.test',
             array['office@org2.test']::citext[], 'Org 2 ledger message', 'hash-org2-1', $2)
     returning id`,
    [orgId, emailThread.id],
  )
  const emailOutbox = await one(
    `insert into public.email_outbox (org_id, template, to_email, subject)
     values ($1, 'rls-fixture', 'office@org2.test', 'Org 2 outbox message') returning id`,
    [orgId],
  )
  const cqstThread = await one(
    `insert into public.email_threads (org_id, subject_key)
     values ($1, 'rls-cqst-thread') returning id`,
    [cqstOrgId],
  )
  const cqstEmailMessage = await one(
    `insert into public.email_messages
       (org_id, direction, message_id, from_email, to_emails, subject, hash, thread_id)
     values ($1, 'inbound', '<rls-cqst@local.test>', 'office@cqst.test',
             array['office@cqst.test']::citext[], 'CQST ledger message', 'hash-cqst-1', $2)
     returning id`,
    [cqstOrgId, cqstThread.id],
  )
  const cqstOutbox = await one(
    `insert into public.email_outbox (org_id, template, to_email, subject)
     values ($1, 'rls-fixture', 'office@cqst.test', 'CQST outbox message') returning id`,
    [cqstOrgId],
  )
  const emailTriage = await one(
    `insert into public.email_triage (org_id, message_id, reason)
     values ($1, $2, 'rls fixture triage') returning id`,
    [orgId, emailMessage.id],
  )

  const application = await one(
    `insert into public.onboarding_applications
       (org_id, full_name, institute_email, personal_email, phone, role_key, affiliation, status)
     values ($1, 'RLS Org2 Applicant', 'rls-org2-applicant@org2.test',
             'rls.org2.applicant@example.com', '9876500000', 'phd', 'cqst', 'office_review')
     returning id`,
    [orgId],
  )
  const cqstApplication = await one(
    `insert into public.onboarding_applications
       (org_id, full_name, institute_email, personal_email, phone, role_key, affiliation, status)
     values ($1, 'RLS CQST Applicant', 'rls-cqst-applicant@cqst.test',
             'rls.cqst.applicant@example.com', '9876500001', 'phd', 'cqst', 'office_review')
     returning id`,
    [cqstOrgId],
  )

  const bug = await one(
    `insert into public.bug_reports (org_id, title, description, created_by, assigned_to)
     values ($1, 'Org 2 bug', 'Reported inside the second organisation.', $2, $3) returning id`,
    [orgId, scholar, u.mtech],
  )
  const cqstBug = await one(
    `insert into public.bug_reports (org_id, title, description, created_by, assigned_to)
     values ($1, 'CQST bug', 'Reported inside CQST.', $2, $3) returning id`,
    [cqstOrgId, u.mtech, peer],
  )

  const conference = await one(
    `insert into public.conference_requests
       (org_id, applicant_id, conference_name, starts_on, ends_on, status)
     values ($1, $2, 'RLS Org2 Conference', current_date + 30, current_date + 33, 'draft')
     returning id`,
    [orgId, scholar],
  )
  const reimbursement = await one(
    `insert into public.reimbursements (org_id, request_id, claimant_id, claimed_amount)
     values ($1, $2, $3, 5000) returning id`,
    [orgId, conference.id, scholar],
  )
  const cqstConference = await one(
    `insert into public.conference_requests
       (org_id, applicant_id, conference_name, starts_on, ends_on, status)
     values ($1, $2, 'RLS CQST Conference', current_date + 30, current_date + 33, 'draft')
     returning id`,
    [cqstOrgId, u.mtech],
  )
  const cqstReimbursement = await one(
    `insert into public.reimbursements (org_id, request_id, claimant_id, claimed_amount)
     values ($1, $2, $3, 4000) returning id`,
    [cqstOrgId, cqstConference.id, u.mtech],
  )

  const provisioning = await one(
    `insert into public.server_provisioning (org_id, user_id, linux_username, compute_tier, status)
     values ($1, $2, 'rls-org2-scholar', 'cpu', 'pending') returning id`,
    [orgId, scholar],
  )
  const cqstProvisioning = await one(
    `insert into public.server_provisioning (org_id, user_id, linux_username, compute_tier, status)
     values ($1, $2, 'rls-cqst-provision', 'cpu', 'pending') returning id`,
    [cqstOrgId, u.phd],
  )

  return {
    cqstOrgId,
    orgId,
    scholar,
    office,
    chair,
    peer,
    dual,
    staff2,
    prof2,
    cqstSeat,
    roomId: orgRoom.id,
    cqstRoomId: cqstRoom.id,
    rows: {
      event: event.id,
      cqstEvent: cqstEvent.id,
      project: project.id,
      meeting: meeting.id,
      cqstMeeting: cqstMeeting.id,
      minutes: minutes.id,
      cqstMinutes: cqstMinutes.id,
      computeJob: computeJob.id,
      cqstComputeJob: cqstComputeJob.id,
      committee: committee.id,
      cqstCommittee: cqstCommittee.id,
      report: report.id,
      cqstReport: cqstReport.id,
      notification: notification.id,
      orgNotification: orgNotification.id,
      channel: channel.id,
      cqstChannel: cqstChannel.id,
      message: message.id,
      cqstMessage: cqstMessage.id,
      emailThread: emailThread.id,
      emailMessage: emailMessage.id,
      emailOutbox: emailOutbox.id,
      cqstThread: cqstThread.id,
      cqstMessage: cqstMessage.id,
      cqstEmailMessage: cqstEmailMessage.id,
      cqstOutbox: cqstOutbox.id,
      emailTriage: emailTriage.id,
      application: application.id,
      cqstApplication: cqstApplication.id,
      bug: bug.id,
      cqstBug: cqstBug.id,
      conference: conference.id,
      reimbursement: reimbursement.id,
      cqstConference: cqstConference.id,
      cqstReimbursement: cqstReimbursement.id,
      provisioning: provisioning.id,
      cqstProvisioning: cqstProvisioning.id,
    },
  }
}

await client.connect()

/**
 * The suite's legacy-role fixtures assume the org plane has no live CQST seat:
 * while no seat exists, `app.is_org_office/chairs` honours the global
 * `office`/`chair` role (the 0045 bridge). A live seat switches that bridge off
 * for the whole run, so every legacy-role check would fail for the wrong
 * reason — most visibly when an E2E seed shares this database and installs
 * CQST seats. Fail once, with the fix, instead of 17 confusing failures.
 */
async function preflight() {
  const { rows } = await client.query(
    `select s.role_key, p.email
       from public.org_role_seats s
       left join public.profiles p on p.id = s.holder_id
      where s.org_id = (select id from public.org_units where code = 'CQST')
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)`,
  )
  if (rows.length === 0) return

  const describe = rows.map((r) => `${r.role_key} (${r.email ?? 'no holder'})`).join(', ')
  process.stderr.write(
    `\nPreflight failed: live CQST seat(s) exist: ${describe}.\n` +
      'The suite tests the legacy global-role bridge, which any live seat disables.\n' +
      'Run it against a database that only has the seed:\n\n' +
      '  npx supabase db reset && npm run test:rls\n\n' +
      'If another suite (e.g. E2E) seeded this database, use a separate database\n' +
      'or reset before running the RLS gate.\n\n',
  )
  await client.end()
  process.exit(2)
}

/**
 * Remove every row this suite seeds.  The suite now seeds in a committed
 * transaction (production roles are committed before a request, and RLS INSERT
 * policies do not see roles created by an earlier command in the same
 * transaction), so cleanup must be explicit.
 */
async function cleanup() {
  await client.query('alter table public.user_roles disable trigger trg_user_roles_last_admin')
  try {
    await client.query(`delete from public.project_members where project_id in (select id from public.projects where code = 'CQST-RLS-01')`)
    await client.query(`delete from public.projects where code = 'CQST-RLS-01'`)
    await client.query(`delete from public.rooms where name = 'RLS Test Hall'`)
    await client.query(`delete from public.prof_groups where name = 'RLS Research Group'`)
    await client.query(`delete from public.user_roles where user_id in (select id from public.profiles where email like 'rls-%@local.test')`)
    await client.query(`delete from public.profiles where email like 'rls-%@local.test'`)
    await client.query(`delete from auth.users where email like 'rls-%@local.test'`)
  } finally {
    await client.query('alter table public.user_roles enable trigger trg_user_roles_last_admin')
  }
}

try {
  await preflight()
  await cleanup()

  // Preserve any real chair grant that this deterministic suite has to hide.
  await client.query(
    `create temp table _rls_chair_backup as select * from public.user_roles where role_key = 'chair'`,
  )

  // Seed actors in a committed transaction so INSERT policies observe them,
  // exactly as they do in production.
  await client.query('begin')
  await client.query(`delete from public.user_roles where role_key = 'chair'`)

  // Seed isolated test actors across all 7 roles + dual-role + delegates + all 5 states
  u = {
    superAdmin: await seedUser('rls-sa@local.test', 'RLS Super Admin', 'active', ['super_admin']),
    // 0021: chair and prof are mutually exclusive, so the chair holds only 'chair'.
    chair: await seedUser('rls-chair@local.test', 'RLS Chair', 'active', ['chair']),
    profAdvisor: await seedUser('rls-prof-adv@local.test', 'RLS Advisor Prof', 'active', ['prof']),
    profDelegate: await seedUser('rls-prof-del@local.test', 'RLS Delegate Prof', 'active', ['prof']),
    profOther: await seedUser('rls-prof-other@local.test', 'RLS Other Prof', 'active', ['prof']),
    profDual: await seedUser('rls-prof-dual@local.test', 'RLS Dual Prof Office', 'active', [
      'prof',
      'office',
    ]),
    office: await seedUser('rls-office@local.test', 'RLS Office', 'active', ['office']),
    resourcesManager: await seedUser('rls-rm@local.test', 'RLS Resources Manager', 'active', [
      'resources_manager',
      'phd',
    ]),
    phd: await seedUser('rls-phd@local.test', 'RLS PhD', 'active', ['phd']),
    mtech: await seedUser('rls-mtech@local.test', 'RLS MTech', 'active', ['mtech']),
    projStaff: await seedUser('rls-staff@local.test', 'RLS Project Staff', 'active', [
      'project_staff',
    ]),
    onHold: await seedUser('rls-hold@local.test', 'RLS OnHold Scholar', 'on_hold', ['phd']),
    blocked: await seedUser('rls-blocked@local.test', 'RLS Blocked Scholar', 'blocked', ['phd']),
    suspended: await seedUser('rls-susp@local.test', 'RLS Suspended Scholar', 'suspended', [
      'mtech',
    ]),
    alumni: await seedUser('rls-alumni@local.test', 'RLS Alumni Scholar', 'alumni', ['phd']),
  }

  // Org memberships for the CQST actors. The 0045 helpers fall back to the
  // profile home org only for a person with no membership row at all; seeding
  // the real plane keeps RPCs that require membership (`transfer_chair`, seat
  // checks) working and matches production. `super_admin` stays platform-global
  // with no membership.
  const memberTypes = [
    [u.chair, 'faculty'],
    [u.profAdvisor, 'faculty'],
    [u.profDelegate, 'faculty'],
    [u.profOther, 'faculty'],
    [u.profDual, 'faculty'],
    [u.office, 'staff'],
    [u.resourcesManager, 'staff'],
    [u.phd, 'scholar'],
    [u.mtech, 'scholar'],
    [u.projStaff, 'project_staff'],
    [u.onHold, 'scholar'],
    [u.blocked, 'scholar'],
    [u.suspended, 'scholar'],
    [u.alumni, 'scholar'],
  ]
  const { rows: cqstFixtureOrg } = await client.query(
    `select id from public.org_units where code = 'CQST'`,
  )
  if (cqstFixtureOrg.length === 1) {
    for (const [memberId, memberType] of memberTypes) {
      const profileState =
        memberId === u.blocked || memberId === u.suspended
          ? 'suspended'
          : memberId === u.alumni
            ? 'alumni'
            : 'active'
      await client.query(
        `insert into public.org_memberships
           (org_id, user_id, member_type, is_primary, status, effective_from)
         values ($1, $2, $3, true, $4, current_date)
         on conflict do nothing`,
        [cqstFixtureOrg[0].id, memberId, memberType, profileState],
      )
    }
  }

  // Primary advisor assignments: profAdvisor advises mtech, phd, onHold, blocked
  for (const studentId of [u.mtech, u.phd, u.onHold, u.blocked]) {
    await client.query(
      `insert into public.advisor_assignments (student_id, advisor_id, is_primary, created_by)
       values ($1, $2, true, $3)`,
      [studentId, u.profAdvisor, u.office],
    )
  }

  // A project-staff member needs a live lead or a primary guide for the
  // `project_lead` route (0058's submission gate). The project roster is added
  // later; the guide fallback makes the standalone entitlement check submit
  // before that project exists.
  await client.query(
    `insert into public.advisor_assignments (student_id, advisor_id, is_primary, created_by)
     values ($1, $2, true, $3)`,
    [u.projStaff, u.profAdvisor, u.office],
  )

  // Advisor delegation: profAdvisor delegates to profDelegate
  await client.query(
    `insert into public.leave_delegations (delegator_id, delegate_id, scope, created_by)
     values ($1, $2, '{}'::jsonb, $1)`,
    [u.profAdvisor, u.profDelegate],
  )

  // Chair delegation: chair delegates to profOther
  await client.query(
    `insert into public.leave_delegations (delegator_id, delegate_id, scope, created_by)
     values ($1, $2, '{}'::jsonb, $1)`,
    [u.chair, u.profOther],
  )

  // Malicious/invalid student-as-delegator row (must never grant advisor delegate power)
  await client.query(
    `insert into public.leave_delegations (delegator_id, delegate_id, scope, created_by)
     values ($1, $2, '{}'::jsonb, $1)`,
    [u.mtech, u.phd],
  )

  // Room & Project fixtures
  const { rows: roomRows } = await client.query(
    `insert into public.rooms (name, capacity, buffer_minutes)
     values ('RLS Test Hall', 50, 15) returning id`,
  )
  const roomId = roomRows[0].id

  const { rows: projRows } = await client.query(
    `insert into public.projects (code, title, status, pi_id)
     values ('CQST-RLS-01', 'RLS Quantum Project', 'active', $1) returning id`,
    [u.profAdvisor],
  )
  const projectId = projRows[0].id
  await client.query(
    `insert into public.project_members (project_id, user_id, member_role, status, approved_by, approved_at)
     values ($1, $2, 'co_pi', 'active', $3, now())`,
    [projectId, u.profOther, u.profAdvisor],
  )

  // Research-group fixture for group-scoped tasks and chat visibility.
  const { rows: groupRows } = await client.query(
    `insert into public.prof_groups (name, advisor_id) values ('RLS Research Group', $1) returning id`,
    [u.profAdvisor],
  )
  const groupId = groupRows[0].id
  await client.query(`update public.profiles set group_id = $1 where id = $2`, [groupId, u.mtech])

  // Commit the fixtures, then run the assertions in a transaction that is
  // rolled back at the end so no test artefact survives.
  await client.query('commit')
  await client.query('begin')

  process.stdout.write('\nRunning RLS & Authorization Suite...\n\n')

  // ── 1. Profiles & public.directory ──────────────────────────────────────────
  await test('directory view exposes active users only and hides on_hold/blocked/suspended/alumni', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(`select id from public.directory where email like 'rls-%@local.test'`),
    )
    const ids = new Set(rows.map((r) => r.id))
    assert.ok(ids.has(u.mtech))
    assert.ok(ids.has(u.profAdvisor))
    assert.ok(!ids.has(u.onHold))
    assert.ok(!ids.has(u.blocked))
    assert.ok(!ids.has(u.suspended))
    assert.ok(!ids.has(u.alumni))

    // Blocked, suspended, and anon see 0 rows in directory
    for (const badId of [u.blocked, u.suspended]) {
      const { rows: badRows } = await asUser(badId, () =>
        client.query(`select id from public.directory`),
      )
      assert.equal(badRows.length, 0)
    }
    await expectDeny(() =>
      asAnon(() => client.query(`select id from public.directory`)),
    )
  })

  await test('profiles: chair cannot update super_admin; self-update guards protected columns', async () => {
    const resChairOnSa = await asUser(u.chair, () =>
      client.query(
        `update public.profiles set display_name = 'Tampered' where id = $1 returning id`,
        [u.superAdmin],
      ),
    )
    assert.equal(resChairOnSa.rowCount, 0)

    const resSaOnChair = await asUser(u.superAdmin, () =>
      client.query(
        `update public.profiles set display_name = 'Updated Chair' where id = $1 returning id`,
        [u.chair],
      ),
    )
    assert.equal(resSaOnChair.rowCount, 1)

    const resSelfOk = await asUser(u.mtech, () =>
      client.query(
        `update public.profiles set display_name = 'MTech Self' where id = $1 returning id`,
        [u.mtech],
      ),
    )
    assert.equal(resSelfOk.rowCount, 1)

    // Protected columns blocked on self-update
    for (const stmt of [
      `update public.profiles set status = 'on_hold' where id = $1`,
      `update public.profiles set joined_on = '2026-01-01' where id = $1`,
      `update public.profiles set funding_source = 'institute' where id = $1`,
    ]) {
      await expectDeny(() => asUser(u.mtech, () => client.query(stmt, [u.mtech])))
    }

    // on_hold/alumni cannot update own profile
    for (const roId of [u.onHold, u.alumni, u.blocked, u.suspended]) {
      const r = await asUser(roId, () =>
        client.query(`update public.profiles set display_name = 'No' where id = $1 returning id`, [
          roId,
        ]),
      )
      assert.equal(r.rowCount, 0)
    }
  })

  // ── 2. user_roles ───────────────────────────────────────────────────────────
  await test('user_roles: no self-grant/revoke; chair cannot touch super_admin or chair; office denied', async () => {
    await expectDeny(() =>
      asUser(u.superAdmin, () =>
        client.query(`insert into public.user_roles (user_id, role_key) values ($1, 'prof')`, [
          u.superAdmin,
        ]),
      ),
    )
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(`insert into public.user_roles (user_id, role_key) values ($1, 'chair')`, [
          u.mtech,
        ]),
      ),
    )
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(`insert into public.user_roles (user_id, role_key) values ($1, 'office')`, [
          u.superAdmin,
        ]),
      ),
    )
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(`insert into public.user_roles (user_id, role_key) values ($1, 'mtech')`, [
          u.projStaff,
        ]),
      ),
    )

    // Chair CAN grant mtech/prof to non-super_admin
    const okGrant = await asUser(u.chair, () =>
      client.query(
        `insert into public.user_roles (user_id, role_key, granted_by) values ($1, 'phd', $2) returning id`,
        [u.mtech, u.chair],
      ),
    )
    assert.equal(okGrant.rowCount, 1)
  })

  // ── 3. advisor_assignments ──────────────────────────────────────────────────
  await test('advisor_assignments: office/chair/super_admin allowed; prof/phd/mtech denied', async () => {
    for (const actorId of [u.profAdvisor, u.phd, u.mtech, u.projStaff]) {
      await expectDeny(() =>
        asUser(actorId, () =>
          client.query(
            `insert into public.advisor_assignments (student_id, advisor_id, is_primary) values ($1, $2, false)`,
            [u.projStaff, u.profOther],
          ),
        ),
      )
    }

    const ok = await asUser(u.office, () =>
      client.query(
        `insert into public.advisor_assignments (student_id, advisor_id, is_primary, created_by)
         values ($1, $2, false, $3) returning id`,
        [u.projStaff, u.profOther, u.office],
      ),
    )
    assert.equal(ok.rowCount, 1)
  })

  // ── 4. invitations ──────────────────────────────────────────────────────────
  await test('invitations: role-scoped insert allow & deny matrix', async () => {
    // office: allowed non-super_admin, denied super_admin
    const offOk = await asUser(u.office, () =>
      client.query(
        `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
         values ('inv1@iitmandi.ac.in', 'mtech', 'hash-off-1', $1, now() + interval '7 days') returning id`,
        [u.office],
      ),
    )
    assert.equal(offOk.rowCount, 1)
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
           values ('inv2@iitmandi.ac.in', 'super_admin', 'hash-off-2', $1, now() + interval '7 days')`,
          [u.office],
        ),
      ),
    )

    // chair: denied chair & super_admin, allowed prof
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(
          `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
           values ('inv3@iitmandi.ac.in', 'chair', 'hash-ch-1', $1, now() + interval '7 days')`,
          [u.chair],
        ),
      ),
    )
    const chOk = await asUser(u.chair, () =>
      client.query(
        `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
         values ('inv4@iitmandi.ac.in', 'prof', 'hash-ch-2', $1, now() + interval '7 days') returning id`,
        [u.chair],
      ),
    )
    assert.equal(chOk.rowCount, 1)

    // prof: project_staff only
    const prOk = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
         values ('inv5@iitmandi.ac.in', 'project_staff', 'hash-pr-1', $1, now() + interval '7 days') returning id`,
        [u.profAdvisor],
      ),
    )
    assert.equal(prOk.rowCount, 1)
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
           values ('inv6@iitmandi.ac.in', 'mtech', 'hash-pr-2', $1, now() + interval '7 days')`,
          [u.profAdvisor],
        ),
      ),
    )

    // super_admin: super_admin allowed
    const saOk = await asUser(u.superAdmin, () =>
      client.query(
        `insert into public.invitations (email, role_key, token_hash, invited_by, expires_at)
         values ('inv7@iitmandi.ac.in', 'super_admin', 'hash-sa-1', $1, now() + interval '7 days') returning id`,
        [u.superAdmin],
      ),
    )
    assert.equal(saOk.rowCount, 1)
  })

  // ── 5. leave_requests, leave_approvals, leave_attachments, leave_delegations ─
  await test('leave_delegations: students & office denied; prof & chair allowed', async () => {
    for (const actorId of [u.phd, u.mtech, u.projStaff, u.office, u.onHold, u.blocked]) {
      await expectDeny(() =>
        asUser(actorId, () =>
          client.query(
            `insert into public.leave_delegations (delegator_id, delegate_id, created_by)
             values ($1, $2, $1)`,
            [actorId, u.profOther],
          ),
        ),
      )
    }

    const profDel = await asUser(u.profOther, () =>
      client.query(
        `insert into public.leave_delegations (delegator_id, delegate_id, created_by)
         values ($1, $2, $1) returning id`,
        [u.profOther, u.profAdvisor],
      ),
    )
    assert.equal(profDel.rowCount, 1)
  })

  await test('leave_requests: draft/submit, on_hold/alumni read-only, blocked/suspended denied all, chair cannot self-apply', async () => {
    // Seed an existing leave for onHold, blocked, suspended, alumni
    const { rows: holdLeave } = await client.query(
      `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, current_stage, raised_by, on_behalf_of)
       values ($1, 'personal', '2027-03-01', '2027-03-03', 'Existing hold record', 'approved', 0, $1, $1) returning id`,
      [u.onHold],
    )
    const { rows: blkLeave } = await client.query(
      `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, current_stage, raised_by, on_behalf_of)
       values ($1, 'personal', '2027-03-05', '2027-03-06', 'Existing blocked record', 'approved', 0, $1, $1) returning id`,
      [u.blocked],
    )
    const { rows: suspLeave } = await client.query(
      `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, current_stage, raised_by, on_behalf_of)
       values ($1, 'personal', '2027-03-08', '2027-03-09', 'Existing suspended record', 'approved', 0, $1, $1) returning id`,
      [u.suspended],
    )
    const { rows: alumLeave } = await client.query(
      `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, current_stage, raised_by, on_behalf_of)
       values ($1, 'personal', '2027-03-11', '2027-03-12', 'Existing alumni record', 'approved', 0, $1, $1) returning id`,
      [u.alumni],
    )

    // on_hold & alumni can read own, denied writes
    const holdRead = await asUser(u.onHold, () =>
      client.query(`select id from public.leave_requests where id = $1`, [holdLeave[0].id]),
    )
    assert.equal(holdRead.rowCount, 1)
    const alumRead = await asUser(u.alumni, () =>
      client.query(`select id from public.leave_requests where id = $1`, [alumLeave[0].id]),
    )
    assert.equal(alumRead.rowCount, 1)

    for (const roId of [u.onHold, u.alumni]) {
      await expectDeny(() =>
        asUser(roId, () =>
          client.query(
            `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
             values ($1, 'personal', '2027-04-01', '2027-04-02', 'Should fail write', 'draft', $1, $1)`,
            [roId],
          ),
        ),
      )
    }

    // blocked & suspended denied BOTH read and write
    assert.equal(
      (
        await asUser(u.blocked, () =>
          client.query(`select id from public.leave_requests where id = $1`, [blkLeave[0].id]),
        )
      ).rowCount,
      0,
    )
    assert.equal(
      (
        await asUser(u.suspended, () =>
          client.query(`select id from public.leave_requests where id = $1`, [suspLeave[0].id]),
        )
      ).rowCount,
      0,
    )
    await expectDeny(() =>
      asUser(u.blocked, () =>
        client.query(
          `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
           values ($1, 'personal', '2027-04-05', '2027-04-06', 'Blocked write', 'draft', $1, $1)`,
          [u.blocked],
        ),
      ),
    )

    // Chair cannot self-submit leave; mtech CAN
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(
          `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
           values ($1, 'casual', '2027-04-10', '2027-04-11', 'Chair self leave', 'draft', $1, $1)`,
          [u.chair],
        ),
      ),
    )

    const mtechDraft = await asUser(u.mtech, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', '2027-04-12', '2027-04-14', 'Personal visit home', 'draft', $1, $1) returning id`,
        [u.mtech],
      ),
    )
    assert.equal(mtechDraft.rowCount, 1)
  })

  await test('leave workflow guards: submit_leave/decide_leave only, advisor delegate allowed, no student-delegator, no self-approval, stage-1 cannot close', async () => {
    // MTech raises a draft and submits it through the 0058 RPC. A direct PATCH
    // from draft to advisor_review is refused by the database (deep-audit P0).
    const { rows: reqRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'Family ceremony', 'draft', $1, $1) returning id`,
        [u.mtech, seasonDate(0), seasonDate(3)],
      ),
    )
    const reqId = reqRows[0].id

    // Attachment allowed while draft
    const attOk = await asUser(u.mtech, () =>
      client.query(
        `insert into public.leave_attachments (request_id, storage_path, file_name, mime_type, size_bytes, sha256, uploaded_by)
         values ($1, $2, 'proof.pdf', 'application/pdf', 1200, 'sha-draft-1', $3) returning id`,
        [reqId, `${u.mtech}/${reqId}/proof.pdf`, u.mtech],
      ),
    )
    assert.equal(attOk.rowCount, 1)

    const submitted = await asUser(u.mtech, () =>
      client.query(`select public.submit_leave($1) as payload`, [reqId]),
    )
    assert.equal(submitted.rows[0].payload.status, 'advisor_review')
    assert.equal(Number(submitted.rows[0].payload.current_stage), 1)

    // Attachment insert denied once in advisor_review
    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.leave_attachments (request_id, storage_path, file_name, mime_type, size_bytes, sha256, uploaded_by)
           values ($1, $2, 'late.pdf', 'application/pdf', 1200, 'sha-late-1', $3)`,
          [reqId, `${u.mtech}/${reqId}/late.pdf`, u.mtech],
        ),
      ),
    )

    // Applicant cannot PATCH the workflow while in advisor_review (0058 guard;
    // withdrawal has its own RPC).
    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `update public.leave_requests set status = 'withdrawn', current_stage = 0, ends_on = $2 where id = $1`,
          [reqId, seasonDate(10)],
        ),
      ),
    )

    // Student-as-delegator (mtech -> phd) does NOT grant phd view or decide power
    const phdSee = await asUser(u.phd, () =>
      client.query(`select id from public.leave_requests where id = $1`, [reqId]),
    )
    assert.equal(phdSee.rowCount, 0)
    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(`select public.decide_leave($1, 'approve', 'Student delegate attempt')`, [
          reqId,
        ]),
      ),
    )

    // Real advisor delegate (profDelegate) CAN view and cannot jump to 'approved'
    const delSee = await asUser(u.profDelegate, () =>
      client.query(`select id from public.leave_requests where id = $1`, [reqId]),
    )
    assert.equal(delSee.rowCount, 1)

    await expectDeny(() =>
      asUser(u.profDelegate, () =>
        client.query(
          `update public.leave_requests set status = 'approved', current_stage = 2 where id = $1`,
          [reqId],
        ),
      ),
    )

    // Stage-1 approval by profDelegate -> chair_review, with the signed row
    // written by the RPC itself.
    const app1 = await asUser(u.profDelegate, () =>
      client.query(
        `select public.decide_leave($1, 'approve', 'Recommended by delegate') as payload`,
        [reqId],
      ),
    )
    assert.equal(app1.rows[0].payload.status, 'chair_review')
    assert.equal(Number(app1.rows[0].payload.current_stage), 2)

    // Chair approves stage 2
    const app2 = await asUser(u.chair, () =>
      client.query(`select public.decide_leave($1, 'approve', 'Sanctioned') as payload`, [reqId]),
    )
    assert.equal(app2.rows[0].payload.status, 'approved')

    // verify_approval_chain succeeds for mtech and advisor, fails for blocked
    const chainMtech = await asUser(u.mtech, () =>
      client.query(`select * from public.verify_approval_chain($1)`, [reqId]),
    )
    assert.equal(chainMtech.rows[0].ok, true)
    await expectDeny(() =>
      asUser(u.blocked, () => client.query(`select * from public.verify_approval_chain($1)`, [reqId])),
    )

    // Dual-role prof+office self-approval denied
    const { rows: dualReq } = await asUser(u.profDual, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'casual', $2, $3, 'Faculty conference travel', 'draft', $1, $1) returning id`,
        [u.profDual, seasonDate(300), seasonDate(301)],
      ),
    )
    await asUser(u.profDual, () =>
      client.query(`select public.submit_leave($1)`, [dualReq[0].id]),
    )
    await expectDeny(() =>
      asUser(u.profDual, () =>
        client.query(`select public.decide_leave($1, 'approve', 'Self approval attempt')`, [
          dualReq[0].id,
        ]),
      ),
    )

    // Other office staff CAN stage-1 verify profDual's leave & leave_applicant_is_faculty works for office
    const isFac = await asUser(u.office, () =>
      client.query(`select public.leave_applicant_is_faculty($1) as fac`, [u.profDual]),
    )
    assert.equal(isFac.rows[0].fac, true)
    const isMtechFac = await asUser(u.office, () =>
      client.query(`select public.leave_applicant_is_faculty($1) as fac`, [u.mtech]),
    )
    assert.equal(isMtechFac.rows[0].fac, false)

    const offApp = await asUser(u.office, () =>
      client.query(
        `select public.decide_leave($1, 'approve', 'Office verified for the chair') as payload`,
        [dualReq[0].id],
      ),
    )
    assert.equal(offApp.rows[0].payload.status, 'chair_review')

    // Office raise-back of an approved request is allowed through the RPC and
    // bumps the attempt so the stage-2 approval row does not collide (0030).
    const raiseBack = await asUser(u.office, () =>
      client.query(
        `select public.decide_leave($1, 'return', 'Approved in error; the dates must be corrected.') as payload`,
        [reqId],
      ),
    )
    assert.equal(raiseBack.rows[0].payload.status, 'returned')
    assert.equal(Number(raiseBack.rows[0].payload.attempt), 2)

    // A professor cannot use the office override: the row policy filters the
    // update, and the RPC has no authority on a returned request.
    await expectNoRows(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `update public.leave_requests set status = 'returned', current_stage = 0 where id = $1 returning id`,
          [reqId],
        ),
      ),
    )
    await expectDeny(
      () =>
        asUser(u.profAdvisor, () =>
          client.query(`select public.decide_leave($1, 'approve', 'Professor override attempt')`, [
            reqId,
          ]),
        ),
      ['P0001'],
    )
  })

  await test('returned leave can be corrected and resubmitted on the next attempt', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'Original family visit', 'draft', $1, $1) returning id`,
        [u.mtech, seasonDate(20), seasonDate(21)],
      ),
    )
    const resubmitId = rows[0].id

    await asUser(u.mtech, () =>
      client.query(`select public.submit_leave($1)`, [resubmitId]),
    )
    const returned = await asUser(u.profAdvisor, () =>
      client.query(
        `select public.decide_leave($1, 'return', 'Please correct the dates before resubmission.') as payload`,
        [resubmitId],
      ),
    )
    assert.equal(returned.rows[0].payload.status, 'returned')

    const corrected = await asUser(u.mtech, () =>
      client.query(
        `select public.submit_leave($1, $2::date, $3::date, 'Corrected family visit dates') as payload`,
        [resubmitId, seasonDate(22), seasonDate(23)],
      ),
    )
    assert.equal(corrected.rows[0].payload.status, 'advisor_review')
    assert.equal(Number(corrected.rows[0].payload.attempt), 2)

    const secondStage = await asUser(u.profAdvisor, () =>
      client.query(
        `select public.decide_leave($1, 'approve', 'Corrected dates are acceptable.') as payload`,
        [resubmitId],
      ),
    )
    assert.equal(secondStage.rows[0].payload.status, 'chair_review')
  })

  await test('leave: an applicant cannot PATCH a draft into advisor review', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'Direct patch attempt', 'draft', $1, $1) returning id`,
        [u.mtech, seasonDate(60), seasonDate(61)],
      ),
    )
    const draftId = rows[0].id

    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `update public.leave_requests set status = 'advisor_review', current_stage = 1 where id = $1 returning id`,
          [draftId],
        ),
      ),
    )

    const { rows: after } = await client.query(
      `select status, current_stage from public.leave_requests where id = $1`,
      [draftId],
    )
    assert.equal(after[0].status, 'draft')
    assert.equal(Number(after[0].current_stage), 0)
  })

  // ── 6. claims & claim_items ─────────────────────────────────────────────────
  await test('claims: advisor prof cannot approve; office/chair/super_admin can decide; total_amount protected; on_hold denied', async () => {
    const { rows: claimRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.claims (claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
         values ($1, 'Lab consumables bill', '2026-12-01', 'draft', $1, $1) returning id`,
        [u.mtech],
      ),
    )
    const claimId = claimRows[0].id

    await asUser(u.mtech, () =>
      client.query(
        `insert into public.claim_items (claim_id, description, amount) values ($1, 'Cryo vials', 1500)`,
        [claimId],
      ),
    )
    // Claim submission has no RPC (0055 gates decisions and corrections, not the
    // transition to `submitted`), so the claimant's own action-equivalent
    // UPDATE stays; everything below is the decision path.
    await asUser(u.mtech, () =>
      client.query(`update public.claims set status = 'submitted' where id = $1`, [claimId]),
    )

    // Claimant cannot alter total_amount
    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(`update public.claims set total_amount = 99999 where id = $1`, [claimId]),
      ),
    )

    // Advisor prof can read but CANNOT decide/update
    const advRead = await asUser(u.profAdvisor, () =>
      client.query(`select id from public.claims where id = $1`, [claimId]),
    )
    assert.equal(advRead.rowCount, 1)
    const advUpd = await asUser(u.profAdvisor, () =>
      client.query(`update public.claims set status = 'approved' where id = $1 returning id`, [
        claimId,
      ]),
    )
    assert.equal(advUpd.rowCount, 0)

    // Office & super_admin cannot submit self-claims, on_hold cannot insert
    for (const deniedClaimant of [u.office, u.superAdmin, u.chair, u.onHold]) {
      await expectDeny(() =>
        asUser(deniedClaimant, () =>
          client.query(
            `insert into public.claims (claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
             values ($1, 'Self bill denied', '2026-12-02', 'draft', $1, $1)`,
            [deniedClaimant],
          ),
        ),
      )
    }

    // Deep-audit P0: an approval with no `claim_approvals` row at the closing
    // stage is refused by the 0055 evidence trigger.
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `update public.claims set status = 'approved', decided_by = $2, decided_at = now() where id = $1`,
          [claimId, u.office],
        ),
      ),
    )

    // Office CAN decide mtech's claim once the trail row exists (the action
    // inserts the approval first, then closes the header).
    await asUser(u.office, () =>
      client.query(
        `insert into public.claim_approvals (claim_id, stage, approver_id, decision, comments)
         values ($1, 1, $2, 'approve', 'Consumables verified against the receipts')`,
        [claimId, u.office],
      ),
    )
    const offDecide = await asUser(u.office, () =>
      client.query(
        `update public.claims set status = 'approved', decided_by = $2, decided_at = now() where id = $1 returning id`,
        [claimId, u.office],
      ),
    )
    assert.equal(offDecide.rowCount, 1)
  })

  // Seat authority inside the claim and leave domains (0054 + 0055 + 0058).
  //
  // A seat-only office/chair must pass the guard and the RLS policies; a stale
  // global `office` grant must fail once a live seat exists for that org/role
  // (the 0045 bridge). The seat rows are created inside one savepoint and rolled
  // back afterwards: a live CQST office seat switches the bridge off for every
  // later test that still relies on the legacy global `office` role.
  await test('claims & leave: a seat-only office/chair is allowed; a stale global office is denied', async () => {
    const { rows: orgRows } = await client.query(
      `select id from public.org_units where code = 'CQST'`,
    )
    if (orgRows.length === 0) return
    const orgId = orgRows[0].id

    const sp = nextSp()
    await client.query(`savepoint ${sp}`)
    try {
      const seatOffice = await seedUser('rls-seat-office@local.test', 'RLS Seat Office', 'active', [])
      const seatChair = await seedUser('rls-seat-chair@local.test', 'RLS Seat Chair', 'active', [])
      const staleOffice = await seedUser('rls-stale-office@local.test', 'RLS Stale Office', 'active', [
        'office',
      ])

      for (const holder of [seatOffice, seatChair, staleOffice]) {
        await client.query(
          `insert into public.org_memberships (org_id, user_id, member_type, status, effective_from)
           values ($1, $2, 'faculty', 'active', current_date)`,
          [orgId, holder],
        )
      }

      await client.query(
        `insert into public.org_role_seats (org_id, role_key, holder_id, starts_on)
         values ($1, 'office', $2, current_date), ($1, 'chair', $3, current_date)`,
        [orgId, seatOffice, seatChair],
      )

      const { rows: claimRows } = await asUser(u.mtech, () =>
        client.query(
          `insert into public.claims (claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
           values ($1, 'Seat authority bill', '2026-12-03', 'submitted', $1, $1) returning id`,
          [u.mtech],
        ),
      )
      const seatClaimId = claimRows[0].id

      const seatOfficeUpdate = await asUser(seatOffice, () =>
        client.query(`update public.claims set purpose = 'seat office' where id = $1 returning id`, [
          seatClaimId,
        ]),
      )
      assert.equal(seatOfficeUpdate.rowCount, 1, 'a live office seat must update a claim')

      const seatChairUpdate = await asUser(seatChair, () =>
        client.query(`update public.claims set purpose = 'seat chair' where id = $1 returning id`, [
          seatClaimId,
        ]),
      )
      assert.equal(seatChairUpdate.rowCount, 1, 'a live chair seat must update a claim')

      const staleUpdate = await asUser(staleOffice, () =>
        client.query(`update public.claims set purpose = 'stale global' where id = $1 returning id`, [
          seatClaimId,
        ]),
      )
      assert.equal(
        staleUpdate.rowCount,
        0,
        'a global office grant must not survive a transferred seat',
      )

      // The decision itself: the seat holder records the trail row and closes
      // the claim; the evidence trigger requires exactly this row.
      const seatApproval = await asUser(seatOffice, () =>
        client.query(
          `insert into public.claim_approvals (claim_id, stage, approver_id, decision)
           values ($1, 1, $2, 'approve') returning id`,
          [seatClaimId, seatOffice],
        ),
      )
      assert.equal(seatApproval.rowCount, 1, 'a live office seat must record the approval')

      const seatApprove = await asUser(seatOffice, () =>
        client.query(
          `update public.claims
              set status = 'approved', decided_by = $2, decided_at = now()
            where id = $1 returning id`,
          [seatClaimId, seatOffice],
        ),
      )
      assert.equal(seatApprove.rowCount, 1, 'a live office seat must close the claim')

      // The stale global marker cannot record a decision once the seat exists.
      await expectDeny(() =>
        asUser(staleOffice, () =>
          client.query(
            `insert into public.claim_approvals (claim_id, stage, approver_id, decision)
             values ($1, 1, $2, 'approve')`,
            [seatClaimId, staleOffice],
          ),
        ),
      )

      // ── leave side of the same authority rule ────────────────────────────────
      const { rows: seatLeaveRows } = await asUser(u.mtech, () =>
        client.query(
          `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
           values ($1, 'personal', $2, $3, 'Seat authority leave', 'draft', $1, $1) returning id`,
          [u.mtech, seasonDate(40), seasonDate(41)],
        ),
      )
      const seatLeaveId = seatLeaveRows[0].id
      await asUser(u.mtech, () =>
        client.query(`select public.submit_leave($1)`, [seatLeaveId]),
      )

      const seatReturn = await asUser(seatOffice, () =>
        client.query(
          `select public.decide_leave($1, 'return', 'The reason needs more detail before this can proceed.') as payload`,
          [seatLeaveId],
        ),
      )
      assert.equal(
        seatReturn.rows[0].payload.status,
        'returned',
        'a live office seat may raise a leave request back',
      )

      await asUser(u.mtech, () =>
        client.query(
          `select public.submit_leave($1, $2::date, $3::date, 'Corrected seat authority leave')`,
          [seatLeaveId, seasonDate(44), seasonDate(45)],
        ),
      )

      await expectDeny(() =>
        asUser(staleOffice, () =>
          client.query(`select public.decide_leave($1, 'approve', 'Stale global office')`, [
            seatLeaveId,
          ]),
        ),
      )

      const seatChairLeave = await asUser(seatChair, () =>
        client.query(
          `select public.decide_leave($1, 'approve', 'Chair seat recommendation') as payload`,
          [seatLeaveId],
        ),
      )
      assert.equal(
        seatChairLeave.rows[0].payload.status,
        'chair_review',
        'a live chair seat may recommend a leave request',
      )
    } finally {
      await client.query(`rollback to savepoint ${sp}`)
      await client.query(`release savepoint ${sp}`)
    }
  })

  await test('claims: a proxy raiser cannot advance or decide; a bare approval is refused', async () => {
    // The office raises a guide-then-chair claim for a scholar it helps. A
    // `bill` (not `contingency`) keeps this independent of the yearly window.
    const { rows } = await asUser(u.office, () =>
      client.query(
        `insert into public.claims
           (claimant_id, raised_by, on_behalf_of, raised_by_note, title, incurred_on,
            route, stage, status, submitted_at)
         values ($1, $2, $1, 'Office raising on the scholar''s behalf', 'Proxy raised conference bill', current_date,
                 'guide_chair', 1, 'submitted', now())
         returning id`,
        [u.mtech, u.office],
      ),
    )
    const proxyClaimId = rows[0].id

    // 0055: the person who raised the claim on behalf of another cannot move
    // the route/stage/status. The stage change is denied twice: the restrictive
    // `claims_stage_one_relationship_only` policy filters the row (zero rows)
    // and the 0055 guard raises if a policy ever lets it through, so accept
    // either a denial or no affected rows.
    await expectDeniedOrNoRows(() =>
      asUser(u.office, () =>
        client.query(`update public.claims set stage = 2 where id = $1 returning id`, [
          proxyClaimId,
        ]),
      ),
    )

    // Nor can they close it directly. A stage-1 relationship claim is already
    // filtered by `claims_stage_one_relationship_only` (zero rows); if a policy
    // ever admits the row, the 0055 proxy guard raises. Accept either.
    await expectDeniedOrNoRows(() =>
      asUser(u.office, () =>
        client.query(
          `update public.claims set status = 'approved', decided_by = $2, decided_at = now() where id = $1`,
          [proxyClaimId, u.office],
        ),
      ),
    )

    // And a reviewer's bare approval is refused while no trail row exists. This
    // uses an office-route claim, where the chair/office is the lawful decider
    // and only the evidence trigger can refuse the write.
    const { rows: directRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.claims (claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
         values ($1, 'No-evidence office bill', current_date, 'submitted', $1, $1) returning id`,
        [u.mtech],
      ),
    )
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `update public.claims set status = 'approved', decided_by = $2, decided_at = now() where id = $1`,
          [directRows[0].id, u.office],
        ),
      ),
    )
  })

  // ── 7. hall_bookings, room_blocks, meetings, meeting_invitees ───────────────
  await test('hall_bookings & room_blocks: chair and office can decide; room_blocks stops overlapping booking', async () => {
    const { rows: hbRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
         values ($1, $2, 'Group seminar', '2027-06-10 10:00+05:30', '2027-06-10 12:00+05:30', 'requested') returning id`,
        [roomId, u.mtech],
      ),
    )
    const bookingId = hbRows[0].id

    // 0020: the chair may also decide a requested booking.
    const chairDecide = await asUser(u.chair, () =>
      client.query(
        `update public.hall_bookings set status = 'confirmed', decided_by = $2 where id = $1 returning id`,
        [bookingId, u.chair],
      ),
    )
    assert.equal(chairDecide.rowCount, 1)

    // Office CAN confirm
    const offDecide = await asUser(u.office, () =>
      client.query(
        `update public.hall_bookings set status = 'confirmed', decided_by = $2 where id = $1 returning id`,
        [bookingId, u.office],
      ),
    )
    assert.equal(offDecide.rowCount, 1)

    // room_blocks blocks overlapping booking
    await asUser(u.office, () =>
      client.query(
        `insert into public.room_blocks (room_id, starts_at, ends_at, reason, created_by)
         values ($1, '2027-06-11 09:00+05:30', '2027-06-11 13:00+05:30', 'Maintenance', $2)`,
        [roomId, u.office],
      ),
    )
    await expectDeny(
      () =>
        asUser(u.phd, () =>
          client.query(
            `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
             values ($1, $2, 'Blocked slot attempt', '2027-06-11 10:00+05:30', '2027-06-11 11:00+05:30', 'requested')`,
            [roomId, u.phd],
          ),
        ),
      ['23P01'],
    )
  })

  await test('meetings & meeting_invitees: read scoped to caller/invitee/staff; RSVP requires scheduled + active', async () => {
    const { rows: mtgRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meetings (title, starts_at, ends_at, status, called_by)
         values ('MTech Progress Review', '2027-06-15 15:00+05:30', '2027-06-15 16:00+05:30', 'scheduled', $1) returning id`,
        [u.profAdvisor],
      ),
    )
    const mtgId = mtgRows[0].id

    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meeting_invitees (meeting_id, user_id) values ($1, $2), ($1, $3)`,
        [mtgId, u.mtech, u.onHold],
      ),
    )

    // mtech (invitee) and office see meeting; unrelated phd sees 0 rows
    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.meetings where id = $1`, [mtgId]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.office, () => client.query(`select id from public.meetings where id = $1`, [mtgId]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.meetings where id = $1`, [mtgId]))).rowCount,
      0,
    )

    // active mtech can RSVP; on_hold invitee cannot
    const rsvpOk = await asUser(u.mtech, () =>
      client.query(
        `update public.meeting_invitees set response = 'accepted' where meeting_id = $1 and user_id = $2 returning id`,
        [mtgId, u.mtech],
      ),
    )
    assert.equal(rsvpOk.rowCount, 1)

    const rsvpHold = await asUser(u.onHold, () =>
      client.query(
        `update public.meeting_invitees set response = 'accepted' where meeting_id = $1 and user_id = $2 returning id`,
        [mtgId, u.onHold],
      ),
    )
    assert.equal(rsvpHold.rowCount, 0)
  })

  await test('0059: a professor cannot self-confirm; a meeting hold follows real authority', async () => {
    // A professor may request a hold, but may not insert a confirmed one.
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status, decided_by)
           values ($1, $2, 'Prof self-confirm', '2027-07-01 10:00+05:30', '2027-07-01 11:00+05:30', 'confirmed', $2)`,
          [roomId, u.profAdvisor],
        ),
      ),
    )

    // The meeting RPC writes the hold the caller is actually allowed to hold.
    const { rows: profMeeting } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Prof room meeting', null,
           '2027-07-02 10:00+05:30', '2027-07-02 11:00+05:30',
           $1, null, array[]::uuid[]) as payload`,
        [roomId],
      ),
    )
    assert.equal(profMeeting[0].payload.room_hold_status, 'requested')

    const { rows: profHold } = await client.query(
      `select status from public.hall_bookings where id = $1`,
      [profMeeting[0].payload.room_booking_id],
    )
    assert.equal(profHold[0].status, 'requested')

    const { rows: officeMeeting } = await asUser(u.office, () =>
      client.query(
        `select app.create_meeting('Office room meeting', null,
           '2027-07-03 10:00+05:30', '2027-07-03 11:00+05:30',
           $1, null, array[]::uuid[]) as payload`,
        [roomId],
      ),
    )
    assert.equal(officeMeeting[0].payload.room_hold_status, 'confirmed')
  })

  await test('0059: a hold backing a scheduled meeting cannot be cancelled out from under it', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Hold guard meeting', null,
           '2027-07-05 10:00+05:30', '2027-07-05 11:00+05:30',
           $1, null, array[]::uuid[]) as payload`,
        [roomId],
      ),
    )
    const payload = rows[0].payload

    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(`update public.hall_bookings set status = 'cancelled' where id = $1`, [
            payload.room_booking_id,
          ]),
        ),
      ['23P01'],
    )

    // Cancelling the meeting releases the hold in the same transaction.
    await asUser(u.profAdvisor, () =>
      client.query(`select app.cancel_meeting($1)`, [payload.id]),
    )

    const { rows: hold } = await client.query(
      `select status from public.hall_bookings where id = $1`,
      [payload.room_booking_id],
    )
    assert.equal(hold[0].status, 'cancelled')
  })

  await test('0059: the hall directory hides another member detail and dead rows', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
         values ($1, $2, 'Thesis chapter review', '2027-07-08 10:00+05:30', '2027-07-08 11:00+05:30', 'requested')
         returning id`,
        [roomId, u.mtech],
      ),
    )
    const otherBookingId = rows[0].id

    const { rows: asPeer } = await asUser(u.phd, () =>
      client.query(
        `select title, ref from public.hall_booking_directory where id = $1`,
        [otherBookingId],
      ),
    )
    assert.equal(asPeer.length, 1)
    assert.equal(asPeer[0].title, 'Booked')
    assert.equal(asPeer[0].ref, null)

    const { rows: asOffice } = await asUser(u.office, () =>
      client.query(
        `select title from public.hall_booking_directory where id = $1`,
        [otherBookingId],
      ),
    )
    assert.equal(asOffice[0].title, 'Thesis chapter review')

    await client.query(`update public.hall_bookings set status = 'rejected' where id = $1`, [
      otherBookingId,
    ])
    const { rows: after } = await asUser(u.phd, () =>
      client.query(`select id from public.hall_booking_directory where id = $1`, [
        otherBookingId,
      ]),
    )
    assert.equal(after.length, 0)
  })

  await test('0059: a requester may cancel their own confirmed booking before the lead time', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
         values ($1, $2, 'Own confirmed hold', '2027-08-01 10:00+05:30', '2027-08-01 11:00+05:30', 'requested')
         returning id`,
        [roomId, u.mtech],
      ),
    )
    const ownId = rows[0].id

    await asUser(u.office, () =>
      client.query(
        `update public.hall_bookings set status = 'confirmed', decided_by = $2 where id = $1`,
        [ownId, u.office],
      ),
    )

    const cancelled = await asUser(u.mtech, () =>
      client.query(`update public.hall_bookings set status = 'cancelled' where id = $1`, [
        ownId,
      ]),
    )
    assert.equal(cancelled.rowCount, 1)
  })

  await test('0059: minutes are refused for a meeting that has not happened', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meetings (title, starts_at, ends_at, status, called_by)
         values ('Future minutes meeting', now() + interval '30 days', now() + interval '30 days' + interval '1 hour', 'scheduled', $1)
         returning id`,
        [u.profAdvisor],
      ),
    )
    const futureMeetingId = rows[0].id

    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meeting_invitees (meeting_id, user_id) values ($1, $2)`,
        [futureMeetingId, u.mtech],
      ),
    )

    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.meeting_minutes (meeting_id, submitted_by, summary)
           values ($1, $2, 'Minutes filed before the meeting happened.')`,
          [futureMeetingId, u.mtech],
        ),
      ),
    )
  })

  await test('0059: minutes are refused for a cancelled meeting', async () => {
    // A meeting that is over but was cancelled has nothing to minute.
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Cancelled minutes meeting', null,
           now() - interval '2 days', now() - interval '2 days' + interval '1 hour',
           null, null, array[$1]::uuid[]) as payload`,
        [u.mtech],
      ),
    )
    const meetingId = rows[0].payload.id

    await asUser(u.profAdvisor, () =>
      client.query(`select app.cancel_meeting($1)`, [meetingId]),
    )

    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.meeting_minutes (meeting_id, submitted_by, summary)
           values ($1, $2, 'Minutes filed for a session that was cancelled.')`,
          [meetingId, u.mtech],
        ),
      ),
    )
  })

  await test('0063: a meeting can be rescheduled and have its guest list changed in one call', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Editable meeting', 'Agenda',
           '2027-09-01 10:00+05:30', '2027-09-01 11:00+05:30',
           $1, null, array[$2]::uuid[]) as payload`,
        [roomId, u.phd],
      ),
    )
    const payload = rows[0].payload

    const { rows: updated } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.update_meeting($1, 'Editable meeting v2', 'Agenda v2',
           '2027-09-01 12:00+05:30', '2027-09-01 13:00+05:30',
           $2, null, array[$3]::uuid[]) as payload`,
        [payload.id, roomId, u.mtech],
      ),
    )
    const after = updated[0].payload

    // Same room keeps the same hold, and a professor's hold stays a request.
    assert.equal(after.room_booking_id, payload.room_booking_id)
    assert.equal(after.room_hold_status, 'requested')
    assert.deepEqual(after.added, [u.mtech])
    assert.deepEqual(after.removed, [u.phd])

    const { rows: holdRows } = await client.query(
      `select status, starts_at, title from public.hall_bookings where id = $1`,
      [payload.room_booking_id],
    )
    assert.equal(holdRows[0].status, 'requested')
    assert.equal(holdRows[0].title, 'Editable meeting v2')
    assert.equal(
      new Date(holdRows[0].starts_at).toISOString(),
      new Date('2027-09-01T12:00:00+05:30').toISOString(),
    )

    const { rows: meetingRows } = await client.query(
      `select title, agenda, room_booking_id from public.meetings where id = $1`,
      [payload.id],
    )
    assert.equal(meetingRows[0].title, 'Editable meeting v2')
    assert.equal(meetingRows[0].agenda, 'Agenda v2')
    assert.equal(meetingRows[0].room_booking_id, payload.room_booking_id)

    // A stranger cannot rewrite someone else's meeting.
    await expectDeny(
      () =>
        asUser(u.phd, () =>
          client.query(
            `select app.update_meeting($1, 'Hijacked', null,
               '2027-09-02 10:00+05:30', '2027-09-02 11:00+05:30',
               null, null, array[]::uuid[])`,
            [payload.id],
          ),
        ),
      ['42501'],
    )

    // Once cancelled there is nothing left to edit.
    await asUser(u.profAdvisor, () =>
      client.query(`select app.cancel_meeting($1)`, [payload.id]),
    )
    await expectDeny(
      () =>
        asUser(u.profAdvisor, () =>
          client.query(
            `select app.update_meeting($1, 'Too late', null,
               '2027-09-03 10:00+05:30', '2027-09-03 11:00+05:30',
               null, null, array[]::uuid[])`,
            [payload.id],
          ),
        ),
      ['22023'],
    )
  })

  await test('0063: a meeting edit cannot take a room that is already held', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Roomless meeting', null,
           '2027-09-05 10:00+05:30', '2027-09-05 11:00+05:30',
           null, null, array[]::uuid[]) as payload`,
      ),
    )
    const meetingId = rows[0].payload.id

    await asUser(u.office, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status, decided_by)
         values ($1, $2, 'Confirmed slot', '2027-09-05 15:00+05:30', '2027-09-05 16:00+05:30', 'confirmed', $2)`,
        [roomId, u.office],
      ),
    )

    await expectDeny(
      () =>
        asUser(u.profAdvisor, () =>
          client.query(
            `select app.update_meeting($1, 'Clashing meeting', null,
               '2027-09-05 15:00+05:30', '2027-09-05 16:00+05:30',
               $2, null, array[]::uuid[])`,
            [meetingId, roomId],
          ),
        ),
      ['23P01'],
    )

    const { rows: unchanged } = await client.query(
      `select room_id, room_booking_id from public.meetings where id = $1`,
      [meetingId],
    )
    assert.equal(unchanged[0].room_id, null)
    assert.equal(unchanged[0].room_booking_id, null)
  })

  await test('0063: a meeting that has ended can be completed with its hold; a future one cannot', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Past meeting', null,
           now() - interval '2 hours', now() - interval '1 hour',
           $1, null, array[]::uuid[]) as payload`,
        [roomId],
      ),
    )
    const payload = rows[0].payload

    const { rows: done } = await asUser(u.profAdvisor, () =>
      client.query(`select app.complete_meeting($1) as payload`, [payload.id]),
    )
    assert.equal(done[0].payload.hold_completed, 1)

    const { rows: meetingRows } = await client.query(
      `select status from public.meetings where id = $1`,
      [payload.id],
    )
    assert.equal(meetingRows[0].status, 'completed')

    const { rows: holdRows } = await client.query(
      `select status from public.hall_bookings where id = $1`,
      [payload.room_booking_id],
    )
    assert.equal(holdRows[0].status, 'completed')

    const { rows: future } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Future meeting', null,
           now() + interval '2 days', now() + interval '2 days' + interval '1 hour',
           null, null, array[]::uuid[]) as payload`,
      ),
    )
    await expectDeny(
      () =>
        asUser(u.profAdvisor, () =>
          client.query(`select app.complete_meeting($1)`, [future[0].payload.id]),
        ),
      ['22023'],
    )
  })

  await test('0063: a past confirmed booking can be completed by its owner or the office only', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
         values ($1, $2, 'Past held slot', now() - interval '3 hours', now() - interval '2 hours', 'requested')
         returning id`,
        [roomId, u.mtech],
      ),
    )
    const bookingId = rows[0].id

    await asUser(u.office, () =>
      client.query(
        `update public.hall_bookings set status = 'confirmed', decided_by = $2 where id = $1`,
        [bookingId, u.office],
      ),
    )

    // An unrelated scholar cannot close someone else's record.
    await expectDeny(
      () =>
        asUser(u.phd, () =>
          client.query(`select app.complete_booking($1)`, [bookingId]),
        ),
      ['42501'],
    )

    await asUser(u.office, () =>
      client.query(`select app.complete_booking($1)`, [bookingId]),
    )

    const { rows: after } = await client.query(
      `select status from public.hall_bookings where id = $1`,
      [bookingId],
    )
    assert.equal(after[0].status, 'completed')
  })

  await test('0063: minutes stay fileable and correctable after the meeting is completed', async () => {
    const { rows } = await asUser(u.profAdvisor, () =>
      client.query(
        `select app.create_meeting('Completed minutes meeting', null,
           now() - interval '3 hours', now() - interval '2 hours',
           null, null, array[$1]::uuid[]) as payload`,
        [u.mtech],
      ),
    )
    const meetingId = rows[0].payload.id

    await asUser(u.profAdvisor, () =>
      client.query(`select app.complete_meeting($1)`, [meetingId]),
    )

    const { rows: first } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.meeting_minutes (meeting_id, submitted_by, summary, version)
         values ($1, $2, 'First draft of the minutes.', 1) returning id`,
        [meetingId, u.mtech],
      ),
    )

    // The author may fix their own pending draft in place.
    const fixed = await asUser(u.mtech, () =>
      client.query(
        `update public.meeting_minutes set summary = 'Corrected first draft.' where id = $1 returning id`,
        [first[0].id],
      ),
    )
    assert.equal(fixed.rowCount, 1)

    // A convener correction is a new version that names the row it replaces.
    const { rows: second } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meeting_minutes (meeting_id, submitted_by, summary, version, revises_id)
         values ($1, $2, 'Convener correction of the minutes.', 2, $3) returning id, version, revises_id`,
        [meetingId, u.profAdvisor, first[0].id],
      ),
    )
    assert.equal(second[0].version, 2)
    assert.equal(second[0].revises_id, first[0].id)

    // The unique (meeting_id, version) guard still refuses a duplicate version.
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.meeting_minutes (meeting_id, submitted_by, summary, version)
           values ($1, $2, 'Duplicate version of the minutes.', 2)`,
          [meetingId, u.profAdvisor],
        ),
      ),
      ['23505'],
    )
  })

  await test('0059: rooms are administered by the office only', async () => {
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(`insert into public.rooms (name, capacity) values ('RLS 0059 Room', 10)`),
      ),
    )

    const { rowCount } = await asUser(u.office, () =>
      client.query(`insert into public.rooms (name, capacity) values ('RLS 0059 Room', 10)`),
    )
    assert.equal(rowCount, 1)

    await client.query(`delete from public.rooms where name = 'RLS 0059 Room'`)
  })

  // ── 8. announcements & announcement_targets ─────────────────────────────────
  await test('announcements: prof may broadcast non-pinned, pinned denied; role-targeted notice hidden from non-target roles', async () => {
    const { rowCount: profBroadcast } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.announcements (title, body_md, audience, pinned, status, created_by)
         values ('Prof broadcast', 'Allowed now', 'all', false, 'published', $1)`,
        [u.profAdvisor],
      ),
    )
    assert.equal(profBroadcast, 1)
    await client.query(`delete from public.announcements where title = 'Prof broadcast'`)
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.announcements (title, body_md, audience, pinned, status, created_by)
           values ('Prof pinned', 'Should fail', 'role', true, 'published', $1)`,
          [u.profAdvisor],
        ),
      ),
    )

    // prof creates role-targeted notice for mtech only
    const { rows: annRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.announcements (title, body_md, audience, pinned, status, published_at, created_by)
         values ('MTech Thesis Deadline', 'Submit draft by Friday.', 'role', false, 'published', now(), $1) returning id`,
        [u.profAdvisor],
      ),
    )
    const annId = annRows[0].id
    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.announcement_targets (announcement_id, target_type, target_value)
         values ($1, 'role', 'mtech')`,
        [annId],
      ),
    )

    // Visible to mtech, hidden from phd and project_staff
    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.announcements where id = $1`, [annId]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.announcements where id = $1`, [annId]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.projStaff, () => client.query(`select id from public.announcements where id = $1`, [annId]))).rowCount,
      0,
    )
  })

  // ── 9. projects & project_members ───────────────────────────────────────────
  await test('projects & project_members: co_pi allowed to approve; office denied approving project_members', async () => {
    // co_pi (profOther) adds pending member & approves
    const { rows: pmRows } = await asUser(u.office, () =>
      client.query(
        `insert into public.project_members (project_id, user_id, member_role, status)
         values ($1, $2, 'jrf', 'pending') returning id`,
        [projectId, u.projStaff],
      ),
    )
    assert.equal(pmRows.length, 1)

    // office CANNOT insert status='active' directly or update to 'active'
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `insert into public.project_members (project_id, user_id, member_role, status)
           values ($1, $2, 'staff', 'active')`,
          [projectId, u.mtech],
        ),
      ),
    )
    const offApprove = await asUser(u.office, () =>
      client.query(
        `update public.project_members set status = 'active' where id = $1 returning id`,
        [pmRows[0].id],
      ),
    )
    assert.equal(offApprove.rowCount, 0)

    // co_pi CAN approve
    const coPiApprove = await asUser(u.profOther, () =>
      client.query(
        `update public.project_members set status = 'active', approved_by = $2, approved_at = now() where id = $1 returning id`,
        [pmRows[0].id, u.profOther],
      ),
    )
    assert.equal(coPiApprove.rowCount, 1)
  })

  // ── 10. storage.objects ─────────────────────────────────────────────────────
  await test('storage.objects: documents_read delegate & malformed-key safe; records_read advisor allowed; blocked denied', async () => {
    const docName = `${u.mtech}/req1/med-cert.pdf`
    const badName = `not-a-uuid/bad.pdf`
    const recName = `${u.mtech}/CQST-LV-2026-0001/decision.pdf`

    await asUser(u.mtech, () =>
      client.query(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [
        docName,
      ]),
    )
    await client.query(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [
      badName,
    ])
    await client.query(`insert into storage.objects (bucket_id, name) values ('records', $1)`, [
      recName,
    ])

    // Advisor delegate can read mtech's document; malformed key doesn't throw 22P02
    const delRead = await asUser(u.profDelegate, () =>
      client.query(
        `select name from storage.objects where bucket_id = 'documents' and name in ($1, $2)`,
        [docName, badName],
      ),
    )
    assert.deepEqual(
      delRead.rows.map((r) => r.name),
      [docName],
    )

    // Advisor can read mtech's record; unrelated phd cannot; blocked cannot
    assert.equal(
      (
        await asUser(u.profAdvisor, () =>
          client.query(`select name from storage.objects where bucket_id = 'records' and name = $1`, [
            recName,
          ]),
        )
      ).rowCount,
      1,
    )
    assert.equal(
      (
        await asUser(u.phd, () =>
          client.query(`select name from storage.objects where bucket_id = 'records' and name = $1`, [
            recName,
          ]),
        )
      ).rowCount,
      0,
    )
    assert.equal(
      (
        await asUser(u.blocked, () =>
          client.query(`select name from storage.objects where bucket_id = 'documents' and name = $1`, [
            docName,
          ]),
        )
      ).rowCount,
      0,
    )
  })

  // ── 10b. Centre operations: calendar, tasks, tickets, resources, compute ───
  await test('academic calendar: office writes, professor denied, members read', async () => {
    const { rows } = await asUser(u.office, () =>
      client.query(
        `insert into public.academic_calendar_items (item_type, title, starts_on, ends_on, created_by)
         values ('holiday', 'RLS Institute Holiday', '2027-08-15', '2027-08-15', $1) returning id`,
        [u.office],
      ),
    )
    const itemId = rows[0].id

    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.academic_calendar_items (item_type, title, starts_on, ends_on, created_by)
           values ('holiday', 'Prof holiday attempt', '2027-08-16', '2027-08-16', $1)`,
          [u.profAdvisor],
        ),
      ),
    )

    const seen = await asUser(u.mtech, () =>
      client.query(`select id from public.academic_calendar_items where id = $1`, [itemId]),
    )
    assert.equal(seen.rowCount, 1)
  })

  await test('workspace tasks: office assigns, group member reads, outsider denied', async () => {
    const { rows } = await asUser(u.office, () =>
      client.query(
        `insert into public.workspace_tasks (title, category, status, priority, group_id, assigned_to, due_at, created_by)
         values ('RLS group reading', 'reading', 'todo', 'normal', $1, $2, now() + interval '7 days', $3) returning id`,
        [groupId, u.mtech, u.office],
      ),
    )
    const taskId = rows[0].id

    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.workspace_tasks where id = $1`, [taskId]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.workspace_tasks where id = $1`, [taskId]))).rowCount,
      0,
    )

    const outsiderUpdate = await asUser(u.phd, () =>
      client.query(`update public.workspace_tasks set status = 'done' where id = $1 returning id`, [taskId]),
    )
    assert.equal(outsiderUpdate.rowCount, 0)

    const assigneeUpdate = await asUser(u.mtech, () =>
      client.query(`update public.workspace_tasks set status = 'in_progress' where id = $1 returning id`, [taskId]),
    )
    assert.equal(assigneeUpdate.rowCount, 1)
  })

  await test('tickets: creator sees own, outsider denied, office sees all, internal notes hidden', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.tickets (category, priority, subject, description, created_by)
         values ('complaint', 'normal', 'Lab AC not working', 'The lab AC has been off since Monday morning.', $1) returning id`,
        [u.mtech],
      ),
    )
    const ticketId = rows[0].id

    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.tickets where id = $1`, [ticketId]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.office, () => client.query(`select id from public.tickets where id = $1`, [ticketId]))).rowCount,
      1,
    )

    await asUser(u.office, () =>
      client.query(
        `insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
         values ($1, $2, 'Facilities have been asked to inspect.', true)`,
        [ticketId, u.office],
      ),
    )
    await asUser(u.office, () =>
      client.query(
        `insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
         values ($1, $2, 'We are looking into this.', false)`,
        [ticketId, u.office],
      ),
    )

    const hidden = await asUser(u.mtech, () =>
      client.query(
        `select id from public.ticket_comments where ticket_id = $1 and is_internal = true`,
        [ticketId],
      ),
    )
    assert.equal(hidden.rowCount, 0)
    const visible = await asUser(u.mtech, () =>
      client.query(
        `select id from public.ticket_comments where ticket_id = $1 and is_internal = false`,
        [ticketId],
      ),
    )
    assert.equal(visible.rowCount, 1)
  })

  await test('resources: role scoping, request denied to non-role, manager decides', async () => {
    const { rows } = await asUser(u.resourcesManager, () =>
      client.query(
        `insert into public.resources (code, name, category, access_scope, allowed_roles, created_by)
         values ('RLS-GPU-01', 'RLS GPU Workstation', 'server', 'role_based', array['project_staff'], $1) returning id`,
        [u.resourcesManager],
      ),
    )
    const resourceId = rows[0].id

    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.resources where id = $1`, [resourceId]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.projStaff, () => client.query(`select id from public.resources where id = $1`, [resourceId]))).rowCount,
      1,
    )

    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.resource_requests (resource_id, requester_id, purpose, starts_at, ends_at)
           values ($1, $2, 'Nightly training run', now() + interval '1 day', now() + interval '2 days')`,
          [resourceId, u.mtech],
        ),
      ),
    )

    const { rows: reqRows } = await asUser(u.projStaff, () =>
      client.query(
        `insert into public.resource_requests (resource_id, requester_id, purpose, starts_at, ends_at)
         values ($1, $2, 'Nightly training run', now() + interval '1 day', now() + interval '2 days') returning id`,
        [resourceId, u.projStaff],
      ),
    )
    const requestId = reqRows[0].id

    const approved = await asUser(u.resourcesManager, () =>
      client.query(
        `update public.resource_requests set status = 'approved', decided_by = $2, decided_at = now()
         where id = $1 returning id`,
        [requestId, u.resourcesManager],
      ),
    )
    assert.equal(approved.rowCount, 1)
  })

  await test('compute jobs: submitter and manager read, outsider denied, manager schedules', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.compute_jobs (submitted_by, title, command_summary, cpu_cores, gpu_count, memory_gb, estimated_hours)
         values ($1, 'RLS training job', 'python train.py --epochs 10', 8, 0, 16, 2) returning id`,
        [u.mtech],
      ),
    )
    const jobId = rows[0].id

    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.compute_jobs where id = $1`, [jobId]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.resourcesManager, () => client.query(`select id from public.compute_jobs where id = $1`, [jobId]))).rowCount,
      1,
    )

    const cancelled = await asUser(u.mtech, () =>
      client.query(`update public.compute_jobs set status = 'cancelled' where id = $1 returning id`, [jobId]),
    )
    assert.equal(cancelled.rowCount, 1)
  })

  await test('booking invites: requester may invite, unrelated student denied, QR token issued', async () => {
    const { rows: bookingRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.hall_bookings (room_id, requested_by, title, starts_at, ends_at, status)
         values ($1, $2, 'RLS invite booking', '2027-09-01 10:00+05:30', '2027-09-01 11:00+05:30', 'requested') returning id`,
        [roomId, u.mtech],
      ),
    )
    const inviteBookingId = bookingRows[0].id

    const { rows: inviteRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.booking_invites (booking_id, guest_name, guest_email, invite_role, invited_by)
         values ($1, 'External Guest', 'guest@example.com', 'outsider', $2) returning id, qr_token`,
        [inviteBookingId, u.mtech],
      ),
    )
    assert.equal(inviteRows.length, 1)
    assert.match(inviteRows[0].qr_token, /^[0-9a-f]{32}$/)

    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.booking_invites (booking_id, guest_name, guest_email, invited_by)
           values ($1, 'Intruder', 'intruder@example.com', $2)`,
          [inviteBookingId, u.phd],
        ),
      ),
    )
  })

  await test('meeting minutes: invitee submits, outsider denied, convener approves', async () => {
    const { rows: mtgRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.meetings (title, starts_at, ends_at, status, called_by)
         values ('RLS minutes meeting', now() - interval '2 hours', now() - interval '1 hour', 'scheduled', $1) returning id`,
        [u.profAdvisor],
      ),
    )
    const minutesMeetingId = mtgRows[0].id
    await asUser(u.profAdvisor, () =>
      client.query(`insert into public.meeting_invitees (meeting_id, user_id) values ($1, $2)`, [
        minutesMeetingId,
        u.mtech,
      ]),
    )

    const { rows: minutesRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.meeting_minutes (meeting_id, submitted_by, summary, decisions, action_items)
         values ($1, $2, 'Discussed the semester plan and lab allocation.', 'Allocate GPU slot 2 to MTech.', 'Share notes by Friday.')
         returning id`,
        [minutesMeetingId, u.mtech],
      ),
    )
    const minutesId = minutesRows[0].id

    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.meeting_minutes (meeting_id, submitted_by, summary)
           values ($1, $2, 'Outsider minutes that should not be accepted.')`,
          [minutesMeetingId, u.phd],
        ),
      ),
    )

    const approved = await asUser(u.profAdvisor, () =>
      client.query(
        `update public.meeting_minutes set status = 'approved', approved_by = $2, approved_at = now()
         where id = $1 returning id`,
        [minutesId, u.profAdvisor],
      ),
    )
    assert.equal(approved.rowCount, 1)
  })

  await test('chat: DMs are private, a team channel is open to its team, a private channel is not', async () => {
    // A public team with its creator as owner (the §3 matrix's "creator inserts
    // own owner row"), a standard channel and a private channel.
    const { rows: teamRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_teams (name, description, visibility, created_by)
         values ('RLS Team', 'RLS fixture team', 'public', $1) returning id`,
        [u.profAdvisor],
      ),
    )
    const teamId = teamRows[0].id

    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_team_members (team_id, user_id, role) values ($1, $2, 'owner')`,
        [teamId, u.profAdvisor],
      ),
    )
    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_team_members (team_id, user_id, role) values ($1, $2, 'member')`,
        [teamId, u.mtech],
      ),
    )

    const { rows: standardRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_channels (team_id, kind, name, created_by)
         values ($1, 'standard', 'RLS standard channel', $2) returning id`,
        [teamId, u.profAdvisor],
      ),
    )
    const standardId = standardRows[0].id

    // The creator trigger made profAdvisor the channel owner; a team member
    // reads a standard channel, and a public team opens it to the whole org.
    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.chat_channels where id = $1`, [standardId]),
        )
      ).rowCount,
      1,
      'a team member must read a standard channel',
    )
    assert.equal(
      (
        await asUser(u.phd, () =>
          client.query(`select id from public.chat_channels where id = $1`, [standardId]),
        )
      ).rowCount,
      1,
      'a public team standard channel is visible to an org member',
    )

    const posted = await asUser(u.mtech, () =>
      client.query(
        `insert into public.chat_messages (channel_id, sender_id, body)
         values ($1, $2, 'Member message') returning id`,
        [standardId, u.mtech],
      ),
    )
    assert.equal(posted.rowCount, 1)

    // A private channel in the same team: being a team member is not enough.
    const { rows: privateRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_channels (team_id, kind, name, created_by)
         values ($1, 'private', 'RLS private channel', $2) returning id`,
        [teamId, u.profAdvisor],
      ),
    )
    const privateId = privateRows[0].id

    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.chat_channels where id = $1`, [privateId]),
        )
      ).rowCount,
      0,
      'a private channel must stay hidden from a team member who is not in it',
    )
    assert.equal(
      (
        await asUser(u.office, () =>
          client.query(`select id from public.chat_channels where id = $1`, [privateId]),
        )
      ).rowCount,
      0,
      'the office seat gets no blanket access to a private conversation',
    )
    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body)
           values ($1, $2, 'Intruder message')`,
          [privateId, u.phd],
        ),
      ),
    )

    // A DM has no team and no owner; its creator adds the other participant and
    // a third party is shut out.
    const { rows: dmRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.chat_channels (kind, created_by) values ('dm', $1) returning id`,
        [u.profAdvisor],
      ),
    )
    const dmId = dmRows[0].id
    await asUser(u.profAdvisor, () =>
      client.query(`insert into public.chat_channel_members (channel_id, user_id) values ($1, $2)`, [
        dmId,
        u.mtech,
      ]),
    )
    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.chat_channels where id = $1`, [dmId]),
        )
      ).rowCount,
      1,
      'the invited participant reads the DM',
    )
    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body)
           values ($1, $2, 'DM intruder')`,
          [dmId, u.phd],
        ),
      ),
    )

    const { rows: dmRole } = await asUser(u.profAdvisor, () =>
      client.query(
        `select role from public.chat_channel_members where channel_id = $1 and user_id = $2`,
        [dmId, u.profAdvisor],
      ),
    )
    assert.equal(dmRole[0].role, 'member', 'a DM has no owner')
  })

  await test('public events: only chair/office/super_admin may publish a public event', async () => {
    const { rows } = await asUser(u.chair, () =>
      client.query(
        `insert into public.events (slug, title, kind, audience, status, starts_at, created_by)
         values ('rls-public-seminar', 'RLS Public Seminar', 'seminar', 'public', 'published', '2027-10-01 10:00+05:30', $1)
         returning id`,
        [u.chair],
      ),
    )
    assert.equal(rows.length, 1)

    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `insert into public.events (slug, title, kind, audience, status, starts_at, created_by)
           values ('rls-prof-public', 'Prof public attempt', 'seminar', 'public', 'published', '2027-10-02 10:00+05:30', $1)`,
          [u.profAdvisor],
        ),
      ),
    )
  })

  await test('project staff entitlement defaults to 20 days', async () => {
    const { rows } = await asUser(u.projStaff, () =>
      client.query(`select public.leave_balance_for($1, '2027-28') as b`, [u.projStaff]),
    )
    assert.equal(Number(rows[0].b.entitled_days), 20)

    // The submission RPC is what creates the balance row for the request's own
    // academic year, so read that year back instead of a fixed one.
    const { rows: draft } = await asUser(u.projStaff, () =>
      client.query(
        `insert into public.leave_requests (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $2, 'Project staff draft', 'draft', $1, $1)
         returning id, academic_year`,
        [u.projStaff, seasonDate(100)],
      ),
    )
    await asUser(u.projStaff, () =>
      client.query(`select public.submit_leave($1)`, [draft[0].id]),
    )

    const { rows: balance } = await client.query(
      `select entitled_days from public.leave_balances where user_id = $1 and academic_year = $2`,
      [u.projStaff, draft[0].academic_year],
    )
    assert.equal(Number(balance[0].entitled_days), 20)
  })

  await test('onboarding, committees and progress: office-only intake, guide-managed committee, approved-report visibility', async () => {
    const { rows: appRows } = await client.query(
      `insert into public.onboarding_applications
         (full_name, institute_email, personal_email, phone, role_key, affiliation, status)
       values ('RLS Applicant', 'rls-applicant@iitmandi.ac.in', 'rls.applicant@example.com',
               '9876543210', 'phd', 'cqst', 'office_review')
       returning id, ref`,
    )
    const applicationId = appRows[0].id
    assert.match(appRows[0].ref, /^CQST\/APP\/\d{4}\/\d{4}$/)

    assert.equal(
      (await asUser(u.office, () =>
        client.query(`select id from public.onboarding_applications where id = $1`, [applicationId]),
      )).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.profAdvisor, () =>
        client.query(`select id from public.onboarding_applications where id = $1`, [applicationId]),
      )).rowCount,
      0,
    )

    const { rows: committeeRows } = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.scholar_committees (scholar_id, kind, created_by)
         values ($1, 'dc', $2) returning id`,
        [u.mtech, u.profAdvisor],
      ),
    )
    const committeeId = committeeRows[0].id

    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.scholar_committee_members (committee_id, user_id, member_role, added_by)
         values ($1, $2, 'member', $3)`,
        [committeeId, u.profOther, u.profAdvisor],
      ),
    )

    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.scholar_committees where id = $1`, [committeeId]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.scholar_committees where id = $1`, [committeeId]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.profOther, () => client.query(`select id from public.scholar_committees where id = $1`, [committeeId]))).rowCount,
      1,
    )

    const { rows: reportRows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.scholar_progress_reports (scholar_id, period_label, summary)
         values ($1, 'Jul-Dec 2027', 'Completed the first experiment and drafted the paper.') returning id`,
        [u.mtech],
      ),
    )
    const reportId = reportRows[0].id

    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.scholar_progress_reports where id = $1`, [reportId]))).rowCount,
      0,
    )

    // A committee member sees the report only after the guide approves it.
    assert.equal(
      (await asUser(u.profOther, () => client.query(`select id from public.scholar_progress_reports where id = $1`, [reportId]))).rowCount,
      0,
    )
    await asUser(u.profAdvisor, () =>
      client.query(
        `update public.scholar_progress_reports
            set status = 'approved', guide_id = $2, approved_at = now()
          where id = $1`,
        [reportId, u.profAdvisor],
      ),
    )
    assert.equal(
      (await asUser(u.profOther, () => client.query(`select id from public.scholar_progress_reports where id = $1`, [reportId]))).rowCount,
      1,
    )

    await asUser(u.office, () =>
      client.query(
        `insert into public.ta_guide_history (scholar_id, ta_guide_id, reason, changed_by)
         values ($1, $2, 'Lab rotation', $3)`,
        [u.mtech, u.profOther, u.office],
      ),
    )
    assert.equal(
      (await asUser(u.mtech, () => client.query(`select id from public.ta_guide_history where scholar_id = $1`, [u.mtech]))).rowCount,
      1,
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.ta_guide_history where scholar_id = $1`, [u.mtech]))).rowCount,
      0,
    )

    await asUser(u.office, () =>
      client.query(
        `insert into public.server_provisioning
           (user_id, application_id, linux_username, compute_tier, status)
         values ($1, $2, 'rls-scholar', 'cpu', 'pending')`,
        [u.phd, applicationId],
      ),
    )
    assert.equal(
      (await asUser(u.phd, () => client.query(`select id from public.server_provisioning where user_id = $1`, [u.phd]))).rowCount,
      0,
    )
    assert.equal(
      (await asUser(u.office, () => client.query(`select id from public.server_provisioning where user_id = $1`, [u.phd]))).rowCount,
      1,
    )
  })

  await test('onboarding: a live approval lease blocks approve and reject; a bare PATCH cannot approve', async () => {
    const { rows } = await client.query(
      `insert into public.onboarding_applications
         (full_name, institute_email, personal_email, phone, role_key, affiliation, status)
       values ('RLS Race Applicant', 'rls-race@iitmandi.ac.in', 'rls.race@example.com',
               '9876543211', 'phd', 'cqst', 'office_review')
       returning id`,
    )
    const applicationId = rows[0].id

    // Staff A starts the approval; the approval action takes this 15-minute lease.
    const claimed = await asUser(u.office, () =>
      client.query(
        `update public.onboarding_applications set approval_claim_at = now() where id = $1 returning id`,
        [applicationId],
      ),
    )
    assert.equal(claimed.rowCount, 1)

    // Two competing finals (approve and reject) are refused while the lease runs.
    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(
            `update public.onboarding_applications set status = 'approved' where id = $1`,
            [applicationId],
          ),
        ),
      ['40001'],
    )
    await expectDeny(
      () =>
        asUser(u.superAdmin, () =>
          client.query(
            `update public.onboarding_applications set status = 'rejected' where id = $1`,
            [applicationId],
          ),
        ),
      ['40001'],
    )

    // With no lease, a bare PATCH still cannot approve: only the approval action
    // creates the account and sets `created_user_id`.
    await asUser(u.office, () =>
      client.query(
        `update public.onboarding_applications set approval_claim_at = null where id = $1`,
        [applicationId],
      ),
    )
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `update public.onboarding_applications set status = 'approved' where id = $1`,
          [applicationId],
        ),
      ),
    )

    const { rows: after } = await client.query(
      `select status from public.onboarding_applications where id = $1`,
      [applicationId],
    )
    assert.equal(after[0].status, 'office_review')
  })

  await test('multi-org: CQST cannot read the second org and the second org cannot read CQST', async () => {
    // The second org is created inside the rolled-back top-level transaction.
    // It is never committed, so the shared database never sees it.
    const { rows: cqstRows } = await client.query(
      `select id from public.org_units where code = 'CQST'`,
    )
    assert.equal(cqstRows.length, 1)
    const cqstOrgId = cqstRows[0].id

    const { rows: orgRows } = await client.query(
      `insert into public.org_units (code, name, kind)
       values ('RLS2', 'RLS Second Centre', 'centre') returning id`,
    )
    const org2Id = orgRows[0].id

    const org2Scholar = await seedUser(
      'rls-org2-scholar@local.test',
      'RLS Org2 Scholar',
      'active',
      ['phd'],
    )
    const org2Office = await seedUser(
      'rls-org2-office@local.test',
      'RLS Org2 Office',
      'active',
      ['office'],
    )
    await client.query(`update public.profiles set org_id = $1 where id in ($2, $3)`, [
      org2Id,
      org2Scholar,
      org2Office,
    ])
    for (const [holder, memberType] of [
      [org2Scholar, 'scholar'],
      [org2Office, 'staff'],
    ]) {
      await client.query(
        `insert into public.org_memberships (org_id, user_id, member_type, is_primary, status, effective_from)
         values ($1, $2, $3, true, 'active', current_date)`,
        [org2Id, holder, memberType],
      )
    }
    await client.query(
      `insert into public.org_role_seats (org_id, role_key, holder_id, starts_on)
       values ($1, 'office', $2, current_date)`,
      [org2Id, org2Office],
    )

    const { rows: room2 } = await client.query(
      `insert into public.rooms (name, capacity, org_id) values ('RLS Org2 Room', 8, $1) returning id`,
      [org2Id],
    )
    const { rows: leave2 } = await client.query(
      `insert into public.leave_requests
         (org_id, applicant_id, leave_type, starts_on, ends_on, reason, status,
          current_stage, raised_by, on_behalf_of)
       values ($1, $2, 'personal', current_date + 400, current_date + 401,
               'Org2 leave fixture', 'approved', 0, $2, $2)
       returning id`,
      [org2Id, org2Scholar],
    )
    const { rows: claim2 } = await client.query(
      `insert into public.claims (org_id, claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
       values ($1, $2, 'Org2 isolation bill', current_date, 'submitted', $2, $2) returning id`,
      [org2Id, org2Scholar],
    )
    const { rows: claim1 } = await client.query(
      `insert into public.claims (org_id, claimant_id, title, incurred_on, status, raised_by, on_behalf_of)
       values ($1, $2, 'CQST isolation bill', current_date, 'submitted', $2, $2) returning id`,
      [cqstOrgId, u.mtech],
    )
    const { rows: leave1 } = await client.query(
      `insert into public.leave_requests
         (org_id, applicant_id, leave_type, starts_on, ends_on, reason, status,
          current_stage, raised_by, on_behalf_of)
       values ($1, $2, 'personal', $3, $4, 'CQST isolation fixture', 'approved', 0, $2, $2)
       returning id`,
      [cqstOrgId, u.mtech, seasonDate(400), seasonDate(401)],
    )

    // CQST readers cannot see any second-org row.
    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.leave_requests where id = $1`, [leave2[0].id]))
      ).rowCount,
      0,
      'a CQST scholar must not read another org leave request',
    )
    assert.equal(
      (
        await asUser(u.office, () =>
          client.query(`select id from public.leave_requests where id = $1`, [leave2[0].id]))
      ).rowCount,
      0,
      'the CQST office must not read another org leave request',
    )
    assert.equal(
      (
        await asUser(u.office, () =>
          client.query(`select id from public.claims where id = $1`, [claim2[0].id]))
      ).rowCount,
      0,
      'the CQST office must not read another org claim',
    )
    assert.equal(
      (
        await asUser(u.office, () =>
          client.query(`select id from public.rooms where id = $1`, [room2[0].id]))
      ).rowCount,
      0,
      'the CQST office must not read another org room',
    )

    // The second org cannot see CQST rows either.
    assert.equal(
      (
        await asUser(org2Office, () =>
          client.query(`select id from public.claims where id = $1`, [claim1[0].id]))
      ).rowCount,
      0,
      'the second-org office must not read a CQST claim',
    )
    assert.equal(
      (
        await asUser(org2Office, () =>
          client.query(`select id from public.rooms where id = $1`, [roomId]))
      ).rowCount,
      0,
      'the second-org office must not read a CQST room',
    )
    assert.equal(
      (
        await asUser(org2Scholar, () =>
          client.query(`select id from public.leave_requests where id = $1`, [leave1[0].id]))
      ).rowCount,
      0,
      'the second-org scholar must not read a CQST leave request',
    )

    // Cross-org room use is refused when a meeting is created.
    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(
            `select app.create_meeting('Cross-org room attempt', null,
               now() + interval '10 days', now() + interval '10 days' + interval '1 hour',
               $1, null, array[]::uuid[])`,
            [room2[0].id],
          ),
        ),
      ['22023'],
    )
    await expectDeny(
      () =>
        asUser(org2Office, () =>
          client.query(
            `select app.create_meeting('Cross-org room attempt', null,
               now() + interval '11 days', now() + interval '11 days' + interval '1 hour',
               $1, null, array[]::uuid[])`,
            [roomId],
          ),
        ),
      ['22023'],
    )
  })

  // ── 10c. Deep-audit tenant boundary across every org-scoped table ─────────
  //
  // 0060 put a RESTRICTIVE `*_org_scope` policy on every table that gained
  // `org_id`, and 0045/0048/0049/0059 embedded the same predicate in their own
  // policies. The checks below walk the full list, in both directions, so a
  // new table that forgets the boundary fails here rather than in production.
  //
  // The foreign reader is always someone the *permissive* rule would admit
  // (an invitee, an assignee, a committee member, a global office), so a green
  // assertion means the org predicate — not a missing role — did the denying.
  const fx = await twoOrgFixture()
  const row = fx.rows

  async function assertScopedRead(label, sql, ownId, ownActor, foreignId, foreignActor, message) {
    const own = await asUser(ownActor, () => client.query(sql, [ownId]))
    assert.equal(own.rowCount, 1, `${label}: the owning org must still read its own row`)
    const foreign = await asUser(foreignActor, () => client.query(sql, [foreignId]))
    assert.equal(foreign.rowCount, 0, `${label}: ${message}`)
  }

  await test('multi-org: events are readable only inside their org', async () => {
    const sql = `select id from public.events where id = $1`
    await assertScopedRead(
      'events (CQST → org 2)',
      sql,
      row.event,
      fx.scholar,
      row.event,
      u.mtech,
      'a CQST member must not read a published org-2 event',
    )
    await assertScopedRead(
      'events (org 2 → CQST)',
      sql,
      row.cqstEvent,
      u.mtech,
      row.cqstEvent,
      fx.peer,
      'an org-2 member must not read a published CQST event',
    )
  })

  await test('multi-org: projects and project rosters are readable only inside their org', async () => {
    // A cross-org roster row on the CQST project: the permissive rule
    // (`can_view_project`) admits the member, the tenant boundary does not.
    await client.query(
      `insert into public.project_members
         (org_id, project_id, user_id, member_role, status, approved_by, approved_at)
       values ($1, $2, $3, 'jrf', 'active', $4, now())
       on conflict (project_id, user_id) do nothing`,
      [fx.cqstOrgId, projectId, fx.peer, u.profAdvisor],
    )

    await assertScopedRead(
      'projects (CQST → org 2)',
      `select id from public.projects where id = $1`,
      row.project,
      fx.chair,
      row.project,
      u.office,
      'the CQST office (a global-role reader) must not read an org-2 project',
    )
    await assertScopedRead(
      'projects (org 2 → CQST)',
      `select id from public.projects where id = $1`,
      projectId,
      u.profAdvisor,
      projectId,
      fx.peer,
      'an org-2 member of a CQST project must not read it across the boundary',
    )
    const roster = await asUser(fx.peer, () =>
      client.query(`select id from public.project_members where project_id = $1 and user_id = $2`, [
        projectId,
        fx.peer,
      ]),
    )
    assert.equal(
      roster.rowCount,
      0,
      'a cross-org roster row must not be readable by the person it names',
    )
  })

  await test('multi-org: meetings and invites do not cross the tenant boundary', async () => {
    await assertScopedRead(
      'meetings (CQST → org 2)',
      `select id from public.meetings where id = $1`,
      row.meeting,
      fx.scholar,
      row.meeting,
      u.mtech,
      'a CQST invitee must not read an org-2 meeting',
    )
    await assertScopedRead(
      'meetings (org 2 → CQST)',
      `select id from public.meetings where id = $1`,
      row.cqstMeeting,
      u.mtech,
      row.cqstMeeting,
      fx.peer,
      'an org-2 invitee must not read a CQST meeting',
    )
  })

  await test('multi-org: meeting minutes are readable only inside their org', async () => {
    await assertScopedRead(
      'minutes (CQST → org 2)',
      `select id from public.meeting_minutes where id = $1`,
      row.minutes,
      fx.scholar,
      row.minutes,
      u.mtech,
      'a CQST invitee must not read org-2 minutes',
    )
    await assertScopedRead(
      'minutes (org 2 → CQST)',
      `select id from public.meeting_minutes where id = $1`,
      row.cqstMinutes,
      u.mtech,
      row.cqstMinutes,
      fx.peer,
      'an org-2 invitee must not read CQST minutes',
    )
  })

  await test('multi-org: committees and their membership are readable only inside their org', async () => {
    await assertScopedRead(
      'committees (CQST → org 2)',
      `select id from public.scholar_committees where id = $1`,
      row.committee,
      fx.scholar,
      row.committee,
      u.chair,
      'the CQST chair (a global-role reader) must not read an org-2 committee',
    )
    await assertScopedRead(
      'committees (org 2 → CQST)',
      `select id from public.scholar_committees where id = $1`,
      row.cqstCommittee,
      u.phd,
      row.cqstCommittee,
      fx.peer,
      'an org-2 committee member must not read a CQST committee',
    )
  })

  await test('multi-org: progress reports are readable only inside their org', async () => {
    await assertScopedRead(
      'progress (CQST → org 2)',
      `select id from public.scholar_progress_reports where id = $1`,
      row.report,
      fx.scholar,
      row.report,
      u.office,
      'the CQST office must not read an org-2 progress report',
    )
    await assertScopedRead(
      'progress (org 2 → CQST)',
      `select id from public.scholar_progress_reports where id = $1`,
      row.cqstReport,
      u.phd,
      row.cqstReport,
      fx.peer,
      'an org-2 committee member must not read an approved CQST report',
    )
  })

  await test('multi-org: chat channels and messages are readable only inside their org', async () => {
    await assertScopedRead(
      'chat channel (CQST → org 2)',
      `select id from public.chat_channels where id = $1`,
      row.channel,
      fx.scholar,
      row.channel,
      u.mtech,
      'a CQST member of an org-2 channel must not read it',
    )
    await assertScopedRead(
      'chat channel (org 2 → CQST)',
      `select id from public.chat_channels where id = $1`,
      row.cqstChannel,
      u.profAdvisor,
      row.cqstChannel,
      fx.peer,
      'an org-2 member of a CQST channel must not read it',
    )
    await assertScopedRead(
      'chat message (CQST → org 2)',
      `select id from public.chat_messages where id = $1`,
      row.message,
      fx.scholar,
      row.message,
      u.mtech,
      'a CQST member must not read an org-2 channel message',
    )
    await assertScopedRead(
      'chat message (org 2 → CQST)',
      `select id from public.chat_messages where id = $1`,
      row.cqstMessage,
      u.profAdvisor,
      row.cqstMessage,
      fx.peer,
      'an org-2 member must not read a CQST channel message',
    )
  })

  await test('multi-org: the email ledger is readable only inside its org', async () => {
    // The ledger's allow side is the CQST office reading CQST rows; the
    // seat-only org-2 office is covered by the seat-authority test below (0068).
    const thread = `select id from public.email_threads where id = $1`
    await assertScopedRead(
      'email thread',
      thread,
      row.cqstThread,
      u.office,
      row.emailThread,
      u.office,
      'the CQST office must not read an org-2 mail thread',
    )
    await assertScopedRead(
      'email message',
      `select id from public.email_messages where id = $1`,
      row.cqstEmailMessage,
      u.office,
      row.emailMessage,
      u.office,
      'the CQST office must not read an org-2 mail message',
    )
    await assertScopedRead(
      'email outbox',
      `select id from public.email_outbox where id = $1`,
      row.cqstOutbox,
      u.office,
      row.emailOutbox,
      u.office,
      'the CQST office must not read an org-2 outbox row',
    )
    assert.equal(
      (
        await asUser(fx.office, () =>
          client.query(`select id from public.email_threads where id = $1`, [row.cqstThread]),
        )
      ).rowCount,
      0,
      'the org-2 office must not read a CQST mail thread',
    )
  })

  await test('multi-org: onboarding applications are readable only inside their org', async () => {
    await assertScopedRead(
      'onboarding (CQST → org 2)',
      `select id from public.onboarding_applications where id = $1`,
      row.application,
      fx.office,
      row.application,
      u.office,
      'the CQST office must not read an org-2 application',
    )

    // The CQST side is asserted with a live CQST seat, not the legacy bridge:
    // the bridge is off as soon as any real seat exists, so a fixture that
    // relied on it would pass only on an empty database. The seat is installed
    // inside a savepoint so the shared state is untouched.
    const sp = nextSp()
    await client.query(`savepoint ${sp}`)
    try {
      await asUser(u.superAdmin, () =>
        client.query(`select public.transfer_org_seat($1, 'office', $2, current_date, 'rls fixture')`, [
          fx.cqstOrgId,
          fx.cqstSeat,
        ]),
      )
      await assertScopedRead(
        'onboarding (org 2 → CQST)',
        `select id from public.onboarding_applications where id = $1`,
        row.cqstApplication,
        fx.cqstSeat,
        row.cqstApplication,
        fx.office,
        'the org-2 office must not read a CQST application',
      )
    } finally {
      await client.query(`rollback to savepoint ${sp}`)
      await client.query(`release savepoint ${sp}`)
    }
  })

  await test('multi-org: compute jobs are readable only inside their org, even for a resources manager', async () => {
    await assertScopedRead(
      'compute (CQST → org 2)',
      `select id from public.compute_jobs where id = $1`,
      row.cqstComputeJob,
      u.mtech,
      row.computeJob,
      u.resourcesManager,
      'a CQST resources manager must not read an org-2 compute job',
    )
    await assertScopedRead(
      'compute (org 2 → CQST)',
      `select id from public.compute_jobs where id = $1`,
      row.computeJob,
      fx.office,
      row.cqstComputeJob,
      fx.office,
      'the org-2 office seat must not read a CQST compute job',
    )

    // A cross-org update reaches no row: the restrictive boundary filters it.
    assert.equal(
      (
        await asUser(u.resourcesManager, () =>
          client.query(
            `update public.compute_jobs set manager_note = 'cross-org' where id = $1 returning id`,
            [row.computeJob],
          ),
        )
      ).rowCount,
      0,
      'a resources manager cannot schedule or cancel a foreign compute job',
    )
  })

  await test('multi-org: bug reports are readable only inside their org', async () => {
    await assertScopedRead(
      'bug (CQST → org 2)',
      `select id from public.bug_reports where id = $1`,
      row.bug,
      fx.scholar,
      row.bug,
      u.mtech,
      'a CQST assignee must not read an org-2 bug report',
    )
    await assertScopedRead(
      'bug (org 2 → CQST)',
      `select id from public.bug_reports where id = $1`,
      row.cqstBug,
      u.mtech,
      row.cqstBug,
      fx.peer,
      'an org-2 assignee must not read a CQST bug report',
    )
  })

  await test('multi-org: conference requests and reimbursements stay inside their org', async () => {
    await assertScopedRead(
      'conference (CQST → org 2)',
      `select id from public.conference_requests where id = $1`,
      row.conference,
      fx.scholar,
      row.conference,
      u.chair,
      'the CQST chair must not read an org-2 conference request',
    )
    await assertScopedRead(
      'conference (org 2 → CQST)',
      `select id from public.conference_requests where id = $1`,
      row.cqstConference,
      u.mtech,
      row.cqstConference,
      fx.office,
      'the org-2 office must not read a CQST conference request',
    )
    await assertScopedRead(
      'reimbursement (CQST → org 2)',
      `select id from public.reimbursements where id = $1`,
      row.reimbursement,
      fx.scholar,
      row.reimbursement,
      u.office,
      'the CQST office must not read an org-2 reimbursement',
    )
    await assertScopedRead(
      'reimbursement (org 2 → CQST)',
      `select id from public.reimbursements where id = $1`,
      row.cqstReimbursement,
      u.mtech,
      row.cqstReimbursement,
      fx.office,
      'the org-2 office must not read a CQST reimbursement',
    )
  })

  await test('multi-org: server provisioning is readable only inside its org', async () => {
    await assertScopedRead(
      'provisioning (CQST → org 2)',
      `select id from public.server_provisioning where id = $1`,
      row.cqstProvisioning,
      u.office,
      row.provisioning,
      u.office,
      'the CQST office must not read an org-2 provisioning row',
    )
    assert.equal(
      (
        await asUser(fx.office, () =>
          client.query(`select id from public.server_provisioning where id = $1`, [
            row.cqstProvisioning,
          ]),
        )
      ).rowCount,
      0,
      'the org-2 office must not read a CQST provisioning row',
    )
  })

  await test('multi-org: a notification is readable only by its owner in its org', async () => {
    assert.equal(
      (
        await asUser(fx.scholar, () =>
          client.query(`select id from public.notifications where id = $1`, [
            row.orgNotification,
          ]),
        )
      ).rowCount,
      1,
      'the owner must read their own org-2 notification',
    )
    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.notifications where id = $1`, [row.notification]),
        )
      ).rowCount,
      0,
      'a CQST user must not read a notification filed in another org, even when named',
    )
    assert.equal(
      (
        await asUser(u.mtech, () =>
          client.query(`select id from public.notifications where event_key = 'rls.cqst.fixture'`),
        )
      ).rowCount,
      1,
      'the same user must still read their own notification in their own org',
    )
  })

  await test('email unsubscribes: office reads the audit, an ordinary member cannot', async () => {
    const email = 'rls-unsubscribe@example.test'
    await client.query(`delete from public.email_unsubscribes where email = $1`, [email])

    try {
      await client.query(
        `insert into public.email_unsubscribes (email, user_id, scope, reason)
         values ($1, $2, 'routine', 'rls fixture')`,
        [email, u.mtech],
      )

      assert.equal(
        (
          await asUser(u.office, () =>
            client.query(`select email from public.email_unsubscribes where email = $1`, [email]),
          )
        ).rowCount,
        1,
        'the office must read a routine opt-out so the ledger is auditable',
      )

      assert.equal(
        (
          await asUser(u.mtech, () =>
            client.query(`select email from public.email_unsubscribes where email = $1`, [email]),
          )
        ).rowCount,
        0,
        'an ordinary member must not read the unsubscribe ledger',
      )

      await expectDeniedOrNoRows(() =>
        asUser(u.mtech, () =>
          client.query(
            `update public.email_unsubscribes set reason = 'forged' where email = $1`,
            [email],
          ),
        ),
      )
    } finally {
      await client.query(`delete from public.email_unsubscribes where email = $1`, [email])
    }
  })

  await test('multi-org: a seat-only org-2 office reads its own ledger and provisioning', async () => {
    // 0068 gave these tables the same seat-first rule as the rest of the
    // tenant plane: the org boundary from 0060 stays, and a live office seat in
    // its own org is enough. This was a documented gap until 0068.
    const isOffice = await asUser(fx.office, () =>
      client.query(`select app.is_org_office($1) as ok`, [fx.orgId]),
    )
    assert.equal(isOffice.rows[0].ok, true, 'the org-2 office seat must be live')

    assert.equal(
      (
        await asUser(fx.office, () =>
          client.query(`select id from public.email_outbox where id = $1`, [row.emailOutbox]),
        )
      ).rowCount,
      1,
      'the org-2 office seat must read its own ledger',
    )
    assert.equal(
      (
        await asUser(fx.office, () =>
          client.query(`select id from public.server_provisioning where id = $1`, [
            row.provisioning,
          ]),
        )
      ).rowCount,
      1,
      'the org-2 office seat must read its own provisioning',
    )
  })

  await test('multi-org: a cross-org update reaches no row on any org-scoped table', async () => {
    const writes = [
      ['events', `update public.events set title = title where id = $1`, row.event, u.office],
      ['projects', `update public.projects set title = title where id = $1`, row.project, u.office],
      ['meetings', `update public.meetings set title = title where id = $1`, row.meeting, u.office],
      [
        'meeting minutes',
        `update public.meeting_minutes set summary = summary where id = $1`,
        row.minutes,
        u.office,
      ],
      [
        'committees',
        `update public.scholar_committees set status = status where id = $1`,
        row.committee,
        u.chair,
      ],
      [
        'progress reports',
        `update public.scholar_progress_reports set summary = summary where id = $1`,
        row.report,
        u.office,
      ],
      [
        'chat channels',
        `update public.chat_channels set name = name where id = $1`,
        row.channel,
        u.mtech,
      ],
      [
        'chat messages',
        `update public.chat_messages set body = body where id = $1`,
        row.message,
        u.mtech,
      ],
      [
        'email triage',
        `update public.email_triage set reason = reason where id = $1`,
        row.emailTriage,
        u.office,
      ],
      [
        'onboarding applications',
        `update public.onboarding_applications set office_note = office_note where id = $1`,
        row.application,
        u.office,
      ],
      ['bug reports', `update public.bug_reports set severity = severity where id = $1`, row.bug, u.mtech],
      [
        'conference requests',
        `update public.conference_requests set venue = venue where id = $1`,
        row.conference,
        u.chair,
      ],
      [
        'reimbursements',
        `update public.reimbursements set notes = notes where id = $1`,
        row.reimbursement,
        u.office,
      ],
      [
        'server provisioning',
        `update public.server_provisioning set notes = notes where id = $1`,
        row.provisioning,
        u.office,
      ],
      [
        'notifications',
        `update public.notifications set read_at = read_at where id = $1`,
        row.notification,
        u.mtech,
      ],
    ]

    for (const [label, sql, id, actor] of writes) {
      try {
        await expectDeniedOrNoRows(() => asUser(actor, () => client.query(sql, [id])))
      } catch (err) {
        err.message = `${label}: ${err.message}`
        throw err
      }
    }
  })

  await test('multi-org: a write defaults to the active org and only a real membership can move it', async () => {
    // No header: the primary membership decides (0061 step 2).
    const primary = await asUser(fx.dual, () =>
      client.query(`select app.active_org_id() as org`),
    )
    assert.equal(primary.rows[0].org, fx.cqstOrgId, 'the dual member defaults to the primary org')

    const withoutHeader = await asUser(fx.dual, () =>
      client.query(
        `insert into public.bug_reports (title, description, created_by)
         values ('Dual write without header', 'Lands in the primary org.', $1)
         returning org_id`,
        [fx.dual],
      ),
    )
    assert.equal(
      withoutHeader.rows[0].org_id,
      fx.cqstOrgId,
      'an omitted org_id must land in the primary org, not a guessed one',
    )

    // With the proxy header the same member writes into org 2.
    const withHeader = await asUser(
      fx.dual,
      async () => {
        const active = await client.query(`select app.active_org_id() as org`)
        const inserted = await client.query(
          `insert into public.bug_reports (title, description, created_by)
           values ('Dual write with header', 'Lands in the selected org.', $1)
           returning org_id`,
          [fx.dual],
        )
        return { active: active.rows[0].org, org: inserted.rows[0].org_id }
      },
      { headers: { 'x-org-id': fx.orgId } },
    )
    assert.equal(withHeader.active, fx.orgId, 'x-org-id must resolve the active org')
    assert.equal(withHeader.org, fx.orgId, 'the insert must follow the active org')

    // A header naming an org the caller does not belong to is only a suggestion.
    const forged = await asUser(
      u.mtech,
      async () => {
        const active = await client.query(`select app.active_org_id() as org`)
        const inserted = await client.query(
          `insert into public.bug_reports (title, description, created_by)
           values ('Forged header', 'Must stay in CQST.', $1)
           returning org_id`,
          [u.mtech],
        )
        return { active: active.rows[0].org, org: inserted.rows[0].org_id }
      },
      { headers: { 'x-org-id': fx.orgId } },
    )
    assert.equal(forged.active, fx.cqstOrgId, 'a foreign x-org-id must be ignored')
    assert.equal(forged.org, fx.cqstOrgId, 'the write must stay in the caller own org')

    // A malformed header degrades to "no choice", never to an error.
    const malformed = await asUser(
      u.mtech,
      () => client.query(`select app.active_org_id() as org, app.request_org_id() as requested`),
      { headers: { 'x-org-id': 'not-a-uuid' } },
    )
    assert.equal(malformed.rows[0].requested, null)
    assert.equal(malformed.rows[0].org, fx.cqstOrgId)

    // An explicit foreign org_id is refused by the restrictive check even when
    // the caller has the insert grant.
    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.bug_reports (org_id, title, description, created_by)
           values ($1, 'Explicit foreign org', 'Must be refused.', $2)`,
          [fx.orgId, u.mtech],
        ),
      ),
    )

    // 0069: the slug namespace is per org. The second org may reuse CQST's
    // slug; a duplicate inside the same org is still refused.
    await client.query(
      `insert into public.events (org_id, slug, title, starts_at, created_by)
       values ($1, 'rls-cqst-public-seminar', 'Same slug in the second org', now(), $2)`,
      [fx.orgId, fx.chair],
    )
    await expectDeny(
      () =>
        client.query(
          `insert into public.events (org_id, slug, title, starts_at, created_by)
           values ($1, 'rls-cqst-public-seminar', 'Duplicate inside one org', now(), $2)`,
          [fx.orgId, fx.chair],
        ),
      ['23505'],
    )
  })

  await test('multi-org: seat transfer authority is org-local and never moves the CQST marker', async () => {
    const sp = nextSp()
    await client.query(`savepoint ${sp}`)
    try {
      // Another org's office has no authority here, even with a global role.
      await expectDeny(() =>
        asUser(u.office, () =>
          client.query(`select public.transfer_org_seat($1, 'office', $2, current_date, 'test')`, [
            fx.orgId,
            fx.peer,
          ]),
        ),
      )
      // The CQST chair cannot move the second org's chair either.
      await expectDeny(() =>
        asUser(u.chair, () =>
          client.query(`select public.transfer_org_seat($1, 'chair', $2, current_date, 'test')`, [
            fx.orgId,
            fx.peer,
          ]),
        ),
      )

      // The org-2 office may hand its own office seat over to staff.
      await asUser(fx.office, () =>
        client.query(`select public.transfer_org_seat($1, 'office', $2, current_date, 'handover')`, [
          fx.orgId,
          fx.staff2,
        ]),
      )

      // Authority followed the seat: the old holder can no longer write the
      // org's rooms, the new holder can.
      assert.equal(
        (
          await asUser(fx.office, () =>
            client.query(`update public.rooms set capacity = capacity where id = $1 returning id`, [
              fx.roomId,
            ]),
          )
        ).rowCount,
        0,
        'the transferred-out office must lose the org write',
      )
      assert.equal(
        (
          await asUser(fx.staff2, () =>
            client.query(`update public.rooms set capacity = capacity where id = $1 returning id`, [
              fx.roomId,
            ]),
          )
        ).rowCount,
        1,
        'the incoming office must gain the org write',
      )

      // The chair seat needs chair authority in that org.
      await expectDeny(() =>
        asUser(fx.peer, () =>
          client.query(`select public.transfer_org_seat($1, 'chair', $2, current_date, 'test')`, [
            fx.orgId,
            fx.office,
          ]),
        ),
      )
      await asUser(fx.chair, () =>
        client.query(`select public.transfer_org_seat($1, 'chair', $2, current_date, 'handover')`, [
          fx.orgId,
          fx.prof2,
        ]),
      )

      // A platform super admin may move any org's seat.
      await asUser(u.superAdmin, () =>
        client.query(`select public.transfer_org_seat($1, 'office', $2, current_date, 'platform')`, [
          fx.orgId,
          fx.office,
        ]),
      )

      // 0074: the generic path also refuses an ineligible target. A scholar
      // cannot be installed as chair (needs the professor rank) or as office
      // (needs staff/faculty membership), even for a platform super admin.
      await expectDeny(
        () =>
          asUser(u.superAdmin, () =>
            client.query(
              `select public.transfer_org_seat($1, 'chair', $2, current_date, 'ineligible')`,
              [fx.orgId, fx.scholar],
            ),
          ),
        ['22023'],
      )
      await expectDeny(
        () =>
          asUser(u.superAdmin, () =>
            client.query(
              `select public.transfer_org_seat($1, 'office', $2, current_date, 'ineligible')`,
              [fx.orgId, fx.scholar],
            ),
          ),
        ['22023'],
      )

      // transfer_chair cannot mint authority for someone without the professor
      // rank, and it is audited with the org it belongs to.
      await expectDeny(
        () =>
          asUser(fx.peer, () =>
            client.query(`select public.transfer_chair($1, 'Chair rotation', $2)`, [
              fx.scholar,
              fx.orgId,
            ]),
          ),
        ['42501', '22023'],
      )

      const { rows: auditRows } = await client.query(
        `select org_id, action from public.audit_log
          where action = 'org.seat.transfer' and org_id = $1`,
        [fx.orgId],
      )
      assert.ok(auditRows.length >= 3, 'every transfer must append an org-scoped audit row')

      // Only CQST owns the legacy global marker: a transfer in the second org
      // must not add one to its holders, and must not move the CQST office.
      const { rows: markers } = await client.query(
        `select user_id, role_key from public.user_roles
          where role_key in ('office', 'chair') and user_id = any($1::uuid[])`,
        [[fx.office, fx.staff2, fx.prof2, fx.chair]],
      )
      assert.equal(
        markers.length,
        0,
        'a second-org seat must not create a legacy global office/chair marker',
      )
      const { rows: cqstOffice } = await client.query(
        `select 1 from public.user_roles where user_id = $1 and role_key = 'office'`,
        [u.office],
      )
      assert.equal(cqstOffice.length, 1, 'the CQST office marker must not move on an org-2 transfer')
    } finally {
      await client.query(`rollback to savepoint ${sp}`)
      await client.query(`release savepoint ${sp}`)
    }
  })

  await test('multi-org: the unique keys that blocked a second org now admit one per org', async () => {
    const sp = nextSp()
    await client.query(`savepoint ${sp}`)
    try {
      const year = new Date().getUTCFullYear()

      // claim_cycles: (org_id, year, scope_type, scope) — the same year and
      // scope may exist in both orgs.
      await client.query(
        `insert into public.claim_cycles (org_id, year, scope_type, opens_on, closes_on, created_by)
         values ($1, $2, 'org', current_date, current_date + 30, $3),
                ($4, $2, 'org', current_date, current_date + 30, $3)`,
        [fx.cqstOrgId, year, u.office, fx.orgId],
      )
      await expectDeny(
        () =>
          client.query(
            `insert into public.claim_cycles (org_id, year, scope_type, opens_on, closes_on, created_by)
             values ($1, $2, 'org', current_date, current_date + 30, $3)`,
            [fx.orgId, year, u.office],
          ),
        ['23505'],
      )

      // ta_incharge: one live incharge per org, not one in the database. The
      // handover trigger closes only the live row of the incoming holder's own
      // org, so a CQST appointment is untouched by an org-2 handover.
      await client.query(
        `insert into public.ta_incharge_assignments (org_id, holder_id, starts_on, created_by)
         values ($1, $2, current_date, $3)`,
        [fx.cqstOrgId, u.profOther, u.office],
      )
      await client.query(
        `insert into public.ta_incharge_assignments (org_id, holder_id, starts_on, created_by)
         values ($1, $2, current_date, $3)`,
        [fx.orgId, fx.chair, u.office],
      )
      // A back-dated second live row cannot be reconciled by the handover
      // trigger, so the per-org unique key is what refuses it (0060 rebuilt
      // `ta_incharge_one_live_idx` on `org_id`).
      await expectDeny(
        () =>
          client.query(
            `insert into public.ta_incharge_assignments (org_id, holder_id, starts_on, created_by)
             values ($1, $2, current_date - 1, $3)`,
            [fx.orgId, fx.chair, u.office],
          ),
        ['23505'],
      )
      const { rows: cqstIncharge } = await client.query(
        `select count(*)::int as n from public.ta_incharge_assignments
          where org_id = $1 and holder_id = $2 and ends_on is null`,
        [fx.cqstOrgId, u.profOther],
      )
      assert.equal(
        cqstIncharge[0].n,
        1,
        'an org-2 incharge appointment must leave the CQST incharge live',
      )
      const { rows: orgIncharge } = await client.query(
        `select holder_id, org_id from public.ta_incharge_assignments
          where org_id = $1 and ends_on is null`,
        [fx.orgId],
      )
      assert.equal(orgIncharge.length, 1, 'each org keeps its own live incharge')
      assert.equal(orgIncharge[0].holder_id, fx.chair, 'the org-2 incharge is the org-2 holder')

      // rooms: every org may own a "Seminar Hall" with the same name.
      await client.query(
        `insert into public.rooms (org_id, name, capacity) values ($1, 'Seminar Hall', 40), ($2, 'Seminar Hall', 40)`,
        [fx.cqstOrgId, fx.orgId],
      )
      await expectDeny(
        () =>
          client.query(
            `insert into public.rooms (org_id, name, capacity) values ($1, 'Seminar Hall', 40)`,
            [fx.orgId],
          ),
        ['23505'],
      )

      // digests: a daily digest is per org and period.
      await client.query(
        `insert into public.digests (org_id, kind, period_start, period_end)
         values ($1, 'daily', current_date, current_date), ($2, 'daily', current_date, current_date)`,
        [fx.cqstOrgId, fx.orgId],
      )
      await expectDeny(
        () =>
          client.query(
            `insert into public.digests (org_id, kind, period_start, period_end)
             values ($1, 'daily', current_date, current_date)`,
            [fx.orgId],
          ),
        ['23505'],
      )
    } finally {
      await client.query(`rollback to savepoint ${sp}`)
      await client.query(`release savepoint ${sp}`)
    }
  })

  await test('audit: a member cannot forge a ledger row; write_audit derives actor and org', async () => {
    // Deep-audit H5: 0060 revoked the direct INSERT grant. Even a well-formed
    // row attributed to the caller is refused.
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(
          `insert into public.audit_log (actor_id, actor_role, action, entity_type, entity_id)
           values ($1, 'office', 'leave.approve', 'leave_request', 'forged')`,
          [u.office],
        ),
      ),
    )

    // The supported writer refuses an org the caller does not belong to.
    await expectDeny(() =>
      asUser(u.office, () =>
        client.query(`select public.write_audit('leave.approve', 'leave_request', 'x', null, null, $1)`, [
          fx.orgId,
        ]),
      ),
    )

    // And stamping the actor is not a caller decision.
    const written = await asUser(u.office, () =>
      client.query(
        `select public.write_audit('rls.fixture.check', 'test', 'rls-1', null, '{"ok":true}'::jsonb, $1) as id`,
        [fx.cqstOrgId],
      ),
    )
    const { rows: stamped } = await client.query(
      `select actor_id, org_id from public.audit_log where id = $1`,
      [written.rows[0].id],
    )
    assert.equal(stamped[0].actor_id, u.office, 'write_audit must stamp the signed-in actor')
    assert.equal(stamped[0].org_id, fx.cqstOrgId, 'write_audit must stamp the requested org')

    // The other org's office cannot write into CQST either.
    await expectDeny(() =>
      asUser(fx.office, () =>
        client.query(`select public.write_audit('rls.fixture.check', 'test', 'rls-2', null, null, $1)`, [
          fx.cqstOrgId,
        ]),
      ),
    )

    // A platform row is org-less by construction: a member cannot mint one,
    // because write_audit always stamps their own org.
    await asUser(u.office, () =>
      client.query(`select public.write_audit('platform.break_glass.start', 'platform', null)`),
    )
    const { rows: forgedPlatform } = await client.query(
      `select org_id from public.audit_log
        where actor_id = $1 and action = 'platform.break_glass.start'`,
      [u.office],
    )
    assert.ok(forgedPlatform.length >= 1, 'the row is written')
    for (const row of forgedPlatform) {
      assert.equal(
        row.org_id,
        fx.cqstOrgId,
        'a member cannot mint an org-less platform grant',
      )
    }

    // The platform role may append an org-less row, and only it.
    await asUser(u.superAdmin, () =>
      client.query(`select public.write_audit('platform.rls.check', 'platform', null)`),
    )
    const { rows: platformRows } = await client.query(
      `select org_id from public.audit_log
        where actor_id = $1 and action = 'platform.rls.check'`,
      [u.superAdmin],
    )
    assert.equal(platformRows.length, 1)
    assert.equal(platformRows[0].org_id, null, 'the platform row stays org-less')
  })

  await test('exports: my_org_ids is the allow-list, and a platform admin has no implicit org', async () => {
    // C2: the export routes read through the service role, so RLS cannot scope
    // them. The list they must filter on is `app.my_org_ids()`.
    const { rows: officeOrgs } = await asUser(u.office, () =>
      client.query(`select app.my_org_ids() as orgs`),
    )
    assert.deepEqual(officeOrgs[0].orgs, [fx.cqstOrgId], 'a CQST office must resolve one org')

    const { rows: orgOffices } = await asUser(fx.office, () =>
      client.query(`select app.my_org_ids() as orgs`),
    )
    assert.deepEqual(orgOffices[0].orgs, [fx.orgId], 'the org-2 office must resolve only org 2')

    const { rows: dualOrgs } = await asUser(fx.dual, () =>
      client.query(`select app.my_org_ids() as orgs`),
    )
    assert.equal(dualOrgs[0].orgs.length, 2, 'the dual member resolves both memberships')

    const { rows: saOrgs } = await asUser(u.superAdmin, () =>
      client.query(`select app.my_org_ids() as orgs, app.active_org_id() as active`),
    )
    assert.deepEqual(saOrgs[0].orgs, [], 'a platform super admin has no member org')
    assert.equal(
      saOrgs[0].active,
      null,
      'a platform super admin must name an org explicitly rather than inherit one',
    )

    // A CQST member filtering by its own allow-list can never match org 2, and
    // it still sees its own org's rows. `events` is used because a published
    // event is readable by any member, so this assertion tests the allow-list
    // rather than a staff policy.
    const { rows: scopedForeign } = await asUser(u.mtech, () =>
      client.query(
        `select count(*)::int as n from public.events
          where org_id = $1 and org_id = any(app.my_org_ids())`,
        [fx.orgId],
      ),
    )
    assert.equal(scopedForeign[0].n, 0, 'the allow-list query must never match org 2')
    const { rows: scopedOwn } = await asUser(u.mtech, () =>
      client.query(
        `select count(*)::int as n from public.events
          where org_id = any(app.my_org_ids())`,
      ),
    )
    assert.ok(scopedOwn[0].n > 0, 'the allow-list query must return the caller own org rows')

    // The residual risk is explicit: the service role (this connection) is not
    // constrained, which is why the export must add the filter above.
    const { rows: allRows } = await client.query(
      `select org_id, count(*)::int as n from public.events
        where org_id in ($1, $2) group by org_id`,
      [fx.cqstOrgId, fx.orgId],
    )
    assert.equal(allRows.length, 2, 'the service role sees both orgs; the export must filter')
    for (const row of allRows) {
      assert.ok(row.n >= 1, `the service role can read ${row.n} rows of an org it was not scoped to`)
    }
  })


  await test('active org (0061): a dual-org member writes into the org the request names, reads both', async () => {
    const fx = await twoOrgFixture()

    // 1. No x-org-id: the primary membership scopes the write (pre-0061).
    const { rows: primaryWrite } = await asUser(fx.dual, () =>
      client.query(
        `insert into public.bug_reports (title, description, created_by)
         values ('Dual org, no header', 'Written without an active-org header.', $1)
         returning org_id`,
        [fx.dual],
      ),
    )
    assert.equal(
      primaryWrite[0].org_id,
      fx.cqstOrgId,
      'without a header a defaulted org_id must be the primary membership',
    )

    // 2. x-org-id naming the second org: the row lands there, not in the primary.
    const { rows: scopedWrite } = await asUser(
      fx.dual,
      () =>
        client.query(
          `insert into public.bug_reports (title, description, created_by)
           values ('Dual org, second header', 'Written with the second org selected.', $1)
           returning org_id`,
          [fx.dual],
        ),
      { headers: { 'x-org-id': fx.orgId } },
    )
    assert.equal(
      scopedWrite[0].org_id,
      fx.orgId,
      'a validated x-org-id must move the defaulted org_id to the active org',
    )

    // 3. A stale/unknown or malformed header falls back to the primary org
    //    instead of erroring or landing nowhere.
    for (const bad of [randomUUID(), 'not-a-uuid', '']) {
      const { rows } = await asUser(
        fx.dual,
        () =>
          client.query(
            `insert into public.bug_reports (title, description, created_by)
             values ('Dual org, bad header', 'Written with an unusable org header.', $1)
             returning org_id`,
            [fx.dual],
          ),
        { headers: { 'x-org-id': bad } },
      )
      assert.equal(
        rows[0].org_id,
        fx.cqstOrgId,
        `an invalid x-org-id (${JSON.stringify(bad)}) must fall back to the primary org`,
      )
    }

    // 4. The header is a choice, not a grant: a CQST-only member naming the
    //    second org still writes into CQST.
    const { rows: foreign } = await asUser(
      u.mtech,
      () =>
        client.query(
          `insert into public.bug_reports (title, description, created_by)
           values ('Foreign org header', 'A header must not grant another tenant.', $1)
           returning org_id`,
          [u.mtech],
        ),
      { headers: { 'x-org-id': fx.orgId } },
    )
    assert.equal(
      foreign[0].org_id,
      fx.cqstOrgId,
      'an x-org-id for an org the caller does not belong to must be ignored',
    )

    // 5. Reads still union every live membership: the dual member sees the
    //    rooms of both orgs under either selection.
    for (const orgHeader of [undefined, fx.orgId, fx.cqstOrgId]) {
      const { rows: rooms } = await asUser(
        fx.dual,
        () =>
          client.query(
            `select id from public.rooms where id = any($1::uuid[])`,
            [[fx.cqstRoomId, fx.roomId]],
          ),
        orgHeader ? { headers: { 'x-org-id': orgHeader } } : {},
      )
      assert.equal(
        rooms.length,
        2,
        "a dual-org member must read both orgs' rooms whichever org is active",
      )
    }

    // 6. The seat/authority view agrees with the write scope: the second org's
    //    office seat is live, CQST's global marker does not reach into it.
    const { rows: scope } = await asUser(
      fx.office,
      () =>
        client.query(
          `select app.active_org_id() as active,
                  app.is_org_office($1) as office_here,
                  app.is_org_office($2) as office_elsewhere`,
          [fx.orgId, fx.cqstOrgId],
        ),
      { headers: { 'x-org-id': fx.orgId } },
    )
    assert.equal(scope[0].active, fx.orgId, 'the header must be the active org')
    assert.equal(scope[0].office_here, true, 'a live seat in the active org is authority')
    assert.equal(
      scope[0].office_elsewhere,
      false,
      'a seat in one org must not read as office in another',
    )
  })

  await test('office requests: any member raises, peers support, office decides', async () => {
    const { rows } = await asUser(u.mtech, () =>
      client.query(
        `insert into public.office_requests
           (title, description, category, requested_by, needed_by, estimated_cost)
         values ('Purchase a whiteboard', 'The seminar room whiteboard is damaged and needs replacement.',
                 'procurement', $1, '2027-12-01', 4500)
         returning id, ref`,
        [u.mtech],
      ),
    )
    const requestId = rows[0].id
    assert.match(rows[0].ref, /^CQST\/REQ\/\d{4}\/\d{4}$/)

    assert.equal(
      (await asUser(u.profAdvisor, () =>
        client.query(`select id from public.office_requests where id = $1`, [requestId]),
      )).rowCount,
      1,
    )

    const support = await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.office_request_supporters (request_id, user_id, comment)
         values ($1, $2, 'Needed for the weekly group meeting.') returning id`,
        [requestId, u.profAdvisor],
      ),
    )
    assert.equal(support.rowCount, 1)

    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.office_request_supporters (request_id, user_id) values ($1, $2)`,
          [requestId, u.profAdvisor],
        ),
      ),
    )

    const decision = await asUser(u.office, () =>
      client.query(
        `update public.office_requests
            set status = 'approved', office_note = 'Approved in the monthly office review.',
                decided_by = $2, decided_at = now()
          where id = $1 returning id`,
        [requestId, u.office],
      ),
    )
    assert.equal(decision.rowCount, 1)
  })

  await test('leave bridge exemption: accepted weekend days are excluded from the chargeable total', async () => {
    const { rows } = await client.query(
      `insert into public.leave_requests
         (applicant_id, leave_type, starts_on, ends_on, reason, status, current_stage, raised_by, on_behalf_of)
       values ($1, 'personal', '2027-08-06', '2027-08-09', 'Weekend bridge test', 'approved', 0, $1, $1)
       returning id, total_days`,
      [u.mtech],
    )
    assert.equal(Number(rows[0].total_days), 4)

    await client.query(
      `update public.leave_requests
          set bridge_exempt_requested = true,
              office_exempt_weekends = true,
              exempt_days = 2
        where id = $1`,
      [rows[0].id],
    )
    const { rows: after } = await client.query(
      `select total_days from public.leave_requests where id = $1`,
      [rows[0].id],
    )
    assert.equal(Number(after[0].total_days), 2)

    const { rows: balanceRows } = await client.query(
      `select used_days from public.leave_balances where user_id = $1 and academic_year = '2027-28'`,
      [u.mtech],
    )
    assert.equal(Number(balanceRows[0].used_days), 2)
  })

  // ── 10b. Authority (0046): PI single stage, primary guide, freeze/window, TA ─
  await test('project PI decides a project member leave in one stage; chair and another professor are denied', async () => {
    // A project_staff member of `projectId` (PI = profAdvisor, Co-PI = profOther).
    await client.query(
      `insert into public.project_members (project_id, user_id, member_role, status, approved_by, approved_at)
       values ($1, $2, 'jrf', 'active', $3, now())
       on conflict (project_id, user_id) do update set status = 'active', member_role = 'jrf'`,
      [projectId, u.projStaff, u.profAdvisor],
    )

    const { rows: leaveRows } = await asUser(u.projStaff, () =>
      client.query(
        `insert into public.leave_requests
           (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'RLS PI authority check', 'draft', $1, $1)
         returning id`,
        [u.projStaff, seasonDate(120), seasonDate(121)],
      ),
    )
    const leaveId = leaveRows[0].id

    const submitted = await asUser(u.projStaff, () =>
      client.query(`select public.submit_leave($1) as payload`, [leaveId]),
    )
    assert.equal(submitted.rows[0].payload.status, 'advisor_review')

    // The chair is not in the project chain.
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(`select public.decide_leave($1, 'approve', 'Chair out-of-chain attempt')`, [
          leaveId,
        ]),
      ),
    )

    // A professor who is not the lead of that project is denied too.
    await expectDeny(() =>
      asUser(u.profDelegate, () =>
        client.query(`select public.decide_leave($1, 'approve', 'Non-lead professor attempt')`, [
          leaveId,
        ]),
      ),
    )

    // Direct closing is refused; only the RPC may move the chain.
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `update public.leave_requests
              set status = 'approved', current_stage = 1, decided_at = now()
            where id = $1`,
          [leaveId],
        ),
      ),
    )

    // The PI closes it at stage 1 (no chair_review step).
    const decidedPayload = await asUser(u.profAdvisor, () =>
      client.query(
        `select public.decide_leave($1, 'approve', 'Project travel approved by the PI') as payload`,
        [leaveId],
      ),
    )
    assert.equal(decidedPayload.rows[0].payload.status, 'approved')

    const { rows: decided } = await client.query(
      `select status, current_stage from public.leave_requests where id = $1`,
      [leaveId],
    )
    assert.equal(decided[0].status, 'approved')
    assert.equal(Number(decided[0].current_stage), 1)
  })

  await test('co-guide reads the record but cannot decide; primary guide can', async () => {
    // A second, non-primary advisor for the PhD scholar.
    await client.query(
      `insert into public.advisor_assignments (student_id, advisor_id, is_primary, created_by)
       values ($1, $2, false, $3)`,
      [u.phd, u.profOther, u.office],
    )

    const { rows: claimRows } = await client.query(
      `insert into public.claims
         (claimant_id, raised_by, on_behalf_of, title, incurred_on, kind, scheme,
          route, stage, status, submitted_at)
       values ($1, $1, $1, 'RLS co-guide claim', '2026-11-01', 'contingency', 'RLS',
               'guide_chair', 1, 'submitted', now())
       returning id`,
      [u.phd],
    )
    const claimId = claimRows[0].id

    // Co-guide keeps read access (0046 viewer helper).
    const { rows: visible } = await asUser(u.profOther, () =>
      client.query(`select id from public.claims where id = $1`, [claimId]),
    )
    assert.equal(visible.length, 1)

    // Co-guide cannot record the stage-1 decision.
    await expectDeny(() =>
      asUser(u.profOther, () =>
        client.query(
          `insert into public.claim_approvals (claim_id, stage, approver_id, decision, comments)
           values ($1, 1, $2, 'approve', 'Co-guide attempt')`,
          [claimId, u.profOther],
        ),
      ),
    )

    // The primary guide can.
    await asUser(u.profAdvisor, () =>
      client.query(
        `insert into public.claim_approvals (claim_id, stage, approver_id, decision, comments)
         values ($1, 1, $2, 'approve', 'Primary guide recommendation')`,
        [claimId, u.profAdvisor],
      ),
    )
  })

  await test('a frozen leave module denies draft insert, submission and decision', async () => {
    // Raise one request through the RPC before the freeze, so the decision path
    // has a live row to be refused.
    const { rows: liveRows } = await asUser(u.projStaff, () =>
      client.query(
        `insert into public.leave_requests
           (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'Frozen decision attempt', 'draft', $1, $1)
         returning id`,
        [u.projStaff, seasonDate(140), seasonDate(141)],
      ),
    )
    await asUser(u.projStaff, () =>
      client.query(`select public.submit_leave($1)`, [liveRows[0].id]),
    )

    // A draft raised before the freeze, for the submission-deny path.
    const { rows: draftRows } = await asUser(u.projStaff, () =>
      client.query(
        `insert into public.leave_requests
           (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
         values ($1, 'personal', $2, $3, 'Frozen submission attempt', 'draft', $1, $1)
         returning id`,
        [u.projStaff, seasonDate(160), seasonDate(161)],
      ),
    )

    await client.query(
      `insert into public.freeze_windows
         (scope_type, scope_id, module, starts_at, ends_at, frozen_at, active, created_by)
       values ('individual', $1, 'leave', now() - interval '1 hour', now() + interval '1 day',
               now(), true, $2)`,
      [u.projStaff, u.office],
    )

    // The office freeze policy refuses a new draft from the browser.
    await expectDeny(() =>
      asUser(u.projStaff, () =>
        client.query(
          `insert into public.leave_requests
             (applicant_id, leave_type, starts_on, ends_on, reason, status, raised_by, on_behalf_of)
           values ($1, 'personal', $2, $3, 'Frozen draft attempt', 'draft', $1, $1)`,
          [u.projStaff, seasonDate(180), seasonDate(181)],
        ),
      ),
    )

    // submit_leave() refuses while the module is frozen.
    await expectDeny(() =>
      asUser(u.projStaff, () =>
        client.query(`select public.submit_leave($1)`, [draftRows[0].id]),
      ),
    )

    // decide_leave() refuses the PI's decision while frozen.
    await expectDeny(() =>
      asUser(u.profAdvisor, () =>
        client.query(`select public.decide_leave($1, 'approve', 'Frozen decision attempt')`, [
          liveRows[0].id,
        ]),
      ),
    )
  })

  await test('a closed claim cycle and a closed DC review window deny submission', async () => {
    const year = new Date().getFullYear()

    await client.query(
      `insert into public.claim_cycles (year, opens_on, closes_on, scope_type, scope_id, created_by)
       values ($1, current_date - 30, current_date - 1, 'individual', $2, $3)
       on conflict do nothing`,
      [year, u.mtech, u.office],
    )

    await expectDeny(() =>
      asUser(u.mtech, () =>
        client.query(
          `insert into public.claims
             (claimant_id, raised_by, on_behalf_of, title, incurred_on, kind, scheme,
              route, stage, status, submitted_at)
           values ($1, $1, $1, 'Late claim attempt', current_date, 'contingency', 'RLS',
                   'guide_chair', 1, 'submitted', now())`,
          [u.mtech],
        ),
      ),
    )

    await client.query(
      `insert into public.review_cycles (year, kind, opens_on, closes_on, created_by)
       values ($1, 'dc', current_date - 30, current_date - 1, $2)
       on conflict do nothing`,
      [year, u.office],
    )

    await expectDeny(() =>
      asUser(u.phd, () =>
        client.query(
          `insert into public.scholar_progress_reports
             (scholar_id, period_label, summary, status)
           values ($1, 'Jul - Dec 2026', 'Late progress report attempt', 'submitted')`,
          [u.phd],
        ),
      ),
    )
  })

  await test('TA incharge signs off only their own proposed duty; office allocates', async () => {
    const { rows: inchargeRows } = await client.query(
      `insert into public.ta_incharge_assignments (holder_id, starts_on, created_by)
       values ($1, current_date, $2) returning id`,
      [u.profOther, u.office],
    )
    const inchargeId = inchargeRows[0].id

    // Office allocates a duty as `proposed`.
    const { rows: dutyRows } = await asUser(u.office, () =>
      client.query(
        `insert into public.ta_duties
           (scholar_id, incharge_id, duty_type, title, starts_on, ends_on, hours, status, created_by)
         values ($1, $2, 'semester', 'RLS lab duty', current_date, current_date + 30, 8,
                 'proposed', $3)
         returning id`,
        [u.mtech, inchargeId, u.office],
      ),
    )
    const dutyId = dutyRows[0].id

    const { rows: secondRows } = await client.query(
      `insert into public.ta_duties
         (scholar_id, incharge_id, duty_type, title, starts_on, ends_on, hours, status, created_by)
       values ($1, $2, 'semester', 'RLS second duty', current_date, current_date + 30, 8,
               'proposed', $3)
       returning id`,
      [u.phd, inchargeId, u.office],
    )

    // A professor who is not the incharge cannot sign it off.
    await expectNoRows(() =>
      asUser(u.profAdvisor, () =>
        client.query(
          `update public.ta_duties set status = 'approved', approved_by = $1, approved_at = now()
            where id = $2`,
          [u.profAdvisor, secondRows[0].id],
        ),
      ),
    )

    // The live incharge approves their own proposed duty.
    await asUser(u.profOther, () =>
      client.query(
        `update public.ta_duties set status = 'approved', approved_by = $1, approved_at = now()
          where id = $2`,
        [u.profOther, dutyId],
      ),
    )

    const { rows: approved } = await client.query(
      `select status, approved_by from public.ta_duties where id = $1`,
      [dutyId],
    )
    assert.equal(approved[0].status, 'approved')
    assert.equal(approved[0].approved_by, u.profOther)
  })

  // ── 11. RPCs: leave_balance_for & transfer_chair ────────────────────────────
  await test('RPCs: blocked fails leave_balance_for (42501); transfer_chair is atomic with prof retention + audit_log', async () => {
    await expectDeny(() =>
      asUser(u.blocked, () => client.query(`select public.leave_balance_for($1)`, [u.blocked])),
    )
    await expectDeny(() =>
      asUser(u.chair, () =>
        client.query(`select public.transfer_chair($1, 'Self transfer attempt')`, [u.chair]),
      ),
    )

    // 0071: the office seat may not install a chair above its own authority.
    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(`select public.transfer_chair($1, 'Office chair attempt')`, [
            u.profAdvisor,
          ]),
        ),
      ['42501'],
    )

    await asUser(u.chair, () =>
      client.query(`select public.transfer_chair($1, 'Scheduled CQST chair rotation')`, [
        u.profAdvisor,
      ]),
    )

    // Outgoing chair gained the professor rank; incoming gained 'chair'
    const { rows: oldRoles } = await client.query(
      `select role_key from public.user_roles where user_id = $1`,
      [u.chair],
    )
    assert.ok(!oldRoles.some((r) => r.role_key === 'chair'))
    assert.ok(oldRoles.some((r) => r.role_key === 'prof'))

    const { rows: newRoles } = await client.query(
      `select role_key from public.user_roles where user_id = $1`,
      [u.profAdvisor],
    )
    assert.ok(newRoles.some((r) => r.role_key === 'chair'))

    // 0054 renamed the audit action and keys the row by the new seat, with the
    // incoming holder in `after`.
    const { rows: auditRows } = await client.query(
      `select action, after from public.audit_log
        where action = 'org.seat.transfer'
          and after->>'incoming_holder_id' = $1`,
      [u.profAdvisor],
    )
    assert.equal(auditRows.length, 1)
  })
  // ── 12. Platform completion (0066): account, org and break-glass lifecycle ──
  await test('account lifecycle: compare-and-set, suspension is platform-only, alumni is terminal and the chair is protected', async () => {
    const sp = nextSp()
    await client.query(`savepoint ${sp}`)

    try {
      const scholar = await seedUser(
        'rls-lifecycle-scholar@local.test',
        'RLS Lifecycle Scholar',
        'active',
        ['phd'],
      )

      const { rows: orgRows } = await client.query(
        `select id from public.org_units where code = 'CQST'`,
      )
      const orgId = orgRows[0].id
      await client.query(
        `insert into public.org_memberships
           (org_id, user_id, member_type, is_primary, status, effective_from)
         values ($1, $2, 'scholar', false, 'active', current_date)`,
        [orgId, scholar],
      )

      // Suspension is the platform role's decision, not the office's.
      await expectDeny(
        () =>
          asUser(u.office, () =>
            client.query(
              `select public.set_account_status($1, 'suspended', 'Office suspension attempt')`,
              [scholar],
            ),
          ),
        ['42501'],
      )

      // The office may hold, and the row is written with its audit entry.
      await asUser(u.office, () =>
        client.query(
          `select public.set_account_status($1, 'on_hold', 'Office hold with a reason')`,
          [scholar],
        ),
      )

      // A stale expected state is a compare-and-set failure, not a lost update.
      await expectDeny(
        () =>
          asUser(u.office, () =>
            client.query(
              `select public.set_account_status($1, 'blocked', 'Stale compare attempt', 'active')`,
              [scholar],
            ),
          ),
        ['40001'],
      )

      // The platform role suspends and reinstates.
      await asUser(u.superAdmin, () =>
        client.query(
          `select public.set_account_status($1, 'suspended', 'Platform suspension with a reason')`,
          [scholar],
        ),
      )
      await asUser(u.superAdmin, () =>
        client.query(
          `select public.set_account_status($1, 'active', null, 'suspended')`,
          [scholar],
        ),
      )

      // `u.profAdvisor` holds the live chair seat created by the transfer test
      // above; the office must not block the chair.
      await expectDeny(
        () =>
          asUser(u.office, () =>
            client.query(
              `select public.set_account_status($1, 'blocked', 'Office blocks the chair attempt')`,
              [u.profAdvisor],
            ),
          ),
        ['42501'],
      )

      // Alumni is a graduation of an active account, then terminal.
      await asUser(u.office, () =>
        client.query(
          `select public.set_account_status($1, 'alumni', 'Graduated after thesis defence')`,
          [scholar],
        ),
      )
      await expectDeny(
        () =>
          asUser(u.superAdmin, () =>
            client.query(
              `select public.set_account_status($1, 'active', 'Reopen an alumni account')`,
              [scholar],
            ),
          ),
        ['42501'],
      )

      const { rows: auditRows } = await client.query(
        `select after from public.audit_log
          where action = 'account.status.change'
            and entity_id = $1::text
          order by id desc
          limit 1`,
        [scholar],
      )
      assert.equal(auditRows.length, 1)
      assert.equal(auditRows[0].after.status, 'alumni')
      assert.equal(auditRows[0].after.reason, 'Graduated after thesis defence')
    } finally {
      await client.query(`rollback to savepoint ${sp}`)
      await client.query(`release savepoint ${sp}`)
    }
  })

  await test('organisation lifecycle: only a super admin changes state and the home org is protected', async () => {
    const { rows: cqstRows } = await client.query(
      `select id from public.org_units where code = 'CQST'`,
    )
    const cqstId = cqstRows[0].id

    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(`select public.set_org_active($1, false, 'Office retire attempt')`, [
            cqstId,
          ]),
        ),
      ['42501'],
    )

    await expectDeny(
      () =>
        asUser(u.superAdmin, () =>
          client.query(
            `select public.set_org_active($1, false, 'Retire the home organisation')`,
            [cqstId],
          ),
        ),
      ['22023'],
    )

    const { rows: orgRows } = await client.query(
      `insert into public.org_units (code, name, kind)
       values ('LIFE', 'Lifecycle Centre', 'centre') returning id`,
    )
    const orgId = orgRows[0].id

    await expectDeny(
      () =>
        asUser(u.superAdmin, () =>
          client.query(`select public.set_org_active($1, false, 'no')`, [orgId]),
        ),
      ['22023'],
    )

    await asUser(u.superAdmin, () =>
      client.query(
        `select public.set_org_active($1, false, 'Merged into the main centre')`,
        [orgId],
      ),
    )

    const { rows: after } = await client.query(
      `select active from public.org_units where id = $1`,
      [orgId],
    )
    assert.equal(after[0].active, false)

    const { rows: auditRows } = await client.query(
      `select action from public.audit_log
        where action = 'org.deactivate' and entity_id = $1::text`,
      [orgId],
    )
    assert.equal(auditRows.length, 1)
  })

  await test('break-glass: reasoned, time-bounded, super-admin-only and endable', async () => {
    await expectDeny(
      () =>
        asUser(u.office, () =>
          client.query(
            `select public.request_platform_break_glass('Office wants the leave queue', 15)`,
          ),
        ),
      ['42501'],
    )

    await expectDeny(
      () =>
        asUser(u.superAdmin, () =>
          client.query(`select public.request_platform_break_glass('short', 15)`),
        ),
      ['22023'],
    )

    await expectDeny(
      () =>
        asUser(u.superAdmin, () =>
          client.query(
            `select public.request_platform_break_glass('A valid reason for access', 3)`,
          ),
        ),
      ['22023'],
    )

    const { rows: granted } = await asUser(u.superAdmin, () =>
      client.query(
        `select public.request_platform_break_glass('Investigating a leave data issue', 30) as expires`,
      ),
    )
    assert.ok(new Date(granted[0].expires) > new Date())

    const { rows: active } = await asUser(u.superAdmin, () =>
      client.query(`select app.platform_break_glass_active() as active`),
    )
    assert.equal(active[0].active, true)

    await asUser(u.superAdmin, () =>
      client.query(`select public.end_platform_break_glass()`),
    )

    const { rows: ended } = await asUser(u.superAdmin, () =>
      client.query(`select app.platform_break_glass_active() as active`),
    )
    assert.equal(ended[0].active, false)
  })
} finally {
  await client.query('rollback').catch(() => {})
  try {
    await client.query(
      `insert into public.user_roles (id, user_id, role_key, scope, granted_by, granted_at, expires_at)
       select id, user_id, role_key, scope, granted_by, granted_at, expires_at from _rls_chair_backup
       on conflict do nothing`,
    )
    await client.query(`drop table if exists _rls_chair_backup`)
    await cleanup()
  } catch {
    // Best-effort cleanup; a failed assertion should still surface.
  }
  await client.end()
}

process.stdout.write(`\nRLS suite summary: ${passed} passed, ${failed} failed\n\n`)
if (failed > 0) process.exit(1)
