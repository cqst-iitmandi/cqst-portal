#!/usr/bin/env node
/** One-off verification of the hosted schema. Read-only. */
import pg from 'pg'

const { Client } = pg
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
})

await client.connect()

const queries = [
  ['tables', `select count(*)::int as n from information_schema.tables where table_schema = 'public'`],
  ['rls forced', `select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity and c.relforcerowsecurity`],
  ['policies', `select count(*)::int as n from pg_policies where schemaname = 'public'`],
  ['roles', `select string_agg(key, ', ' order by rank desc) as v from public.roles`],
  ['leave types', `select count(*)::int as n from public.leave_types`],
  ['settings', `select count(*)::int as n from public.app_settings`],
  ['cron jobs', `select coalesce(string_agg(jobname || ' @ ' || schedule, ' | '), 'none — pg_cron off') as v from cron.job where jobname like 'cqst-%'`],
  ['buckets', `select string_agg(id || '(' || case when public then 'public' else 'private' end || ')', ', ' order by id) as v from storage.buckets`],
  ['auth users', `select count(*)::int as n from auth.users`],
]

for (const [label, sql] of queries) {
  try {
    const { rows } = await client.query(sql)
    console.log(`${label.padEnd(14)} ${Object.values(rows[0] ?? {})[0]}`)
  } catch (error) {
    console.log(`${label.padEnd(14)} error: ${error instanceof Error ? error.message : error}`)
  }
}

await client.end()
