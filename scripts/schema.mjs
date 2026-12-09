#!/usr/bin/env node
/** Prints columns for the tables a module needs. Read-only. */
import pg from 'pg'

const { Client } = pg

const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: false },
})

const tables = process.argv.slice(2)

await client.connect()

for (const name of tables) {
  const { rows } = await client.query(
    `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = 'public' and table_name = $1
      order by ordinal_position`,
    [name],
  )

  if (rows.length === 0) {
    console.log(`## ${name} — MISSING`)
    continue
  }

  console.log(`## ${name}`)
  for (const row of rows) {
    const nullable = row.is_nullable === 'YES' ? 'null' : 'not null'
    console.log(`   ${row.column_name} ${row.data_type} ${nullable}`)
  }
}

await client.end()
