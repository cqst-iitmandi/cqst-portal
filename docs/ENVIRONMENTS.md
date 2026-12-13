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
| Env file | `.env.local` | `.env.production` (`root:cqstapp 0640`) |
| Managed by | you | systemd service `cqst-portal` (user `cqstapp`) |

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the production host.

## The local gate, and the database-separation rule

Run the gates in this order against a fresh local stack:

```bash
supabase start
supabase db reset          # drops and re-applies every migration, then seed.sql
npm run test:rls           # live allow/deny suite
npm run test:e2e           # Playwright critical flows
npm test                   # Vitest unit suite
npm run typecheck
npm run lint
npm run build
```

- **Never run the RLS or E2E suite against the server.** `supabase db reset` drops the database it
  points at; `npm run test:rls` sends `DATABASE_URL` and will happily use a remote one; the E2E
  seed refuses a non-local host unless `E2E_ALLOW_REMOTE_SEED=1`, which is reserved for a
  dedicated, disposable test stack.
- **Keep the RLS and E2E databases separate from each other, or reset between them.** E2E creates
  `E2E `-prefixed rows; the RLS fixture expects the clean seeded state. A reset before each is the
  safe habit.
- **E2E sends no real mail.** Set `EMAIL_PROVIDER=smtp` and leave `SMTP_HOST` (and
  `SMTP_USER`/`SMTP_PASS`) unset. `SmtpProvider` returns `SMTP is not configured (...)`, the
  outbox row stays queued, and nothing leaves the machine. The Gmail adapter is never used for a
  local run. On PowerShell use `$env:EMAIL_PROVIDER = 'smtp'` before the run; in bash use
  `EMAIL_PROVIDER=smtp npm run test:e2e`.
- `npm run test:e2e:list` compiles the specs with no server and no database; it is the CI gate
  when no disposable stack is available.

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

## Mail environment

`EMAIL_PROVIDER` selects the adapter:

| Value | Outbound | Inbound |
| --- | --- | --- |
| `gmail` (default) | Gmail SMTP with `GMAIL_USER` + `GMAIL_APP_PASSWORD` (or OAuth env) | Gmail IMAP probe |
| `smtp` | Generic `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | Not implemented (the inbound route reports the adapter as not implemented) |
| `resend`, `postmark` | Reserved; `getEmailProvider()` throws `NotConfiguredError` | — |

For a local/app-test run, `EMAIL_PROVIDER=smtp` **with no `SMTP_HOST`** is the no-real-mail
setting: sends fail closed and stay queued. For a real local mailbox, run Mailpit and point the
SMTP variables at it.

## Migrations

Forward-only. Locally the full chain is applied by `supabase db reset`; on the server the database
is local, so:

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node scripts/apply-sql.mjs supabase/migrations/00NN_name.sql
```

The hosted-pooler command in older revisions was for the retired hosted project; it is not part of
the current deployment. A fresh server may instead apply `supabase/baseline/` and then only the
migrations above its recorded head (see the baseline README and MIGRATION_CLEANUP §8).

## Key formats

Supabase now issues `sb_publishable_…` and `sb_secret_…`. The application accepts both these and
the legacy `anon` / `service_role` JWTs (`PUBLISHABLE_KEY` falls back to `ANON_KEY`).
