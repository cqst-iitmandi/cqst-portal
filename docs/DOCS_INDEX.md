# Documentation index

The single map of the repository's documentation. Read [AGENTS.md](../AGENTS.md) for how
to change the code; read [PLAN.md](./PLAN.md) before changing behaviour — it is still the
contract for scope and behaviour. The newer contract documents below narrow or replace
parts of the plan for the next cycle; where they conflict, the newer, more specific
document wins and the conflict belongs in [STRUCTURE_GAP_ANALYSIS.md](./STRUCTURE_GAP_ANALYSIS.md).

If a document and the code disagree, the code and the SQL are the authority: fix the
document in the same change.

## Read first

| Document                                                 | One line                                                                                                                 | Area               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| [PLAN.md](./PLAN.md)                                     | Approved technical and design plan — the contract for scope, data model and behaviour. Read-only without sign-off.       | Contract           |
| [FEATURES.md](./FEATURES.md)                             | The as-built feature guide: role model, route map and the cross-cutting rules, with one document per domain.             | Product            |
| [REQUIREMENTS_CQST_NEXT.md](./REQUIREMENTS_CQST_NEXT.md) | Next-cycle requirements: schools/centres, authority, office team vs office seat, project-staff chain, account ownership. | Product / contract |
| [USE_CASES.md](./USE_CASES.md)                           | Every workflow by role, with the current gap for each, and the testable statement behind the role checklist.             | Product            |
| [ROLE_TEST_CHECKLIST.md](./ROLE_TEST_CHECKLIST.md)       | The RLS allow **and** deny cases each role needs, including the cases the suite does not cover yet.                      | Security / tests   |

## Contracts and design

| Document                                                   | One line                                                                                                   | Area                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------- |
| [SECURITY.md](./SECURITY.md)                               | Threat model, authentication, RLS posture, email security, rate limits and incident response.              | Security               |
| [MULTI_ORG_SCHEMA.md](./MULTI_ORG_SCHEMA.md)               | Multi-organisation schema contract for `0045`+, including the deferred tables and the CQST-only seed rule. | Database               |
| [MIGRATION_CLEANUP.md](./MIGRATION_CLEANUP.md)             | Plan for the `0001`–`0047` baseline, the generator and its pending snapshot (§8).                        | Database               |
| [NOTIFICATIONS_AND_SCALE.md](./NOTIFICATIONS_AND_SCALE.md) | Notification taxonomy, per-category caps, quiet hours, digests, dedupe keys and the scale limits.          | Backend / email        |
| [REDIS.md](./REDIS.md)                                     | Optional Redis layer: shared cache keys/TTLs, distributed rate limits, unread cache, invalidation and operations. | Backend / scale        |
| [WHITE_LABEL.md](./WHITE_LABEL.md)                         | Per-org branding, new-org emptiness, what a new department can and cannot see, and the CQST-only content boundary. | Product / multi-org    |
| [CHAT_TEAMS_REWRITE.md](./CHAT_TEAMS_REWRITE.md)           | Build contract and data/permission model for the in-portal Teams-style chat rewrite (`0078`/`0079`).        | Product / database     |
| [ORDINANCE.md](./ORDINANCE.md)                             | The three IIT Mandi forms and ordinance clauses the portal must satisfy, field by field.                   | Domain                 |
| [IIT_MANDI_CASE_STUDY.md](./IIT_MANDI_CASE_STUDY.md)       | How IIT Mandi actually works — units, committees, approval chains — and what this portal covers.           | Domain                 |
| [STRUCTURE_GAP_ANALYSIS.md](./STRUCTURE_GAP_ANALYSIS.md)   | Portal vs the real institute hierarchy: conflicts, open decisions, and the work each implies.              | Product / architecture |

## Operations and deployment

