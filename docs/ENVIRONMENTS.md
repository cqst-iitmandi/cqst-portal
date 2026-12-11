# Environments

Two environments, and the rule that matters: **a local command must never point at the server.**

| | Local development | Production (CQST server) |
|---|---|---|
| Where | your machine | `172.18.72.31` |
| Portal | `http://localhost:3000` | `http://172.18.72.31:3000` |
| Database | Docker via `supabase start` | same stack, long-running, systemd-supervised app |
| API | `http://127.0.0.1:54321` | `http://172.18.72.31:54321` |
| Studio | `http://127.0.0.1:54323` | disabled |
| Mail | Gmail (or Mailpit locally) | Gmail |
| Env file | `.env.local` | `.env.production` (chmod 600) |
| Managed by | you | systemd service `cqst-portal` (user `cqstapp`) |

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the production host.

## Local: start, stop, reset

```bash
supabase start          # first run pulls images; later runs are seconds
supabase status         # prints the local keys and ports
supabase db reset       # drops, re-applies every migration, runs seed.sql
supabase stop           # stops containers, keeps data
supabase stop --no-backup  # stops and discards local data
```

`supabase db reset` never touches the server.

## Local: creating a test account

Registrations are disabled, so create accounts with the admin API against the **local** stack:

```bash
curl -X POST http://127.0.0.1:54321/auth/v1/admin/users \
  -H "apikey: <LOCAL_SECRET_KEY>" \
  -H "Authorization: Bearer <LOCAL_SECRET_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@local.test","password":"local-test-password-12","email_confirm":true}'
```

Then grant the role:

```bash
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -c "insert into public.profiles (id,email,full_name) select id,email,'Local Admin' from auth.users where email='admin@local.test';" \
  -c "insert into public.user_roles (user_id, role_key) select id,'super_admin' from auth.users where email='admin@local.test';"
```

## Auth provider trap

`[auth.email] enabled` controls whether the **email provider** works. Setting it to `false`
makes every password login fail with `email_provider_disabled`. Keep it `true`; disable
registrations with `[auth] enable_signup = false`.

## Migrations

Forward-only, applied with the helper that works over the IPv4 pooler:

```bash
DATABASE_URL="postgresql://postgres.<ref>:<pw>@<colocate-region>.pooler.supabase.com:5432/postgres" \
  node scripts/apply-sql.mjs supabase/migrations/000x_*.sql
```

On the server the database is local, so `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`.

## Key formats

Supabase now issues `sb_publishable_…` and `sb_secret_…`. The application accepts both these and
the legacy `anon` / `service_role` JWTs (`PUBLISHABLE_KEY` falls back to `ANON_KEY`).
