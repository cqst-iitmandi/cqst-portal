import { Client } from 'pg'

const table = process.argv[2]
const c = new Client({
  connectionString:
    process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
})
await c.connect()
const r = await c.query(
  'select policyname, permissive, roles, cmd, qual, with_check from pg_policies where tablename = $1 order by policyname',
  [table],
)
for (const row of r.rows) {
  console.log(`\n[${row.cmd}] ${row.policyname} (${row.permissive}) roles=${row.roles}`)
  console.log('  using:', row.qual)
  if (row.with_check) console.log('  check:', row.with_check)
}
await c.end()