| Document                                            | One line                                                                                                             | Area         |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------ |
| [DEPLOYMENT.md](./DEPLOYMENT.md)                    | The on-premise host as built: endpoints, systemd, release steps, first administrator, backups.                       | Deploy       |
| [RUNBOOK.md](./RUNBOOK.md)                          | Deploy, rollback, migrations, backup/restore, secret rotation, verification and recovery.                            | Deploy       |
| [SERVER-PROVISIONING.md](./SERVER-PROVISIONING.md)  | Rebuilding the host and provisioning one Linux account; the contract behind the portal-generated script.             | Host         |
| [ENVIRONMENTS.md](./ENVIRONMENTS.md)                | Local development vs production: URLs, keys, env files and the rule that a local command never points at the server. | Deploy       |
| [HPC.md](./HPC.md)                                  | Live inventory of the workstation: hardware, Pueue queues, quotas, NAS, JupyterHub and backups.                      | Host         |
| [AS-BUILT.md](./AS-BUILT.md)                        | Honest implementation status: what works end to end, what is partial, what is not built.                             | Product / QA |
| [deploy/ROLLOUT-0043.md](../deploy/ROLLOUT-0043.md) | The current rollout note (audit hardening, `0043`) with the exact pre-deploy and apply steps.                        | Deploy       |

## Email and access reference

| Document                             | One line                                                                                           | Area           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------- |
| [EMAIL.md](./EMAIL.md)               | The email ledger: addressing, signed tokens, inbound pipeline, retention and Gmail limits.         | Email          |
| [EMAIL-MATRIX.md](./EMAIL-MATRIX.md) | Which workflow sends which message, to whom, and where it is triggered.                            | Email          |
| [ROLES.md](./ROLES.md)               | The single permission reference: roles, capabilities, route access and the screens each role sees. | Access control |

## Role guides

Task-level companions to [ROLES.md](./ROLES.md), one per role. If a screen and a guide
disagree, the guide is wrong.

| Document                                             | One line                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| [guides/README.md](./guides/README.md)               | Index and reading order for the role guides.                        |
| [guides/super-admin.md](./guides/super-admin.md)     | Settings, roles, integrations, audit; stay out of the daily queues. |
| [guides/chair.md](./guides/chair.md)                 | Decide leave, act for an absent advisor, speak for the centre.      |
| [guides/prof.md](./guides/prof.md)                   | Recommend advisee leave, run projects, call meetings, submit bills. |
| [guides/phd.md](./guides/phd.md)                     | Raise leave, book the hall, submit bills, keep the record accurate. |
| [guides/office.md](./guides/office.md)               | Accounts, rooms, bills, records and notices for the centre.         |
| [guides/project-staff.md](./guides/project-staff.md) | Leave, reimbursement claims and the centre calendar.                |

## Feature guides

The domain documents behind [FEATURES.md](./FEATURES.md). Each one covers the same shape: purpose,
roles, flow and states, routes/actions, tables and RLS, mail, edge cases, honest limits and manual
acceptance checks. If one disagrees with the code, the code wins.

| Document                                                                  | Covers                                                                                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [features/identity-and-access.md](./features/identity-and-access.md)      | Sign-in, MFA, password recovery, account states, profile, settings, directory, route/seat authority, active-org context.                                        |
| [features/leave.md](./features/leave.md)                                  | Leave policy, balances, submission, guide/office/chair chain, returns, resubmission, withdrawal, records, PDF/QR verification, freeze, TA concurrence.         |
| [features/claims.md](./features/claims.md)                                | Bills and contingency claims, receipt upload, routing, decisions, return/resubmission, record PDF, quarterly register and claim cycles.                        |
| [features/onboarding-and-accounts.md](./features/onboarding-and-accounts.md) | Public `/join` with an institute-domain check, guide approval, office decision, account creation, five-state lifecycle, recovery links, guide assignment, provisioning script.   |
| [features/bookings-meetings-calendar.md](./features/bookings-meetings-calendar.md) | Hall booking, conflict/buffer rules, recurring series, outsider tickets, meetings, reschedule, completion, versioned minutes, events, academic calendar. |
| [features/notifications-and-email.md](./features/notifications-and-email.md) | In-app centre, preferences, policy, caps/quiet hours/digest, outbox/dispatch, delivery metrics, unsubscribe, announcements, changelog.                        |
| [features/chat-teams.md](./features/chat-teams.md)                        | Teams, channels, DMs, threads, reactions, pins, mentions, attachments, search, read state, presence, permission model, storage and file map.                    |
| [features/admin-and-platform.md](./features/admin-and-platform.md)        | Admin console, seats, operations, audit, org lifecycle, flags, changelog, break-glass, tickets, resources, compute, requests, bugs, guides.              |
| [features/student-access-mtp-intern.md](./features/student-access-mtp-intern.md) | MTP/internship boundary, assignment counter, self-view, supervision, projects, personal-task rule, committees, progress reports, external review links.    |
| [features/data-and-security.md](./features/data-and-security.md)          | Schema/RLS posture, helpers, hash chains, storage, exports, rate limits, headers, email-link security and the remaining operational gaps.                       |

