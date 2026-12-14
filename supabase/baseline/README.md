# `supabase/baseline/` — squashed schema for fresh installs

**Status: generated at head `0082`** (commit `d7706e8`). `0001_schema.sql`,
`0002_seed_reference.sql` and `MANIFEST.json` are committed; the baseline was
applied to a second empty database and reproduced the chain exactly (100 tables, 344 policies, 496 functions). The snapshot may only be cut from a **frozen,
committed** migration head ([MIGRATION_CLEANUP.md](../../docs/MIGRATION_CLEANUP.md)
§3.5); `--check` now fails on head drift. Regenerate only after a new commit.

## What this directory is

A generated snapshot of the schema a fresh CQST install needs, without replaying
`supabase/migrations/0001…00NN`. It is **additive**: existing databases keep the
linear chain untouched. Applied migrations are never edited, renumbered, deleted
or squashed in place.

```
supabase/baseline/
  README.md              this file
  MANIFEST.json          generated: head version, per-migration fingerprints, census
  0001_schema.sql        generated: public + app schema (tables, RLS, functions, policies, triggers)
  0002_seed_reference.sql generated: reference rows (roles, leave_types, app_settings,
                         feature_flags, org_units/CQST, rooms)
```

Only `0001`/`0002`/`MANIFEST.json` are generated. Nothing here runs during
`supabase db reset`: `supabase/config.toml` seeds `./seed.sql` only, so the
baseline is operator-applied and cannot compete with the chain.

## Commands

```bash
# static checks only (no database): safe in CI
node scripts/build-baseline.mjs --check

# checks + the exact generate/install commands
node scripts/build-baseline.mjs --dry-run

# generate (needs a reachable Postgres superuser + pg_dump)
node scripts/build-baseline.mjs --generate
```

`--generate` does **not** run `supabase db reset` against your development
database. It creates a throwaway database on the same cluster
(`cqst_baseline_<timestamp>`), installs a minimal stand-in for the
Supabase-managed `auth`/`storage` schemas, applies every migration in filename
order plus `seed.sql`, asserts the fresh-install invariants, dumps `public` +
`app`, writes the three files above, and drops the scratch database.

| Option                | Meaning                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--db-url <url>`      | Superuser connection for creating the scratch database. Defaults to `BASELINE_DATABASE_URL`, then `DATABASE_URL`, then `postgresql://postgres:postgres@127.0.0.1:54322/postgres`. Direct connection, not a pooler. |
| `--pg-dump <command>` | `pg_dump` binary or command prefix. Defaults to `PG_DUMP`, then `PGDUMP`, then `pg_dump` on `PATH`.                                                                                                                |
| `--out <dir>`         | Output directory. Defaults to `supabase/baseline`.                                                                                                                                                                 |
| `--keep-scratch`      | Leave the scratch database in place for inspection.                                                                                                                                                                |

On a Docker-only host with no local `pg_dump`, point `--pg-dump` at the running
Supabase container. The scratch database is reachable outside as port `54322`
and inside the container as `5432`, hence the rewrite:

```bat
:: pgdump-docker.cmd — Windows; use an equivalent shell script elsewhere
@echo off
setlocal
set "ARGS=%*"
set "ARGS=%ARGS:54322/=5432/%"
docker exec -i supabase_db_cqst-portal pg_dump %ARGS%
```

```powershell
$env:PG_DUMP = "C:\path\to\pgdump-docker.cmd"
node scripts/build-baseline.mjs --generate
```

## Fresh install

Apply **one** path — the baseline _or_ the chain, never both.

```bash
# 1. empty database on the Supabase stack (auth, storage, extensions present)
# 2. squashed schema + reference data
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0001_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0002_seed_reference.sql

# 3. record the applied history the baseline replaces (fresh database only)
npx supabase migration repair --status applied \
  0001 0002 0003 0005 ... <MANIFEST.head> --db-url "$DATABASE_URL"

# 4. apply only migrations numbered above MANIFEST.head
npx supabase db push --db-url "$DATABASE_URL"
```

`0004` never existed; do not "fill" the gap. `--check` prints the head and the
number of forward migrations.

## Applied-history warning

- Never apply the baseline to a database that has already run migrations: every
  object exists, and the grants/policies would be re-created over live data.
- Never edit, rename, delete or renumber an applied migration. `0004_scheduling.sql`
  was deleted once; that is the precedent this file forbids
  ([MIGRATION_CLEANUP.md](../../docs/MIGRATION_CLEANUP.md) §5.3).
- `supabase_migrations.schema_migrations` must stay a prefix of
  `supabase/migrations/`. Establish it before cutting a baseline:
  `npx supabase migration list --linked`.
- `MANIFEST.json` records a fingerprint of every migration at or below the cut.
  `--check` fails if one changed, if the baseline head is newer than the chain in
  this checkout, or if a recorded migration is missing. A chain that has merely
  moved **forward** is fine: those files are applied after the baseline.

## What `--check` enforces

Without a baseline it validates the sources; with one it validates the snapshot.

- The CQST `org_units` row is present: `app.default_org_id()` returns NULL
  without it, and `0045` raises during migration.
- The two seeded rooms (`Common Hall`, `Seminar Room`) are present; `rooms` is
  seeded nowhere else.
- Every role key seeded by `seed.sql` **or** inserted by a migration is present.
- Every `public` table has both `ENABLE` and `FORCE ROW LEVEL SECURITY`.
- `app.can_access_portal`, `app.is_member`, `app.has_role`,
  `app.default_org_id`, `app.active_org_id`, `app.is_org_member`,
  `app.is_frozen` and `public.transfer_chair` exist.
- Retired objects do not come back: `guard_one_live_chair`, `one_live_chair`,
  `user_roles_one_chair`, `push_select_admin`.

`public.my_guides` (`0019`) is intentionally **not** on the retired list: the
plan proposed dropping it, but no migration drops it today, so the generated
baseline carries it. Retiring it needs a forward migration.

## Verified generation (evidence)

At chain head `0066` the generator produced a baseline that, applied to a second
empty database, reproduced the chain exactly:

| Measure                                | Chain             | Baseline          |
| -------------------------------------- | ----------------- | ----------------- |
| `public` tables                        | 94                | 94                |
| policies                               | 316               | 316               |
| `app` + `public` functions             | 473               | 473               |
| rooms                                  | 2                 | 2                 |
| CQST org rows                          | 1                 | 1                 |
| roles / leave types / settings / flags | 15 / 10 / 30 / 10 | 15 / 10 / 30 / 10 |
| tables without `ENABLE`+`FORCE` RLS    | 0                 | 0                 |

The snapshot was not committed because the head was still moving; regenerate it
when the head is frozen and commit `0001_schema.sql`, `0002_seed_reference.sql`
and `MANIFEST.json` together.

