import { Client } from 'pg'

const c = new Client({ connectionString: process.env.DATABASE_URL })
await c.connect()

const fn = (await c.query("select pg_get_functiondef('app.compute_leave_days'::regproc) as d")).rows[0].d
console.log('trigger aware of exempt_days:', fn.includes('exempt_days'))

const triggers = (
  await c.query(
    "select tgname from pg_trigger where tgrelid = 'public.leave_requests'::regclass and not tgisinternal order by tgname",
  )
).rows
console.log('triggers:', triggers.map((r) => r.tgname).join(', '))

await c.end()