## Audit reports

Point-in-time findings from the ten-agent deep audit (`fix/deep-audit-p0`). They describe the tree
*before* the fix wave and are kept as evidence of what was found; where a finding is closed, the
feature guide above is current. Do not treat an audit finding as an open bug without checking the
code.

| Directory                                                   | Contents                                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------------- |
| [audit/](./audit/)                                          | `01-auth-platform`, `02-leave-ta`, `03-claims-progress`, `04-onboarding-access`, `05-bookings-calendar`, `06-notifications-email`, `07-db-rls`, `08-ui-perf-deploy`, `09-security-pass`, `10-second-org-proof`. |

## Contributor and area docs

| Document                                                              | One line                                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [README.md](../README.md)                                             | What the portal is, how to run it locally, and the entry point to this index.           |
| [AGENTS.md](../AGENTS.md)                                             | Conventions, file ownership map, definition of done and the migration/email checklists. |
| [supabase/baseline/README.md](../supabase/baseline/README.md)         | The generated baseline: what it contains, how to build and check it, and the fresh-install commands. |
| [E2E.md](./E2E.md)                                                    | Playwright critical flows: seeded accounts, environment, local run and what is not automated. |
| [src/components/layout/README.md](../src/components/layout/README.md) | Letterhead, brand marks and org-switcher rules for the layout shell.                    |
| [public/brand/orgs/README.md](../public/brand/orgs/README.md)         | Org mark convention and how to add one.                                                 |
| [mobile/android/README.md](../mobile/android/README.md)               | Build and signing rules for the WebView APK.                                            |
| [public/downloads/README.md](../public/downloads/README.md)           | Why the APK is served but not committed.                                                |

## Current scripts

`package.json` scripts are the supported entry points (`dev`, `build`, `start`, `lint`,
`typecheck`, `format`, `test`, `test:watch`, `test:rls`, `test:e2e`, `test:e2e:list`,
`bootstrap:admin`). The files below are the kept helpers; anything not listed here was
a one-off and lives in git history.

| Script                                                                                                                                                                                     | Purpose                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [scripts/apply-sql.mjs](../scripts/apply-sql.mjs)                                                                                                                                          | Apply raw migration SQL when the Supabase CLI is not linked.                             |
| [scripts/build-baseline.mjs](../scripts/build-baseline.mjs)                                                                                                                                | Build and statically check `supabase/baseline/` (`--check`, `--dry-run`, `--generate`).  |
| [scripts/bootstrap-superadmin.mjs](../scripts/bootstrap-superadmin.mjs)                                                                                                                    | Create the first super administrator (`npm run bootstrap:admin`).                        |
| [scripts/promote-admin.mjs](../scripts/promote-admin.mjs)                                                                                                                                  | Promote an existing auth user to `super_admin`.                                          |
| [scripts/bulk-create-students.mjs](../scripts/bulk-create-students.mjs)                                                                                                                    | Idempotent roster import that creates scholar accounts and invitations.                  |
| [scripts/verify-mail.mjs](../scripts/verify-mail.mjs)                                                                                                                                      | Check SMTP credentials, optionally send one message.                                     |
| [scripts/upload.mjs](../scripts/upload.mjs), [scripts/remote.mjs](../scripts/remote.mjs), [scripts/root-remote.mjs](../scripts/root-remote.mjs)                                            | Upload a release and run one command (or one sudo command) on the server.                |
| [scripts/query.mjs](../scripts/query.mjs), [scripts/schema.mjs](../scripts/schema.mjs), [scripts/policies.mjs](../scripts/policies.mjs), [scripts/rls-probe.mjs](../scripts/rls-probe.mjs) | Read-only development helpers for SQL, columns, RLS policies and acting as a given user. |
| [scripts/scan-encoding.mjs](../scripts/scan-encoding.mjs)                                                                                                                                  | Find mojibake and BOM damage in source, SQL and docs.                                    |

