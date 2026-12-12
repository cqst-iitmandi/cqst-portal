#!/usr/bin/env node
/**
 * Applies raw SQL files to a Postgres database, one file at a time.
 *
 *   DATABASE_URL="postgresql://..." node scripts/apply-sql.mjs file.sql [more.sql]
 *
 * Used to apply migrations to a hosted Supabase project when the CLI is not
 * linked. Each file is executed as a single simple-query batch so `DO` blocks
 * and transaction-free DDL behave exactly as they do in the SQL editor.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'

const { Client } = pg

const url = process.env.DATABASE_URL
const files = process.argv.slice(2)

if (!url) {
  console.error('DATABASE_URL is not set.')
  process.exit(1)
}

if (files.length === 0) {
  console.error('Pass one or more .sql files.')
  process.exit(1)
}

const client = new Client({
  connectionString: url,
  // Local Docker Postgres has no TLS; hosted Supabase presents a valid CA chain.
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: true },
  application_name: 'cqst-portal-migrate',
})

try {
  await client.connect()
  console.log('connected\n')

  for (const file of files) {
    const path = resolve(file)
    const sql = readFileSync(path, 'utf8')
    process.stdout.write(`→ ${file} (${(sql.length / 1024).toFixed(1)} KB)\n`)
    await client.query(sql)
    process.stdout.write('  ✓ applied\n')
  }

  console.log('\nall files applied')
} catch (error) {
  console.error('\n✗ failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
}
