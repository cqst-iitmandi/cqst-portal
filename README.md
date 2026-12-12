> **Deployment:** this portal runs on-premise at `http://172.18.72.31:3000` (PM2 + local Supabase). See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md). Any Vercel or hosted-Supabase instructions below are historical.

# CQST Portal

Invitation-only portal for the Centre for Quantum Science and Technologies, IIT Mandi — leave, events, academic travel and institutional communication in one verifiable system.

Email is the primary interface: approvals can be completed from an inbox, and every message, decision and correction is stored, hashed and printable years later.

## What it does

| Module         | Capability                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| Leave          | IIT Mandi `4706-13` aligned: 1 Aug – 31 Jul AY, 10-day advance notice, 30 d Personal + separate 30 d Medical, advisor → chair workflow, printable decision record & `/verify/[ref]` |
| Calendar       | Talks, seminars, defences, workshops and holidays; reminders, registrations, ICS feeds                      |
| Conferences    | Travel requests, budget thresholds, approvals, itinerary, reimbursement                                     |
| Announcements  | Targeted notices and digests with read receipts                                                             |
| Projects       | Projects, PI/co-PI, project staff onboarding and approval                                                   |
| Administration | Accounts, roles, policy, email templates, triage queue, audit and hash verification                         |

## Stack

| Layer              | Choice                                                                        |
| ------------------ | ----------------------------------------------------------------------------- |
| Framework          | Next.js 16 (App Router, Server Components, Server Actions)                    |
| UI runtime         | React 19                                                                      |
| Language           | TypeScript 5.9 — `strict`, `noUncheckedIndexedAccess`                         |
| Styling            | Tailwind CSS 4 (CSS-first `@theme`), bespoke component system                 |
| Database / auth    | Supabase (Postgres, RLS, Auth, Storage) via `@supabase/ssr`                   |
| Validation / forms | Zod 4, React Hook Form                                                        |
| Email              | Gmail SMTP (`nodemailer`), Gmail IMAP (`imapflow`), `mailparser`, React Email |
| PDF                | `pdf-lib` + `qrcode` (no headless browser)                                    |
| Tests              | Vitest (unit), live RLS suite, Playwright not yet wired                       |
| Lint / format      | ESLint 10 flat config, Prettier 3 + Tailwind plugin                           |

## Quick start

Prerequisites: **Node 22+** and npm. The Supabase CLI and Docker are needed only for a local database.

```bash
cp .env.example .env.local          # PowerShell: Copy-Item .env.example .env.local
npm install
npx supabase start                  # local Postgres, Auth, Storage
npx supabase db reset               # apply migrations + seed
npm run dev                         # http://localhost:3000
```

Fill the Supabase URL and keys printed by `supabase start` into `.env.local`. If `supabase/config.toml` does not exist yet, run `npx supabase init` once (a root layout/page is also required before `next build` produces a page — see [AGENTS.md](./AGENTS.md)).

## Environment variables

Every variable below is declared in [`.env.example`](./.env.example). Never commit real values.

| Variable                        | Required     | Description                                                                                    |
| ------------------------------- | ------------ | ---------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Yes          | Supabase project URL. Exposed to the browser.                                                  |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes          | Supabase anon/publishable key. Exposed to the browser; RLS constrains it.                      |
| `SUPABASE_SECRET_KEY`          | Yes (server) | Privileged database access (`sb_secret_…`; legacy `service_role` accepted). Server-only.      |
| `NEXT_PUBLIC_APP_URL`           | Yes          | Canonical app origin used in links and email tokens.                                           |
| `APP_SIGNING_SECRET`            | Yes (server) | 32+ random bytes, base64url. Signs action tokens and session nonces.                           |
| `ALLOWED_EMAIL_DOMAINS`         | Yes          | Comma-separated domains allowed to hold accounts, e.g. `iitmandi.ac.in,students.iitmandi.ac.in`. |
| `EMAIL_FROM_NAME`               | No           | Display name on outbound mail. Defaults to `CQST IIT Mandi`.                                   |
| `GMAIL_USER`                    | Yes (email)  | Sending and polling mailbox, e.g. `cqst.internal@gmail.com`.                                      |
| `GMAIL_APP_PASSWORD`            | Yes (email)  | 16-character Google App Password (2-step verification required). Spaces are stripped.          |
| `GMAIL_INBOUND_LABEL`           | No           | IMAP label the poller reads. Default `CQST`, created by a Gmail filter on `to:(cqst.internal+*)`. |
| `GMAIL_IMAP_HOST`               | No           | IMAP host. Default `imap.gmail.com`.                                                           |
| `GMAIL_IMAP_PORT`               | No           | IMAP port. Default `993` (TLS only).                                                           |
| `EMAIL_PROVIDER`                | No           | Adapter switch: `gmail` \| `resend` \| `postmark` \| `smtp`. Default `gmail`.                  |
| `RESEND_API_KEY`                | No           | Reserved for the Resend adapter.                                                               |
| `POSTMARK_SERVER_TOKEN`         | No           | Reserved for the Postmark adapter.                                                             |
| `CRON_SECRET`                   | Yes (server) | Shared secret checked by every `/api/cron/*` route.                                            |
| `SENTRY_DSN`                    | No           | Error reporting; PII is scrubbed before send.                                                  |

