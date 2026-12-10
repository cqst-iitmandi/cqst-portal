#!/usr/bin/env node
/**
 * One-off bulk account creation for CQST scholars.
 *
 *   node --env-file=.env.production scripts/bulk-create-students.mjs
 *
 * Idempotent: an existing auth user is skipped, never reset. Each new account
 * gets a random temporary password, the `phd` or `mtech` role based on programme,
 * a profile carrying the roll number and programme, and one email containing the
 * credentials and the portal access instructions.
 */
import { randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import nodemailer from 'nodemailer'

const STUDENTS = [
  { roll: 'D23183', name: 'Mohit', program: 'PhD Regular' },
  { roll: 'D25184', name: 'Simrat Pal Singh', program: 'PhD Regular' },
  { roll: 'D23185', name: 'Apurav', program: 'PhD Regular' },
  { roll: 'D24117', name: 'Vishal', program: 'PhD Regular' },
  { roll: 'D24249', name: 'Akshat Singh', program: 'PhD Regular' },
  { roll: 'D25062', name: 'Dhananjay Ghosh', program: 'PhD Regular' },
  { roll: 'S25046', name: 'Mitanshu Khanchandani', program: 'M.Tech by Research' },
  { roll: 'S25047', name: 'Abhinav Dogra', program: 'M.Tech by Research' },
  { roll: 'D25156', name: 'Mohit Dhank', program: 'PhD Regular' },
  { roll: 'D25157', name: 'Shaurya Sharma', program: 'PhD Regular' },
  { roll: 'D25159', name: 'Tulsi Songara', program: 'PhD Regular' },
  {
    roll: 'S26072',
    name: 'DANDU S N VENKATA PAVAN RAGHAVENDRA VARMA',
    program: 'M.Tech (R), QST',
  },
  { roll: 'D26073', name: 'Yash', program: 'PhD' },
  { roll: 'D26074', name: 'Bhavya', program: 'PhD' },
  { roll: 'D26102', name: 'Rishabh Sharma', program: 'PhD (IDP)' },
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

const HOSTNAME = 'http://cqst.local'
const FALLBACK = 'http://172.18.72.31:3000'

function body(name, email, password) {
  const access = `
How to open the portal
Preferred: ${HOSTNAME}
Backup:    ${FALLBACK}

Campus routers do not pass the .local name between VLANs. Add one line to your laptop once:

Windows (PowerShell as Administrator):
Add-Content -Path "$env:windir\\System32\\drivers\\etc\\hosts" -Value "\`n172.18.72.31\`tcqst.local"

macOS / Linux:
echo "172.18.72.31 cqst.local" | sudo tee -a /etc/hosts

Until port 80 is served, use ${FALLBACK} or ${HOSTNAME}:3000.`

  return {
    text:
      `Hello ${name},\n\nYour CQST Portal account has been created.\n\n` +
      `Email: ${email}\nTemporary password: ${password}\n\n` +
      `Sign in at ${HOSTNAME}/login (or ${FALLBACK}/login) and change the password immediately.\n` +
      `Your roll number is already on your profile; you may edit your name and title there.\n` +
      access,
    html: `
      <p>Hello ${name},</p>
      <p>Your <strong>CQST Portal</strong> account has been created.</p>
      <p><strong>Email:</strong> ${email}<br>
      <strong>Temporary password:</strong> <code>${password}</code></p>
      <p>Sign in at <a href="${HOSTNAME}/login">${HOSTNAME}/login</a>
      (or <a href="${FALLBACK}/login">${FALLBACK}/login</a>) and change the password immediately.</p>
      <p>Your roll number is on your profile; you may edit your name and title there.</p>
      <hr>
      <p><strong>How to open the portal</strong><br>
      Preferred: <a href="${HOSTNAME}">${HOSTNAME}</a><br>
      Backup: <a href="${FALLBACK}">${FALLBACK}</a></p>
      <p>Campus routers do not pass the .local name between VLANs. Add one line to your laptop once:</p>
      <p><strong>Windows (PowerShell as Administrator):</strong></p>
      <pre>Add-Content -Path "$env:windir\\System32\\drivers\\etc\\hosts" -Value "\`n172.18.72.31\`tcqst.local"</pre>
      <p><strong>macOS / Linux:</strong></p>
      <pre>echo "172.18.72.31 cqst.local" | sudo tee -a /etc/hosts</pre>
      <p>Until port 80 is served, use ${FALLBACK} or ${HOSTNAME}:3000.</p>
    `,
  }
}

let created = 0
let skipped = 0
let failed = 0

for (const student of STUDENTS) {
  const email = `${student.roll.toLowerCase()}@students.iitmandi.ac.in`
  const password = `${randomBytes(9).toString('base64url')}Aa1!`

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: student.name, roll_number: student.roll },
  })

  if (error || !data.user) {
    if (/already|registered|exists/i.test(error?.message ?? '')) {
      console.log(`SKIP  ${student.roll} ${email} (exists)`)
      skipped += 1
      continue
    }
    console.log(`FAIL  ${student.roll} ${email} (${error?.message})`)
    failed += 1
    continue
  }

  const id = data.user.id

  const { error: profileError } = await admin.from('profiles').upsert(
    {
      id,
      email,
      full_name: student.name,
      roll_number: student.roll,
      role_title: student.program,
      status: 'active',
      consent_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  )

  if (profileError) {
    console.log(`FAIL  ${student.roll} profile: ${profileError.message}`)
    failed += 1
    continue
  }

  const roleKey = /m\.?tech/i.test(student.program) ? 'mtech' : 'phd'

  const { error: roleError } = await admin.from('user_roles').insert({
    user_id: id,
    role_key: roleKey,
    granted_by: null,
  })

  if (roleError) {
    console.log(`FAIL  ${student.roll} role: ${roleError.message}`)
    failed += 1
    continue
  }

  try {
    const content = body(student.name, email, password)
    await mailer.sendMail({
      from: `"CQST Portal" <${user}>`,
      to: email,
      subject: 'Your CQST Portal account',
      text: content.text,
      html: content.html,
    })
    console.log(`OK    ${student.roll} ${email} (mail sent)`)
    created += 1
  } catch (mailError) {
    console.log(`MAIL-FAIL ${student.roll} ${email} — ${mailError.message}`)
    failed += 1
  }

  await new Promise((resolve) => setTimeout(resolve, 1200))
}

console.log(`\ncreated=${created} skipped=${skipped} failed=${failed}`)
