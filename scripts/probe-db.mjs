#!/usr/bin/env node
/**
 * Finds which Supabase pooler hosts this project.
 *
 *   DB_PASSWORD=... PROJECT_REF=... node scripts/probe-db.mjs
 *
 * The direct host is IPv6-only on newer projects, so a hosted migration has to
 * go through the Supavisor pooler. The pooler hostname encodes the region,
 * which the public API does not expose — hence this probe. A wrong region
 * answers "tenant/user not found"; the right one authenticates or reports a
 * password error.
 */

import pg from 'pg'

const { Client } = pg

const password = process.env.DB_PASSWORD
const ref = process.env.PROJECT_REF

if (!password || !ref) {
  console.error('DB_PASSWORD and PROJECT_REF are required.')
  process.exit(1)
}

const encoded = encodeURIComponent(password)

const regions = [
  'ap-south-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-northeast-1',
  'ap-northeast-2',
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-central-1',
  'eu-central-2',
  'eu-north-1',
  'sa-east-1',
  'af-south-1',
]

const candidates = regions.flatMap((region) => [
  `aws-0-${region}.pooler.supabase.com`,
  `aws-1-${region}.pooler.supabase.com`,
])

async function probe(host) {
  const client = new Client({
    connectionString: `postgresql://postgres.${ref}:${encoded}@${host}:5432/postgres`,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 6000,
    application_name: 'cqst-probe',
  })

  try {
    await client.connect()
    const { rows } = await client.query('select current_database() as db')
    return { host, ok: true, db: rows[0]?.db }
  } catch (error) {
    return { host, ok: false, message: error instanceof Error ? error.message : String(error) }
  } finally {
    await client.end().catch(() => {})
  }
}

const results = await Promise.all(candidates.map(probe))
const winner = results.find((r) => r.ok)

const distinct = new Map()
for (const result of results) {
  if (result.ok) continue
  const key = String(result.message).replace(/postgres\.[a-z0-9]+/i, 'postgres.<ref>')
  distinct.set(key, (distinct.get(key) ?? 0) + 1)
}

if (winner) {
  console.log(`✓ ${winner.host}  (db=${winner.db})`)
  console.log(`\nDATABASE_URL=postgresql://postgres.${ref}:<password>@${winner.host}:5432/postgres`)
  process.exit(0)
}

console.error('No pooler matched. Distinct errors:')
for (const [message, count] of distinct) console.error(`  ${count}× ${message}`)
console.error('\nCopy the exact string from Supabase Dashboard → Connect → Session pooler.')
process.exit(1)
