#!/usr/bin/env node
/**
 * Creates the first super administrator.
 *
 * Run once, against a freshly migrated project, before anyone signs in:
 *
 *   node --env-file=.env.local scripts/bootstrap-superadmin.mjs
 *
 * Required environment:
 *   SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 *   SUPABASE_SECRET_KEY, or the legacy SUPABASE_SERVICE_ROLE_KEY
 *   ADMIN_EMAIL
 *   ADMIN_PASSWORD      at least 12 characters
 *   ADMIN_NAME          optional
 *
 * Idempotent: re-running promotes the same account instead of failing.
 * This is the only row the bootstrap creates. Everything else is reference
 * data from supabase/seed.sql (roles, leave types, settings) which the app
 * cannot function without.
 */

import { createClient } from '@supabase/supabase-js'

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
const serviceKey =
  process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase()
const password = process.env.ADMIN_PASSWORD
const fullName = process.env.ADMIN_NAME?.trim() || 'CQST Administrator'

function fail(message) {
  console.error(`\n  ✗ ${message}\n`)
  process.exit(1)
}

if (!url) fail('SUPABASE_URL is not set.')
if (!serviceKey) fail('SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) is not set.')
if (!email) fail('ADMIN_EMAIL is not set.')
if (!password) fail('ADMIN_PASSWORD is not set.')

if (password.length < 12) {
  fail('ADMIN_PASSWORD must be at least 12 characters. Use a generated passphrase.')
}

if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  fail(`ADMIN_EMAIL does not look like an address: ${email}`)
}

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

async function findUserByEmail(target) {
  // The admin API pages at 1000; a fresh project has one page.
  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
  if (error) fail(`Could not list users: ${error.message}`)
  return data.users.find((user) => user.email?.toLowerCase() === target) ?? null
}

async function main() {
  console.log(`\n  CQST Portal · super administrator bootstrap`)
  console.log(`  Target: ${url}`)
  console.log(`  Account: ${email}\n`)

  let user = await findUserByEmail(email)

  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    })

    if (error || !data.user) {
      fail(`Could not create the auth user: ${error?.message ?? 'unknown error'}`)
    }

    user = data.user
    console.log('  ✓ auth user created and email marked confirmed')
  } else {
    console.log('  · auth user already exists — promoting instead of creating')
  }

  const { error: profileError } = await admin.from('profiles').upsert(
    {
      id: user.id,
      email,
      full_name: fullName,
      role_title: 'Super Administrator',
      status: 'active',
      consent_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  )

  if (profileError) fail(`Could not write the profile: ${profileError.message}`)
  console.log('  ✓ profile written')

  const { data: existingRole, error: roleLookupError } = await admin
    .from('user_roles')
    .select('id')
    .eq('user_id', user.id)
    .eq('role_key', 'super_admin')
    .maybeSingle()

  if (roleLookupError) fail(`Could not read roles: ${roleLookupError.message}`)

  if (existingRole) {
    console.log('  · super_admin role already granted')
  } else {
    const { error: roleError } = await admin.from('user_roles').insert({
      user_id: user.id,
      role_key: 'super_admin',
      granted_by: null,
    })

    if (roleError) fail(`Could not grant super_admin: ${roleError.message}`)
    console.log('  ✓ super_admin role granted')
  }

  console.log(`
  Done. Next steps:
    1. Sign in at /login with ${email}
    2. Change the password immediately (Profile → Security)
    3. Enable MFA — it is mandatory for this role
    4. Invite the chair and professors from /admin/users
`)
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error))
})
