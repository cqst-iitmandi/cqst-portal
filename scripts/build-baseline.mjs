#!/usr/bin/env node
/**
 * Builds and validates `supabase/baseline/` — the squashed schema snapshot a
 * fresh CQST install applies instead of replaying `supabase/migrations/0001..NN`.
 *
 *   node scripts/build-baseline.mjs --check     # static validation, no database
 *   node scripts/build-baseline.mjs --dry-run   # check + the exact commands
 *   node scripts/build-baseline.mjs --generate  # needs Postgres + pg_dump
 *
 * Why a scratch database instead of `supabase db reset`: `db reset` destroys the
 * developer's local database, and a baseline must be reproducible in CI. This
 * script creates a throwaway database on the same cluster, installs a minimal
 * stand-in for the Supabase-managed `auth`/`storage` schemas (the migrations use
 * `auth.uid()`, `auth.users` and `storage.objects`/`foldername` only), applies
 * every migration in filename order plus `seed.sql`, asserts the fresh-install
 * invariants, dumps `public` + `app`, and drops the scratch database.
 *
 * Applied migrations are never edited or renumbered (docs/MIGRATION_CLEANUP.md
 * §3.1, §5.3). The baseline is additive: existing databases keep the linear
 * chain; new installs apply the baseline, then the migrations numbered above the
 * baseline's recorded head (`MANIFEST.json.head`).
 *
 * The dump never contains the shim: only `public` and `app` are exported.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const { Client } = pg

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations')
const SEED_PATH = join(ROOT, 'supabase', 'seed.sql')
const BASELINE_DIR = join(ROOT, 'supabase', 'baseline')

/** Reference tables a fresh install cannot run without (see plan §3.2 B6/§5.4). */
const SEED_TABLES = [
  'roles',
  'leave_types',
  'app_settings',
  'feature_flags',
  'org_units',
  'rooms',
]

/** Functions every policy or server action calls; absent means a broken squash. */
const REQUIRED_FUNCTIONS = [
  'app.can_access_portal',
  'app.is_member',
  'app.has_role',
  'app.default_org_id',
  'app.active_org_id',
  'app.is_org_member',
  'app.is_frozen',
  'public.transfer_chair',
]

/** Retired by `0047`; a baseline that resurrects them is wrong (plan Appendix B). */
const FORBIDDEN_OBJECTS = [
  'guard_one_live_chair',
  'one_live_chair',
  'user_roles_one_chair',
  'push_select_admin',
]

/**
 * Stand-in for the Supabase-managed schemas, applied inside the disposable
 * database only. It mirrors just the surface `supabase/migrations/` touches, so
 * the same script also runs against a plain PostgreSQL service container.
 */
const SUPABASE_SHIM = `
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end
$$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  raw_user_meta_data jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);
create or replace function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create or replace function auth.jwt() returns jsonb language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;

create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create or replace function storage.foldername(name text) returns text[] language sql immutable
as $$ select string_to_array(name, '/') $$;
`

/**
 * `0001_schema.sql` installs these into `public`; a `--schema=public` dump
 * omits CREATE EXTENSION, so the baseline has to restate them or `citext`
 * columns and `gin_trgm_ops`/`btree_gist` indexes fail on a clean database.
 */
const EXTENSION_PREAMBLE = `-- Extensions created by 0001_schema.sql; pg_dump omits them for a schema dump.
create extension if not exists pgcrypto   with schema public;
create extension if not exists citext     with schema public;
create extension if not exists btree_gist with schema public;
create extension if not exists pg_trgm    with schema public;
`

const GENESIS_HEADER = `-- =============================================================================
--  CQST Portal — generated baseline schema
--
--  DO NOT EDIT. Regenerate with:
--    node scripts/build-baseline.mjs --generate
--
--  Applies to a database that has the Supabase-managed schemas (auth, storage,
--  extensions) and no public/app objects. It is the squashed state of every
--  migration at MANIFEST.json.head — not a replay of history.
-- =============================================================================
`

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

function info(message) {
  console.log(message)
}

function warn(message) {
  console.warn(`! ${message}`)
}

