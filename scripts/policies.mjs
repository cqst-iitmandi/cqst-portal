#!/usr/bin/env node
/** Prints RLS policies for the given tables. Read-only. */
import pg from 'pg'

const { Client } = pg
const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: false },
})

await client.connect()

for (const name of process.argv.slice(2)) {
  const { rows } = await client.query(
    `select policyname, cmd, roles::text as roles, qual, with_check
       from pg_policies where schemaname='public' and tablename=$1 order by policyname`,
    [name],
  )
  console.log(`## ${name} (${rows.length})`)
  for (const r of rows) {
    console.log(`   [${r.cmd}] ${r.policyname}`)
    if (r.qual) console.log(`     using: ${String(r.qual).slice(0, 300)}`)
    if (r.with_check) console.log(`     check: ${String(r.with_check).slice(0, 300)}`)
  }
}

await client.end()
