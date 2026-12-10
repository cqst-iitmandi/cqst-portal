#!/usr/bin/env node
/**
 * Corrects two roll numbers, resends apologies, and backfills the admission
 * fields (joining date, funding source) on every scholar profile.
 *
 *   node --env-file=.env.production scripts/fix-student-accounts.mjs
 *
 * Idempotent: deletion tolerates a missing user, creation skips an existing
 * one, and profile updates are plain upserts.
 */
import { randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import nodemailer from 'nodemailer'

const WRONG = ['d26073@students.iitmandi.ac.in', 'd25184@students.iitmandi.ac.in']

const CORRECT = [
  { roll: 'D26075', name: 'Yash', program: 'PhD', joined: '2026-08-03', funding: 'HTRA' },
  { roll: 'D23184', name: 'Simrat Pal Singh', program: 'PhD Regular', joined: '2023-11-03', funding: 'HTRA' },
]

const ALL = [
  ['D23183', 'Mohit', 'PhD Regular', '2023-11-03'],
  ['D23184', 'Simrat Pal Singh', 'PhD Regular', '2023-11-03'],
  ['D23185', 'Apurav', 'PhD Regular', '2023-11-03'],
  ['D24117', 'Vishal', 'PhD Regular', '2024-08-07'],
  ['D24249', 'Akshat Singh', 'PhD Regular', '2025-01-27'],
  ['D25062', 'Dhananjay Ghosh', 'PhD Regular', '2025-08-02'],
  ['S25046', 'Mitanshu Khanchandani', 'M.Tech by Research', '2025-08-06'],
  ['S25047', 'Abhinav Dogra', 'M.Tech by Research', '2025-08-01'],
  ['D25156', 'Mohit Dhank', 'PhD Regular', '2026-01-05'],
  ['D25157', 'Shaurya Sharma', 'PhD Regular', '2026-01-05'],
  ['D25159', 'Tulsi Songara', 'PhD Regular', '2026-01-05'],
  ['S26072', 'DANDU S N VENKATA PAVAN RAGHAVENDRA VARMA', 'M.Tech (R), QST', '2026-08-03'],
  ['D26075', 'Yash', 'PhD', '2026-08-03'],
  ['D26074', 'Bhavya', 'PhD', '2026-08-03'],
  ['D26102', 'Rishabh Sharma', 'PhD (IDP)', '2026-08-03'],
]

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const secret = process.env.SUPABASE_SECRET_KEY ?? process.env.SERVICE_ROLE_KEY
const user = process.env.GMAIL_USER
const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '')

if (!secret || !user || !pass) {
  console.error('SUPABASE_SECRET_KEY, GMAIL_USER and GMAIL_APP_PASSWORD are required.')
  process.exit(1)
}

const admin = createClient(url, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const mailer = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  auth: { user, pass },
})

async function findUser(email) {
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
  return data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null
}

async function send(to, subject, text, html) {
  await mailer.sendMail({ from: `"CQST Portal" <${user}>`, to, subject, text, html })
}

// 1. Remove the two wrongly numbered accounts and apologise.
for (const email of WRONG) {
  const found = await findUser(email)
  if (found) {
    await admin.auth.admin.deleteUser(found.id)
    console.log(`DELETED ${email}`)
  } else {
    console.log(`absent  ${email}`)
  }

  await send(
    email,
    'CQST Portal — account created in error',
    'An account was created with this address by mistake because of an incorrect roll number.\n' +
      'It has been deleted, and any credentials sent earlier should be ignored.\n' +
      'No action is needed from you. We apologise for the confusion.',
    '<p>An account was created with this address by mistake because of an incorrect roll number.</p>' +
      '<p>It has been <strong>deleted</strong>, and any credentials sent earlier should be ignored.</p>' +
      '<p>No action is needed from you. We apologise for the confusion.</p>',
  ).catch((error) => console.log(`apology failed for ${email}: ${error.message}`))
  console.log(`APOLOGY ${email}`)
}

// 2. Create the two correct accounts.
for (const student of CORRECT) {
  const email = `${student.roll.toLowerCase()}@students.iitmandi.ac.in`
  const existing = await findUser(email)

  if (existing) {
    console.log(`exists  ${email}`)
  } else {
    const password = `${randomBytes(9).toString('base64url')}Aa1!`
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: student.name, roll_number: student.roll },
    })

    if (error || !data.user) {
      console.log(`FAIL ${email}: ${error?.message}`)
      continue
    }

    await admin.from('profiles').upsert(
      {
        id: data.user.id,
        email,
        full_name: student.name,
        roll_number: student.roll,
        role_title: student.program,
        joined_on: student.joined,
        funding_source: student.funding,
        status: 'active',
        consent_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    )

    const roleKey = /m\.?tech/i.test(student.program) ? 'mtech' : 'phd'

    await admin.from('user_roles').insert({
      user_id: data.user.id,
      role_key: roleKey,
      granted_by: null,
    })

    await send(
      email,
      'Your CQST Portal account',
      `Hello ${student.name},\n\nYour CQST Portal account has been created.\n\n` +
        `Email: ${email}\nTemporary password: ${password}\n\n` +
        `Sign in at http://172.18.72.31:3000/login and change the password immediately.`,
      `<p>Hello ${student.name},</p><p>Your <strong>CQST Portal</strong> account has been created.</p>` +
        `<p><strong>Email:</strong> ${email}<br><strong>Temporary password:</strong> <code>${password}</code></p>` +
        `<p>Sign in at <a href="http://172.18.72.31:3000/login">http://172.18.72.31:3000/login</a> and change it immediately.</p>`,
    )

    console.log(`CREATED ${email} (mailed)`)
    await new Promise((r) => setTimeout(r, 1200))
  }
}

// 3. Backfill joining date and funding on every scholar profile.
for (const [roll, name, program, joined] of ALL) {
  const email = `${roll.toLowerCase()}@students.iitmandi.ac.in`
  const found = await findUser(email)
  if (!found) {
    console.log(`MISSING ${roll} ${email}`)
    continue
  }

  const { error } = await admin
    .from('profiles')
    .update({
      full_name: name,
      roll_number: roll,
      role_title: program,
      joined_on: joined,
      funding_source: 'HTRA',
    })
    .eq('id', found.id)

  const roleKey = /m\.?tech/i.test(program) ? 'mtech' : 'phd'
  if (roleKey === 'mtech') {
    await admin
      .from('user_roles')
      .update({ role_key: 'mtech' })
      .eq('user_id', found.id)
      .eq('role_key', 'phd')
  }

  console.log(error ? `UPDATE-FAIL ${roll}: ${error.message}` : `updated ${roll}`)
}

console.log('\ndone')