Generate a signing secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Gmail setup checklist

The launch transport is a dedicated Google account; no institutional domain is required.

1. Use `cqst.internal@gmail.com` (a Workspace account raises the daily limit from 500 to 2,000 recipients).
2. Enable 2-step verification on the account.
3. Generate an **App Password** for Mail and store it only in `GMAIL_APP_PASSWORD` (Vercel env for production).
4. Enable **IMAP** in Gmail settings (Settings → Forwarding and POP/IMAP).
5. Create a filter matching `to:(cqst.internal+*)` → apply label **CQST**, skip the inbox. The poller reads only that label.
6. Set the display name to `CQST IIT Mandi — Leave Portal` and a plain, professional signature.
7. Send one test message and confirm it arrives in the CQST label; then confirm the poller reads it back.

Details and limits: [docs/EMAIL.md](./docs/EMAIL.md).

## Project structure

High-level layout from [PLAN.md](./docs/PLAN.md) §9; directories land as their phase ships.

```
cqst-portal/
├─ src/
│  ├─ app/                 # App Router: (auth), (app), verify, api
│  ├─ components/          # ui/, layout/, email/, leave/, calendar/, admin/
│  ├─ server/              # actions/ ('use server'), queries/, services/, email/, auth/
│  ├─ lib/                 # env, utils, crypto, hash-chain, rbac, access, secure-fields
│  └─ emails/              # React Email templates + registry
├─ supabase/               # migrations/, seed.sql
├─ tests/                  # unit/ (Vitest), rls/ (live Postgres suite)
├─ docs/                   # PLAN, SECURITY, RUNBOOK, EMAIL
├─ public/brand/           # logo derivatives, favicon, og image
└─ .github/workflows/ci.yml
```

## Scripts

| Script               | Purpose                                            |
| -------------------- | -------------------------------------------------- |
| `npm run dev`        | Start the Next.js dev server on port 3000.         |
| `npm run build`      | Production build.                                  |
| `npm run start`      | Serve the production build.                        |
| `npm run lint`       | ESLint over the repository.                        |
| `npm run typecheck`  | `tsc --noEmit` with the project's strict settings. |
| `npm run format`     | Prettier write (includes Tailwind class sorting).  |
| `npm test`           | Vitest unit suite, single run.                     |
| `npm run test:watch` | Vitest in watch mode.                              |
| `npm run test:rls`   | Live RLS/authorization suite (needs a running Supabase). |

## Security notes

- **RLS is the authority.** Every table is `ENABLE` + `FORCE ROW LEVEL SECURITY`; no policy means no access. The service-role key never leaves `server-only` modules.
- **No plaintext passwords.** Accounts are invitation-only; resets use single-use recovery links and never display a password.
- **Signed, single-use tokens.** Every email action is HMAC-signed, expiring, bound to the approver, and mutable only on `POST` — `GET` renders a confirmation page so link scanners cannot approve anything.
- **Hash-chained records.** Messages and approvals are append-only and chained; tampering breaks verification visibly.
- **Least data in email.** No medical detail, balances or documents in a body — only a reference and an authenticated link.

Full model: [docs/SECURITY.md](./docs/SECURITY.md).

## Deployment

- **App:** on-premise on the CQST server at `http://172.18.72.31:3000`, run by systemd (`cqst-portal.service`, user `cqstapp`). No cloud host.
- **Database:** the local Supabase stack on the same host; auth, REST and storage stay on loopback behind the app.
- **Migrations:** idempotent SQL applied in order (Supabase CLI or `scripts/apply-sql.mjs`); never edit a migration after it has run.
- **Mail:** Gmail SMTP for outbound; the outbox is drained by the `cqst-email-dispatch.timer` systemd timer.
- **Backups:** `cqst-backup.timer` nightly at 02:30 IST with `cqst-restore` for recovery, plus the hourly `cqst-integrity.timer`.
- **Rollback and recovery:** [docs/RUNBOOK.md](./docs/RUNBOOK.md). Host, release and first-administrator steps: [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

## Documentation

| Document                               | Contents                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------- |
| [docs/DOCS_INDEX.md](./docs/DOCS_INDEX.md) | Map of every current document, its purpose and area, plus the archived set |
| [docs/PLAN.md](./docs/PLAN.md)         | Approved technical and design plan — the contract for scope and behaviour |
| [docs/SECURITY.md](./docs/SECURITY.md) | Threat model, auth, RLS, email security, rate limits, incident response   |
| [docs/RUNBOOK.md](./docs/RUNBOOK.md)   | Deploy, rollback, migrations, backups, secret rotation, recovery          |
| [docs/EMAIL.md](./docs/EMAIL.md)       | Email ledger, addressing, tokens, inbound pipeline, Gmail limits          |
| [AGENTS.md](./AGENTS.md)               | Contributor conventions, file ownership, definition of done               |

---

Centre for Quantum Science and Technologies, IIT Mandi, Kamand, Himachal Pradesh 175075.
