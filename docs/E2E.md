# End-to-end tests

Playwright drives the eight critical portal flows against a **locally seeded**
Supabase stack. The specs never touch production data, and every row the harness
creates is named with an `E2E ` prefix so a re-seed can remove only its own rows.

## What is covered

| Spec                           | Flow                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `tests/e2e/auth.spec.ts`       | Anonymous redirects for protected routes; wrong-password message; successful sign-in; `/login` when signed in. |
| `tests/e2e/leave.spec.ts`      | Scholar submits personal leave → guide recommends → chair gives the final sanction.                            |
| `tests/e2e/projects.spec.ts`   | A pending JRF on a project receives the PI's final approval (no chair/office stage).                           |
| `tests/e2e/claims.spec.ts`     | Scholar submits a bill → office returns it → scholar corrects the amount → resubmit records attempt 2.         |
| `tests/e2e/bookings.spec.ts`   | Professor requests the seminar room → office confirms the booking.                                             |
| `tests/e2e/meetings.spec.ts`   | Organiser files minutes for a past meeting → chair approves them.                                              |
| `tests/e2e/onboarding.spec.ts` | Public faculty application: form, photo, declarations, submission reference.                                   |
| `tests/e2e/platform.spec.ts`   | Super admin sees the CQST organisation, publishes a changelog, and reads the notification bell.                |

The setup project (`tests/e2e/fixtures/setup.ts`) seeds six accounts, signs each
one in through the real `/login` form, and writes a storage state under
`tests/e2e/.auth/` (git-ignored). Specs reuse those storage states, so only the
sign-in spec types a password.

## Prerequisites

1. Docker and the Supabase CLI.
2. A local `.env.local` with the local Supabase URL and publishable key (the app
   itself needs these; see [ENVIRONMENTS.md](./ENVIRONMENTS.md)).
3. Chromium for Playwright.

```bash
supabase start
supabase db reset
npx playwright install chromium
```

`supabase db reset` applies every migration and `supabase/seed.sql`. It never
touches the server.

## Environment

Everything is env-driven. The defaults are the standard `supabase start` ports
and fixture emails, so a clean local checkout needs only the secret key.

| Variable                  | Default                                                   | Purpose                                                                                    |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `E2E_BASE_URL`            | `http://127.0.0.1:3000`                                   | App under test. When set, no local `webServer` is started.                                 |
| `E2E_SUPABASE_URL`        | `NEXT_PUBLIC_SUPABASE_URL`, else `http://127.0.0.1:54321` | Supabase API used by the seed.                                                             |
| `E2E_SUPABASE_SECRET_KEY` | `SUPABASE_SECRET_KEY`                                     | Service-role key used **only by the seed and setup**.                                      |
| `E2E_DATABASE_URL`        | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` | Direct Postgres for deterministic fixture rows.                                            |
| `E2E_PASSWORD`            | `e2e-local-password-12`                                   | Password shared by the six seeded accounts.                                                |
| `E2E_ALLOW_REMOTE_SEED`   | unset                                                     | Must be `1` to seed a non-local Supabase URL. Dedicated test stacks only.                  |
| `E2E_SUPERADMIN_EMAIL`    | `e2e.superadmin@local.test`                               | Override any fixture email (`SUPERADMIN`, `OFFICE`, `CHAIR`, `GUIDE`, `SCHOLAR`, `STAFF`). |

Get the local secret key from `supabase status` (`Secret` / `service_role key`,
depending on CLI version) and export it as `E2E_SUPABASE_SECRET_KEY`.

The harness refuses to seed a non-local Supabase host unless
`E2E_ALLOW_REMOTE_SEED=1`, so a mistyped `E2E_SUPABASE_URL` cannot write fixtures
to production.

## Seeded accounts

| Role           | Email                       | Portal role / seat                  |
| -------------- | --------------------------- | ----------------------------------- |
| Platform admin | `e2e.superadmin@local.test` | `super_admin` (no org membership)   |
| Office         | `e2e.office@local.test`     | `office` + live CQST office seat    |
| Chair          | `e2e.chair@local.test`      | `chair` + live CQST chair seat      |
| Guide / PI     | `e2e.guide@local.test`      | `prof`; scholar's primary advisor   |
| Scholar        | `e2e.scholar@local.test`    | `phd`, 30-day leave balance         |
| Project staff  | `e2e.staff@local.test`      | `project_staff`, pending on project |

The seed also turns `policy.mfa_required` **off** for these accounts (so the
suite does not need a TOTP secret) and `onboarding.enabled` **on**.

## Run

```bash
# List the suite without a server, a database or a browser.
npm run test:e2e:list

# Seed, sign in, and run every flow. Starts `next dev` if E2E_BASE_URL is unset.
npm run test:e2e

# One flow, with a trace and the HTML report on failure.
npx playwright test tests/e2e/leave.spec.ts
npx playwright show-report
```

The suite is serial (`workers: 1`): the flows share seeded people and approval
queues, so parallel workers would race.

## CI

The `quality` job runs `npm run test:e2e:list` to prove the specs compile with no
server. A separate `e2e` job runs only when the repository variable
`E2E_BASE_URL` is set, with `E2E_SUPABASE_URL`, `E2E_SUPABASE_SECRET_KEY`,
`E2E_DATABASE_URL` and `E2E_PASSWORD` supplied as secrets. That target must be a
disposable test stack; set `E2E_ALLOW_REMOTE_SEED=1` there.

## Not automated yet

These flows exist but cannot be trusted to a browser-only test today:

- **Email-delivered decisions** — signed action links, inbound replies and the
  Gmail/Mailpit mailbox are exercised by the unit and RLS suites, not Playwright.
  The leave/claim specs drive the in-portal decision buttons instead.
- **MFA enrollment** — the seed deliberately disables the policy flag. A TOTP
  enrollment spec needs a deterministic authenticator secret and a way to read
  the provisioning URI.
- **Onboarding guide decision and office approval** — the application submission
  is automated and finishes in place (the institute domain is the verification);
  the emailed guide link and office decision need a mailbox fixture.
- **Print/PDF and QR verification** — the record print view and `/verify/[token]`
  are server-rendered but there is no PDF/QR assertion harness yet.
- **Notification delivery channels** — web push and email outbox delivery are
  covered at the unit level; the spec only reads the in-app bell/list.
- **Chair transfer and account lifecycle** — the seat-transfer dialog and
  blocked/suspended session death are RLS/authority tests, not browser flows.
