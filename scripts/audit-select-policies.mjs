import pg from 'pg'
const c = new pg.Client({
  connectionString:
    process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
})
await c.connect()
const r = await c.query(`
  select tablename, policyname, qual
  from pg_policies
  where schemaname='public' and cmd='SELECT'
  order by tablename, policyname
`)
for (const row of r.rows) {
  console.log(`${row.tablename}.${row.policyname}`)
  console.log('   ', row.qual)
}
await c.end()
