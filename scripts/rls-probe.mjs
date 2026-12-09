#!/usr/bin/env node
/** Probes RLS as a given user. Development only. */
import pg from 'pg'

const { Client } = pg
const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: false },
})

const email = process.argv[2] ?? 'scholar@local.test'

await client.connect()

try {
  await client.query('begin')
  const { rows: who } = await client.query('select id from public.profiles where email=$1', [email])
  const uid = who[0]?.id
  if (!uid) throw new Error(`no profile for ${email}`)

  await client.query('select set_config($1, $2, true)', [
    'request.jwt.claims',
    JSON.stringify({ sub: uid, role: 'authenticated' }),
  ])
  await client.query('set local role authenticated')

  const { rows: auth } = await client.query('select auth.uid() as uid, auth.role() as role')
  console.log('auth:', auth[0])

  const { rows } = await client.query(
    `insert into public.leave_requests
       (applicant_id, leave_type, starts_on, ends_on, half_day_start, half_day_end,
        total_days, reason, status, current_stage, raised_by, on_behalf_of)
     values ($1, 'casual', '2026-12-20', '2026-12-21', false, false, 2,
             'rls probe reason', 'draft', 0, $1, $1)
     returning id, ref, status`,
    [uid],
  )
  console.log('insert ok:', rows[0])
} catch (error) {
  console.error('probe failed:', error.code, error.message)
} finally {
  await client.query('rollback').catch(() => {})
  await client.end()
}
