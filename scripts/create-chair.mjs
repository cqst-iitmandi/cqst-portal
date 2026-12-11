import { createClient } from '@supabase/supabase-js'
import nodemailer from 'nodemailer'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SECRET_KEY
const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://172.18.72.31:3000'
const email = 'chaircqst@iitmandi.ac.in'

if (!url || !key) {
  console.error('missing Supabase env')
  process.exit(1)
}

const admin = createClient(url, key, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const { data: listed, error: listError } = await admin.auth.admin.listUsers({ perPage: 1000 })
if (listError) {
  console.error('listUsers:', listError.message)
  process.exit(1)
}

let user = listed.users.find((candidate) => candidate.email?.toLowerCase() === email)
if (!user) {
  const created = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: 'Chairperson, CQST' },
  })
  if (created.error || !created.data.user) {
    console.error('createUser:', created.error?.message ?? 'no user')
    process.exit(1)
  }
  user = created.data.user
  console.log('created chair auth user', user.id)
} else {
  console.log('chair auth user already exists', user.id)
}

const { error: profileError } = await admin.from('profiles').upsert(
  {
    id: user.id,
    email,
    full_name: 'Chairperson, CQST',
    display_name: 'Chairperson',
    role_title: 'Chairperson, CQST',
    department: 'CQST',
    affiliation: 'cqst',
    status: 'active',
    group_id: null,
    ta_guide_id: null,
    consent_at: new Date().toISOString(),
  },
  { onConflict: 'id' },
)
if (profileError) {
  console.error('profile:', profileError.message)
  process.exit(1)
}

await admin.from('user_roles').delete().eq('user_id', user.id)
const { error: roleError } = await admin.from('user_roles').insert({
  user_id: user.id,
  role_key: 'chair',
  granted_by: null,
})
if (roleError) {
  console.error('role:', roleError.message)
  process.exit(1)
}
console.log('chair profile and role are in place')

const link = await admin.auth.admin.generateLink({
  type: 'recovery',
  email,
  options: { redirectTo: `${appUrl}/reset-password` },
})

const actionLink = link.data.properties?.action_link
if (link.error || !actionLink) {
  console.error('generateLink:', link.error?.message ?? 'no link')
  process.exit(1)
}

const gmailUser = process.env.GMAIL_USER
const gmailPass = process.env.GMAIL_APP_PASSWORD
if (!gmailUser || !gmailPass) {
  console.log('No Gmail credentials; recovery link generated but not emailed.')
  process.exit(0)
}

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: gmailUser, pass: gmailPass },
})

const info = await transporter.sendMail({
  from: `"CQST Portal" <${gmailUser}>`,
  to: email,
  subject: 'CQST Portal chair account - set your password',
  text: `Your CQST chair account is ready. Choose a password with this single-use link:\n\n${actionLink}\n\nIf you did not expect this, ignore the message.`,
  html: `<p>Your CQST chair account is ready.</p><p><a href="${actionLink}">Choose a password</a> with this single-use link.</p><p>If you did not expect this, ignore the message.</p>`,
})

console.log('recovery email sent:', info.messageId)