function parseArgs(argv) {
  const options = {
    mode: 'check',
    dbUrl: process.env.BASELINE_DATABASE_URL ?? process.env.DATABASE_URL ?? null,
    pgDump: process.env.PG_DUMP ?? process.env.PGDUMP ?? 'pg_dump',
    out: BASELINE_DIR,
    keepScratch: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--check') options.mode = 'check'
    else if (arg === '--dry-run') options.mode = 'dry-run'
    else if (arg === '--generate') options.mode = 'generate'
    else if (arg === '--keep-scratch') options.keepScratch = true
    else if (arg === '--out') {
      const value = argv[++i]
      if (!value) fail('--out needs a directory')
      options.out = resolve(value)
    } else if (arg === '--db-url') {
      const value = argv[++i]
      if (!value) fail('--db-url needs a connection string')
      options.dbUrl = value
    } else if (arg === '--pg-dump') {
      const value = argv[++i]
      if (!value) fail('--pg-dump needs a command')
      options.pgDump = value
    } else if (arg === '--help' || arg === '-h') {
      info('usage: node scripts/build-baseline.mjs [--check|--dry-run|--generate]')
      info('       [--db-url <url>] [--pg-dump <command>] [--out <dir>] [--keep-scratch]')
      process.exit(0)
    } else {
      fail(`unknown argument: ${arg}`)
    }
  }

  return options
}

function loadMigrations() {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()

  const seen = new Map()
  const migrations = files.map((file) => {
    const version = file.slice(0, 4)
    if (!/^\d{4}$/.test(version)) fail(`migration without a numeric prefix: ${file}`)
    if (seen.has(version))
      fail(`duplicate migration version ${version}: ${seen.get(version)} and ${file}`)
    seen.set(version, file)
    return {
      version,
      file,
      path: join(MIGRATIONS_DIR, file),
      sql: readFileSync(join(MIGRATIONS_DIR, file), 'utf8'),
    }
  })

  if (migrations.length === 0) fail('no migrations found')

  return migrations
}

function loadBaseline(outDir) {
  if (!existsSync(outDir)) return []
  return readdirSync(outDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((file) => ({
      file,
      path: join(outDir, file),
      sql: readFileSync(join(outDir, file), 'utf8'),
    }))
}

function readManifest(outDir) {
  const path = join(outDir, 'MANIFEST.json')
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(
      `MANIFEST.json is not valid JSON: ${error instanceof Error ? error.message : error}`,
    )
  }
}

/** `insert into public.roles (...)` statements, wherever they live (seed or migration). */
function insertBlocks(sql, table) {
  const blocks = []
  const pattern = new RegExp(`insert\\s+into\\s+public\\.${table}\\b`, 'gi')
  let match
  while ((match = pattern.exec(sql)) !== null) {
    blocks.push(statementFrom(sql, match.index))
  }
  return blocks
}

/**
 * Takes the text from `start` up to the next top-level statement. Descriptions
 * contain semicolons (`Final authority on leave; creates ...`), so a naive split
 * on `;` truncates the VALUES list.
 */
function statementFrom(sql, start) {
  const lines = sql.slice(start).split('\n')
  const kept = [lines[0]]
  for (const line of lines.slice(1)) {
    if (
      /^(insert|update|delete|alter|create|drop|comment|grant|revoke|set|do|select|begin|commit|--)/i.test(
        line,
      )
    ) {
      break
    }
    kept.push(line)
  }
  return kept.join('\n')
}

