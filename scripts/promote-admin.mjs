#!/usr/bin/env node
/**
 * Promotes an existing auth user to super_admin.
 *
 *   DATABASE_URL=... ADMIN_EMAIL=... node scripts/promote-admin.mjs
 *
 * The auth user must already exist (Dashboard → Authentication → Users, or the
 * bootstrap script). This writes the profile row and the role grant, and is
 * safe to re-run. It does not touch the password.
 */

import pg from 'pg'

const { Client } = pg

const url = process.env.DATABASE_URL
const email = process.env.ADMIN_EMAIL?.trim()
const fullName = process.env.ADMIN_NAME?.trim() || 'CQST Administrator'

if (!url) {
  console.error('DATABASE_URL is not set.')
  process.exit(1)
}
if (!email) {
  console.error('ADMIN_EMAIL is not set.')
  process.exit(1)
}

const client = new Client({
  connectionString: url,
  // Local Docker Postgres has no TLS; hosted Supabase presents a valid CA chain.
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: true },
  application_name: 'cqst-promote-admin',
})

try {
  await client.connect()

  const { rows: users } = await client.query(
    `select id, email, email_confirmed_at from auth.users where lower(email) = lower($1)`,
    [email],
  )

  if (users.length === 0) {
    console.error(`No auth user found for ${email}.`)
    console.error('Create it first: Dashboard → Authentication → Users → Add user (auto-confirm).')
    process.exit(1)
  }

  const user = users[0]
  console.log(`found auth user ${user.id}`)
  console.log(`  email confirmed: ${user.email_confirmed_at ? 'yes' : 'NO — confirm it first'}`)

  await client.query(
    `insert into public.profiles (id, email, full_name, role_title, status, consent_at)
     values ($1, $2, $3, 'Super Administrator', 'active', now())
     on conflict (id) do update
       set email     = excluded.email,
           full_name = excluded.full_name,
           role_title = excluded.role_title,
           status    = 'active',
           updated_at = now()`,
    [user.id, user.email, fullName],
  )
  console.log('  ✓ profile written')

  const { rows: existing } = await client.query(
    `select 1 from public.user_roles where user_id = $1 and role_key = 'super_admin'`,
    [user.id],
  )

  if (existing.length === 0) {
    await client.query(
      `insert into public.user_roles (user_id, role_key, granted_by)
       values ($1, 'super_admin', null)`,
      [user.id],
    )
    console.log('  ✓ super_admin granted')
  } else {
    console.log('  · super_admin already granted')
  }

  const { rows: check } = await client.query(
    `select r.key, r.rank from public.user_roles ur
     join public.roles r on r.key = ur.role_key
     where ur.user_id = $1 order by r.rank desc`,
    [user.id],
  )
  console.log(`  roles now: ${check.map((r) => `${r.key}(${r.rank})`).join(', ')}`)

  console.log('\nDone. Sign in at /login, then change the password and enable MFA.')
} catch (error) {
  console.error('\n✗ failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
}