Deploy and host scripts are indexed in [deploy/README.md](../deploy/README.md).

## Archived

Kept for history only; not current guidance. See [archive/README.md](./archive/README.md).

| Document                                                                      | Why archived                                                                                                               |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [archive/OPERATIONS.md](./archive/OPERATIONS.md)                              | Dated log of the 2026-12-11 reset and the HPC/backup base; superseded by DEPLOYMENT, RUNBOOK, SERVER-PROVISIONING and HPC. |
| [deploy/archive/rollout-0024-0035.sh](../deploy/archive/rollout-0024-0035.sh) | The 0024–0035 fresh-database sequence; PM2-era, current deploys use `deploy/deploy-safe.sh`.                               |

## Removed

Git history is the archive. These were removed on 2026-12-13.

| File                                                                                                 | Reason                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `docs/MULTI_ORG.md` (provisional)                                                                    | Already superseded by [MULTI_ORG_SCHEMA.md](./MULTI_ORG_SCHEMA.md); it was no longer in the tree.              |
| `deploy/configure-hpc-access.sh`                                                                     | Header marked it historical; the shared Pueue daemon it builds was replaced by `configure-pueue-isolation.sh`. |
| `deploy/final-deploy.sh`                                                                             | One-off 0022/0023 rollout, superseded by `deploy-safe.sh`.                                                     |
| `deploy/rollout-0033-0041.sh`                                                                        | Completed migration wave; superseded by the current head and `deploy-safe.sh`.                                 |
| `deploy/rollout-0042.sh`                                                                             | Completed 0042 wave; superseded by `ROLLOUT-0043.md` and `deploy-safe.sh`.                                     |
| `deploy/server-configure.sh`                                                                         | Pre-systemd server configuration; `deploy-safe.sh` owns the current path.                                      |
| `deploy/pre-wipe-backup.sh`                                                                          | One-off pre-wipe helper; the backup it produced is recorded in the archived operations log.                    |
| `deploy/verify-wave.sh`                                                                              | Post-rollout checks for the completed 0024–0035 wave.                                                          |
| `scripts/create-chair.mjs`, `scripts/set-chair-password.mjs`, `scripts/email-chair-credentials.mjs`  | One-off chair-account setup from the December reset, hard-coded to one address and one host.                   |
| `scripts/audit-leave-trigger.mjs`, `scripts/audit-policies.mjs`, `scripts/audit-select-policies.mjs` | One-off debugging probes now covered by `policies.mjs`, `schema.mjs` and the RLS suite.                        |
| `scripts/probe-db.mjs`, `scripts/verify-db.mjs`                                                      | Hosted-Supabase pooler/schema probes; the deployment is on-premise.                                            |

## Known drift

- [PLAN.md](./PLAN.md) §9 lists `docs/DATA-MODEL.md`, which does not exist. The data model
  is described in PLAN §4 and the migrations. PLAN is the read-only contract, so the line
  is left as written.
- `deploy/setup-cqst-server.sh` is historical: it provisions a bare host and creates the
  old shared Pueue daemon. The live host uses `deploy/configure-pueue-isolation.sh`,
  `deploy/enable-quotas.sh` and `deploy/install-jupyterhub.sh`, as recorded in
  [DEPLOYMENT.md](./DEPLOYMENT.md).

## Keeping this index current

- Add a row when you add a document; remove the row when you delete one.
- A one-off belongs in git history, not in `docs/`. A document that is useful only as
  history goes to `docs/archive/` with a row in both the archive README and the table
  above.
- Do not archive [PLAN.md](./PLAN.md) even when it becomes old; it is the contract.
