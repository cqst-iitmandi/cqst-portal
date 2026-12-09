#!/usr/bin/env node
/** Runs one SQL statement and prints rows. Development helper. */
import pg from 'pg'

const { Client } = pg
const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: false },
})

await client.connect()
const { rows } = await client.query(process.argv.slice(2).join(' '))
console.log(JSON.stringify(rows, null, 2))
await client.end()