/** First-column literals of a VALUES tuple: `('key', 'Label', ...)`. */
function quotedKeys(block) {
  return [...block.matchAll(/\(\s*'([a-z][a-z0-9_]*)'\s*,\s*'/g)].map((match) => match[1])
}

function requiredRoleKeys(migrations, seedSql) {
  const sql = [seedSql, ...migrations.map((migration) => migration.sql)].join('\n')
  const keys = new Set()
  for (const block of insertBlocks(sql, 'roles')) {
    for (const key of quotedKeys(block)) keys.add(key)
  }
  return [...keys].sort()
}

/**
 * Validates a set of SQL text against the fresh-install invariants. When the
 * baseline exists, `sql` is the baseline; while it is pending, the same rules
 * run against the migration chain + seed so the source stays honest.
 */
function inspectSql(sql, { requireRls }) {
  const errors = []
  const warnings = []

  const tables = [
    ...sql.matchAll(
      /create\s+table\s+(?:if\s+not\s+exists\s+)?public\."?([a-z0-9_]+)"?/gi,
    ),
  ].map((match) => match[1])

  if (requireRls) {
    for (const table of new Set(tables)) {
      const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const enable = new RegExp(
        `alter\\s+table\\s+(?:only\\s+)?public\\."?${escaped}"?\\s+enable\\s+row\\s+level\\s+security`,
        'i',
      )
      const force = new RegExp(
        `alter\\s+table\\s+(?:only\\s+)?public\\."?${escaped}"?\\s+force\\s+row\\s+level\\s+security`,
        'i',
      )
      if (!enable.test(sql))
        errors.push(`public.${table}: ENABLE ROW LEVEL SECURITY missing`)
      if (!force.test(sql))
        errors.push(`public.${table}: FORCE ROW LEVEL SECURITY missing`)
    }
  }

  for (const object of FORBIDDEN_OBJECTS) {
    const patterns = [
      new RegExp(
        `create\\s+(?:or\\s+replace\\s+)?function\\s+(?:app|public)\\.${object}\\b`,
        'i',
      ),
      new RegExp(
        `create\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${object}\\b`,
        'i',
      ),
      new RegExp(`create\\s+policy\\s+"?${object}"?\\s+on\\b`, 'i'),
      new RegExp(`create\\s+trigger\\s+${object}\\b`, 'i'),
    ]
    if (patterns.some((pattern) => pattern.test(sql))) {
      errors.push(`retired object resurrected: ${object} (plan Appendix B)`)
    }
  }

  return { errors, warnings, tables: [...new Set(tables)] }
}

function checkSources(migrations, seedSql) {
  const errors = []
  const warnings = []

  const sql = [seedSql, ...migrations.map((migration) => migration.sql)].join('\n')

  const roleKeys = requiredRoleKeys(migrations, seedSql)
  for (const key of [
    'super_admin',
    'chair',
    'prof',
    'office',
    'phd',
    'mtech',
    'project_staff',
  ]) {
    if (!roleKeys.includes(key)) errors.push(`base role missing from sources: ${key}`)
  }

  const roomBlocks = insertBlocks(sql, 'rooms')
  if (roomBlocks.length === 0)
    errors.push('no `insert into public.rooms` in migrations or seed')
  for (const room of ['Common Hall', 'Seminar Room']) {
    if (!roomBlocks.some((block) => block.includes(`'${room}'`))) {
      errors.push(`rooms seed missing: ${room}`)
    }
  }

  const orgBlocks = insertBlocks(sql, 'org_units')
  if (orgBlocks.length === 0)
    errors.push('no `insert into public.org_units` in migrations or seed')
  else if (!orgBlocks.some((block) => block.includes("'CQST'"))) {
    errors.push(
      "org_units seed missing: 'CQST' (app.default_org_id() returns NULL without it)",
    )
  }

  if (
    !/sql_paths\s*=\s*\["\.\/seed\.sql"\]/.test(
      readFileSync(join(ROOT, 'supabase', 'config.toml'), 'utf8'),
    )
  ) {
    warnings.push(
      'supabase/config.toml no longer seeds ./seed.sql; confirm the fresh-install path',
    )
  }

  return { errors, warnings, roleKeys }
}

function checkBaseline(baseline, migrations, seedSql) {
  const errors = []
  const warnings = []
  const notes = []
  const sql = baseline.map((file) => file.sql).join('\n')
  const inspected = inspectSql(sql, { requireRls: true })
  errors.push(...inspected.errors)

  for (const name of REQUIRED_FUNCTIONS) {
    const pattern = new RegExp(
      `create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replace('.', '\\.')}\\s*\\(`,
      'i',
    )
    if (!pattern.test(sql))
      errors.push(`required function missing from baseline: ${name}()`)
  }

  const roleKeys = requiredRoleKeys(migrations, seedSql)
  const baselineRoles = new Set(insertBlocks(sql, 'roles').flatMap(quotedKeys))
  const missingRoles = roleKeys.filter((key) => !baselineRoles.has(key))
  if (missingRoles.length > 0) {
    errors.push(`baseline is missing seeded roles: ${missingRoles.join(', ')}`)
  }

  if (!insertBlocks(sql, 'org_units').some((block) => block.includes("'CQST'"))) {
    errors.push('baseline is missing the CQST org_units seed')
  }

  const rooms = insertBlocks(sql, 'rooms')
  for (const room of ['Common Hall', 'Seminar Room']) {
    if (!rooms.some((block) => block.includes(`'${room}'`))) {
      errors.push(`baseline is missing the rooms seed: ${room}`)
    }
  }

  const tables = inspected.tables
  info(`  baseline tables: ${tables.length}`)
  notes.push(`${tables.length} public tables, ${roleKeys.length} seeded roles`)
  if (tables.length === 0) errors.push('baseline contains no CREATE TABLE statements')

  return { errors, warnings, notes }
}

function headOf(migrations) {
  const last = migrations[migrations.length - 1]
  return { version: last.version, file: last.file }
}

function fingerprint(sql) {
  return createHash('sha256').update(sql).digest('hex').slice(0, 12)
}

function printInstallPlan(head) {
  info('')
  info('Fresh install (one path only — never baseline + the full chain):')
  info('  1. create an empty Supabase database (auth/storage present, public/app empty)')
  info(
    '  2. psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0001_schema.sql',
  )
  info(
    '  3. psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0002_seed_reference.sql',
  )
  info(`  4. record applied history up to ${head.version} (fresh database only):`)
  info(
    '       npx supabase migration repair --status applied <version> ... --db-url "$DATABASE_URL"',
  )
  info('  5. apply only migrations ABOVE the baseline head:')
  info('       npx supabase db push --db-url "$DATABASE_URL"')
  info('')
  info('Applied-history warning:')
  info('  * never apply the baseline to a database that already ran migrations;')
  info('  * never edit, rename, delete or renumber an applied migration;')
  info(`  * supabase_migrations.schema_migrations must stay a prefix of this directory.`)
}

function printGeneratePlan(migrations, head) {
  info('')
  info(`Generate (currently would cut at ${head.version} — ${head.file}):`)
  info('  node scripts/build-baseline.mjs --generate')
  info(
    `  database URL: ${process.env.BASELINE_DATABASE_URL ?? process.env.DATABASE_URL ?? '(default 127.0.0.1:54322)'}`,
  )
  info(`  pg_dump:      ${process.env.PG_DUMP ?? process.env.PGDUMP ?? 'pg_dump'}`)
  info(
    `  migrations:   ${migrations.length} files, ${migrations[0].version} → ${head.version}`,
  )
  info(
    '  writes:       supabase/baseline/0001_schema.sql, 0002_seed_reference.sql, MANIFEST.json',
  )
}

async function generate(options, migrations) {
  const dbUrl = options.dbUrl ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
  const scratch = `cqst_baseline_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`
  const head = headOf(migrations)

  info(`Scratch database: ${scratch}`)

  const admin = new Client({
    connectionString: dbUrl,
    application_name: 'cqst-baseline-admin',
  })
  await admin.connect()

  let scratchClient = null
  let created = false

  try {
    await admin.query(`create database "${scratch}"`)
    created = true

    const scratchUrl = new URL(dbUrl)
    scratchUrl.pathname = `/${scratch}`
    scratchClient = new Client({
      connectionString: scratchUrl.toString(),
      application_name: 'cqst-baseline-build',
    })
    await scratchClient.connect()

    info('applying Supabase stand-in schemas')
    await scratchClient.query(SUPABASE_SHIM)

    for (const migration of migrations) {
      const started = Date.now()
      try {
        await scratchClient.query(migration.sql)
      } catch (error) {
        fail(`${migration.file}: ${error instanceof Error ? error.message : error}`)
      }
      info(`  ${migration.file} (${Date.now() - started} ms)`)
    }

    info('applying seed.sql')
    const seedSql = readFileSync(SEED_PATH, 'utf8')
    try {
      await scratchClient.query(seedSql)
    } catch (error) {
      fail(`seed.sql: ${error instanceof Error ? error.message : error}`)
    }

    const census = await readCensus(scratchClient, migrations, head)
    if (census.unguardedTables.length > 0) {
      fail(`tables without ENABLE+FORCE RLS: ${census.unguardedTables.join(', ')}`)
    }
    if (census.cqstOrgs !== 1)
      fail(`expected exactly one CQST org_units row, found ${census.cqstOrgs}`)
    if (census.rooms < 2) fail(`expected at least 2 seeded rooms, found ${census.rooms}`)
    if (census.missingRoles.length > 0)
      fail(`roles missing after seed: ${census.missingRoles.join(', ')}`)

    const schemaSql = dump(options, dbUrl, scratch, [
      '--schema-only',
      '--no-owner',
      '--schema=public',
      '--schema=app',
    ])
    const seedDataSql = dump(options, dbUrl, scratch, [
      '--data-only',
      '--no-owner',
      '--column-inserts',
      ...SEED_TABLES.flatMap((table) => ['-t', `public.${table}`]),
    ])

    mkdirSync(options.out, { recursive: true })
    writeFileSync(
      join(options.out, '0001_schema.sql'),
      `${GENESIS_HEADER}\n${normaliseSchemaDump(schemaSql)}`,
      'utf8',
    )
    writeFileSync(
      join(options.out, '0002_seed_reference.sql'),
      `-- Reference data required by a fresh CQST install (plan §3.2 B6 / §5.4).\n-- Generated from seed.sql; do not edit by hand.\n\n${seedDataSql}`,
      'utf8',
    )

    const manifest = {
      generatedBy: 'scripts/build-baseline.mjs',
      generatedAt: new Date().toISOString(),
      head: head.version,
      headFile: head.file,
      migrationCount: migrations.length,
      seedApplied: true,
      census,
      migrations: Object.fromEntries(
        migrations.map((migration) => [migration.version, fingerprint(migration.sql)]),
      ),
      files: ['0001_schema.sql', '0002_seed_reference.sql'],
      forwardMigrations: migrations
        .filter((migration) => migration.version > head.version)
        .map((m) => m.file),
    }
    writeFileSync(
      join(options.out, 'MANIFEST.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    )

    info('')
    info(`✓ baseline written to ${options.out}`)
    info(
      `  head ${head.version}; ${census.tables} tables, ${census.policies} policies, ${census.functions} functions`,
    )
    return manifest
  } finally {
    if (scratchClient) await scratchClient.end().catch(() => {})
    if (created && !options.keepScratch) {
      await admin
        .query(`drop database if exists "${scratch}" with (force)`)
        .catch(() => {})
    } else if (created) {
      warn(`scratch database kept: ${scratch}`)
    }
    await admin.end().catch(() => {})
  }
}

function dump(options, dbUrl, database, args) {
  const target = new URL(dbUrl)
  target.pathname = `/${database}`
  // A single executable path may contain spaces; a command prefix must not be quoted.
  const binary = existsSync(options.pgDump) ? `"${options.pgDump}"` : options.pgDump
  const command = [binary, ...args, `--dbname="${target.toString()}"`].join(' ')
  const result = spawnSync(command, {
    shell: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) fail(`cannot run pg_dump: ${result.error.message}`)
  if (result.status !== 0)
    fail(`pg_dump failed: ${result.stderr?.trim() || `exit ${result.status}`}`)
  return result.stdout
}

/** A fresh database already owns `public`; keep the dump re-runnable. */
function normaliseSchemaDump(sql) {
  const body = sql.replace(
    /^CREATE SCHEMA public;\s*$/m,
    '-- public schema already exists',
  )
  return `${EXTENSION_PREAMBLE}\n${body}`
}

async function readCensus(client, migrations, head) {
  const count = async (sql) => {
    const { rows } = await client.query(sql)
    return Number(Object.values(rows[0] ?? {})[0] ?? 0)
  }

  const tables = await count(
    `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`,
  )
  const policies = await count(
    `select count(*) from pg_policies where schemaname = 'public'`,
  )
  const functions = await count(
    `select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('app', 'public')`,
  )
  const rooms = await count('select count(*) from public.rooms')
  const cqstOrgs = await count(
    "select count(*) from public.org_units where code = 'CQST'",
  )

  const { rows: roleRows } = await client.query('select key from public.roles')
  const presentRoles = new Set(roleRows.map((row) => row.key))
  const missingRoles = requiredRoleKeys(
    migrations,
    readFileSync(SEED_PATH, 'utf8'),
  ).filter((key) => !presentRoles.has(key))

  const { rows: unguarded } = await client.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and not (c.relrowsecurity and c.relforcerowsecurity)
      order by 1`,
  )

  return {
    tables,
    policies,
    functions,
    rooms,
    cqstOrgs,
    roles: presentRoles.size,
    head: head.version,
    unguardedTables: unguarded.map((row) => `public.${row.relname}`),
    missingRoles,
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const migrations = loadMigrations()
  const seedSql = readFileSync(SEED_PATH, 'utf8')
  const head = headOf(migrations)
  const baseline = loadBaseline(options.out)
  const manifest = readManifest(options.out)

  info(`chain: ${migrations.length} migrations, head ${head.version} (${head.file})`)
  info(
    `baseline: ${baseline.length === 0 ? 'pending (no SQL in supabase/baseline/)' : `${baseline.length} file(s)`}`,
  )

  const sourceCheck = checkSources(migrations, seedSql)
  const errors = [...sourceCheck.errors]
  const warnings = [...sourceCheck.warnings]

  // `--generate` rewrites the baseline, so a stale manifest must not block it;
  // it still runs the source checks that decide whether a baseline is valid.
  if (options.mode !== 'generate') {
    if (baseline.length === 0) {
      const inspected = inspectSql(
        migrations.map((migration) => migration.sql).join('\n'),
        { requireRls: false },
      )
      if (inspected.errors.length > 0) {
        warnings.push(
          'migration history still defines retired objects (expected until squashed)',
        )
      }
      if (manifest) {
        errors.push(`MANIFEST.json exists but ${options.out} has no SQL files`)
      }
      info('')
      info('Baseline generation is PENDING.')
      info(
        'Reason: the applied-history cut rule requires a frozen, committed head (plan §3.5).',
      )
      info('Regenerate with: node scripts/build-baseline.mjs --generate')
    } else {
      const baselineCheck = checkBaseline(baseline, migrations, seedSql)
      errors.push(...baselineCheck.errors)
      warnings.push(...baselineCheck.warnings)

      if (!manifest) errors.push('MANIFEST.json missing next to the baseline SQL')
      else {
        if (manifest.head > head.version) {
          errors.push(
            `baseline head ${manifest.head} is newer than the chain head ${head.version}; the baseline was cut from a tree this checkout does not have`,
          )
        }

        const atOrBelow = migrations.filter(
          (migration) => migration.version <= manifest.head,
        )
        const missing = atOrBelow
          .filter((migration) => !manifest.migrations?.[migration.version])
          .map((migration) => migration.version)
        if (missing.length > 0) {
          errors.push(
            `MANIFEST.json has no fingerprint for: ${missing.join(', ')}; regenerate the baseline`,
          )
        }

        for (const migration of atOrBelow) {
          const recorded = manifest.migrations?.[migration.version]
          if (recorded && recorded !== fingerprint(migration.sql)) {
            errors.push(
              `${migration.file} changed after the baseline was generated (history must stay frozen); regenerate or restore the file`,
            )
          }
        }

        const forward = migrations.filter(
          (migration) => migration.version > manifest.head,
        )
        info(`  forward migrations above baseline head: ${forward.length}`)
        if (forward.length > 0) {
          warnings.push(
            `chain head ${head.version} is ahead of baseline ${manifest.head}; a fresh install applies the baseline then ${forward.length} forward migration(s)`,
          )
        }
      }
    }
  }

  if (options.mode !== 'check') printGeneratePlan(migrations, head)
  printInstallPlan(head)

  if (warnings.length > 0) {
    info('')
    for (const warning of warnings) warn(warning)
  }

  if (errors.length > 0) {
    info('')
    for (const error of errors) console.error(`✗ ${error}`)
    process.exit(1)
  }

  if (options.mode === 'generate') {
    if (!existsSync(SEED_PATH)) fail('supabase/seed.sql is missing')
    const manifestWritten = await generate(options, migrations)
    info('')
    info(
      `✓ manifest: head ${manifestWritten.head}, ${manifestWritten.census.tables} tables`,
    )
    return
  }

  info('')
  info('✓ static checks passed')
}

await main()
