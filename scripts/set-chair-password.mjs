import { randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SECRET_KEY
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
  console.error(listError.message)
  process.exit(1)
}

const user = listed.users.find((candidate) => candidate.email?.toLowerCase() === email)
if (!user) {
  console.error('chair auth user not found')
  process.exit(1)
}

// Readable but strong: 4 groups of 4 from an unambiguous alphabet + a symbol.
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const bytes = randomBytes(16)
let body = ''
for (const byte of bytes) body += alphabet[byte % alphabet.length]
const password = `${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}!`

const { error } = await admin.auth.admin.updateUserById(user.id, { password })
if (error) {
  console.error('update:', error.message)
  process.exit(1)
}

// Make sure the chair profile and role are intact after any later reset.
await admin.from('profiles').upsert(
  {
    id: user.id,
    email,
    full_name: 'Chairperson, CQST',
    display_name: 'Chairperson',
    role_title: 'Chairperson, CQST',
    department: 'CQST',
    affiliation: 'cqst',
    status: 'active',
  },
  { onConflict: 'id' },
)

console.log('Chair login')
console.log('  URL:      http://172.18.72.31:3000/login')
console.log('  Email:    ' + email)
console.log('  Password: ' + password)
console.log('Change it after the first sign-in; MFA enrolment follows.')
