# Environments

Two completely separate stacks. The rule that matters: **a local command must never point at the hosted database.**

| | Local (Docker) | Production (Vercel + Supabase) |
|---|---|---|
| Database | `supabase start` → containers on this machine | Hosted project `sjtscxmljinrvqdqpgsq` (Mumbai) |
| API | `http://127.0.0.1:54321` | `https://sjtscxmljinrvqdqpgsq.supabase.co` |
| Studio | `http://127.0.0.1:54323` | Hosted dashboard |
| Mail catcher | `http://127.0.0.1:54324` (Inbucket) | Real Gmail |
| Env file | `.env.local` | Vercel project settings |
| Seed | reference data + anything in `supabase/seed.sql` | reference data only, applied once |

## Local: start, stop, reset

```bash
supabase start          # first run downloads images; later runs are seconds
supabase status         # prints the local anon key, service key, ports
supabase db reset       # drops, re-applies every migration, then runs seed.sql
supabase stop           # stops containers, keeps data
supabase stop --no-backup  # stops and discards local data
```

`supabase db reset` is the safe way to get a clean local database. It never touches the hosted project.

## Local: creating a test account

Public signup is disabled in `supabase/config.toml`, matching production. Create the first
account with the admin API against the **local** stack:

> **Config trap:** `[auth.email] enable_signup` controls whether the *email provider* is
> enabled, not only whether new users can register. Setting it to `false` makes every
> password login fail with `email_provider_disabled`. Keep it `true` and disable
> registrations with `[auth] enable_signup = false` instead.

```bash
curl -X POST http://127.0.0.1:54321/auth/v1/admin/users \
  -H "apikey: <LOCAL_SERVICE_ROLE_KEY>" \
  -H "Authorization: Bearer <LOCAL_SERVICE_ROLE_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@local.test","password":"local-test-password-12","email_confirm":true}'
```

Then grant the role with the local database URL (Supabase CLI default password is `postgres`):

```bash
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -c "insert into public.profiles (id, email, full_name) select id, email, 'Local Admin' from auth.users where email='admin@local.test';" \
  -c "insert into public.user_roles (user_id, role_key) select id, 'super_admin' from auth.users where email='admin@local.test';"
```

## Production: what goes where

Vercel → Project → Settings → Environment Variables. Never commit these.

```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY
NEXT_PUBLIC_APP_URL
APP_SIGNING_SECRET
ALLOWED_EMAIL_DOMAINS
EMAIL_PROVIDER
EMAIL_FROM_NAME
GMAIL_USER
GMAIL_APP_PASSWORD
GMAIL_INBOUND_LABEL
NEXT_PUBLIC_VAPID_PUBLIC_KEY
VAPID_PRIVATE_KEY
VAPID_SUBJECT
BLOB_READ_WRITE_TOKEN      (optional)
SENTRY_DSN                 (optional)
```

## Applying migrations to the hosted project

Only when a change has been tested locally:

```bash
DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres" \
  node scripts/apply-sql.mjs supabase/migrations/000x_*.sql
```

The direct host `db.<ref>.supabase.co` is IPv6-only on newer projects; use the session pooler.
