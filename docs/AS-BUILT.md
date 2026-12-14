# As built — implementation status

An honest inventory of what the deployed portal does, as distinct from the plan. Anything marked
**partial** or **not built** is stated so it is not assumed working. This revision describes
`fix/deep-audit-p0` through migration `0079` (the ten-agent multi-org wave, then the chat rewrite
described in [CHAT_TEAMS_REWRITE.md](./CHAT_TEAMS_REWRITE.md)). The chat module's own RLS and
Playwright cases are **not claimed as run** in this revision; see §Test coverage.

## Working end to end

| Area | Evidence |
|---|---|
| Authentication | Email + password via GoTrue; neutral failure messages; five account states (`active`, `on_hold`, `blocked`, `suspended`, `alumni`); blocked/suspended refused and sessions revoked; TOTP MFA (AAL2) enforced for `super_admin`, `chair`, `prof`, `office` and live office/chair seats |
| Route authorisation | Single matrix in `src/lib/access.ts`, enforced by `requirePageAccess()`; a live seat grants exactly its legacy role's routes, and the platform role is excluded from member-only pages |
| Multi-org context | Proxy validates the org pick and stamps `x-org-id`; `app.active_org_id()` (0061) accepts it only for a live membership; writes/defaults follow the active org, reads union memberships; tenant keys are per org (0069, 0072) |
| Seat authority | `app.is_org_office/chair` is the authority; the global `office`/`chair` marker is a primary-org bridge only; seat-first rewrites in 0054, 0060, 0067, 0068, 0070 and chair transfer in 0071 |
| Leave | IIT Mandi `4706-13` aligned: 1 Aug – 31 Jul AY (H1/H2), 10-day advance notice, 30 d Personal Leave (21 d stretch cap), separate 30 d Medical pool, Maternity 180 d, Paternity 15 d, no clubbing, TA/prior-sanction fields, Chair vs Dean (Academics) sanctioning, office weekend/holiday exemption, office raise-back, attempt-versioned resubmission, printable `/leave/[ref]/record`, public `/verify/[ref]` |
| Approvals | Live queue per stage (`advisor_review` with faculty/office RPC routing, `chair_review`); approve / return / reject with comments; self-approval blocked in app and RLS; 0058 RPCs are the only writer |
| Bills | Submit with receipts (or proxy entry by office/super_admin with a mandatory reason), private storage, signed-URL viewer, office/chair/super_admin decisions, claim record PDF and quarterly register |
| Calendar | Events create/publish/cancel/edit; internal and public audiences; academic items; unified month/week/agenda over events, meetings, academic items, office-request deadlines, task due dates, review/claim cycles, bookings and room blocks; Google Calendar add-link (no ICS feed) |
| Announcements | Create, publish, archive; targeted audiences (`all`, `advisees`, `phd`, `mtech`, `prof`, `office`, `project_staff`); `prof` restricted to own advisees and cannot pin; 0067 restores role targeting |
| Hall booking | Conflict-checked booking (GiST exclusion + `room_blocks` overlap trigger), confirm/reject/cancel by office/chair/super_admin or an advisee's guide; recurring series (up to 26), outsider QR tickets; a past booking can be completed (0063) |
| Meetings | Create (atomically reserving a `hall_bookings` hold), invite, RSVP, cancel, in-place edit/reschedule with an invitee diff (0063), completion of a past meeting, minutes filed after the session, approved by the convener, and corrected as a recorded version (`revises_id`) |
| Academic calendar | Office/chair maintain holidays, exams and notices; holidays feed the leave bridge exemption; targeted notices mail group/role/seat recipients |
| Tasks & Kanban | Group/project tasks with category, assignee, priority, due date and submission; the insert policy keeps a non-staff task personal (`created_by`, `assigned_to`); staff post to a group/project they belong to or lead |
| Tickets | Complaints, improvements, maintenance and IT support; priority, assignment, status, resolution note, public and internal comments (internal hidden from the creator) |
| Resources | Books, PDFs, datasets, links and equipment; `common`, role-scoped or user-specific access; time-boxed requests approved by resources manager/chair/super_admin |
| Compute jobs | Submit against the CQST workstation with the 75% fair-use caps (96 CPU, 22 GB, 1 GPU), queue/schedule/run/complete lifecycle, manager notes, telemetry at `/api/compute/status` |
| Chat | In-portal Teams-style workspace: public/private teams, standard/private channels, `dm`/`group_dm`, one-level threads, reactions, pins, `@mentions`, attachments, search, read state, mute, archive, ephemeral presence and typing; membership-scoped RLS with a private `chat` bucket; in-app plus best-effort push, never email |
| Public events | `/events/[slug]` renders published public events without login; guest opt-in issues a QR ticket; check-in is staff-only |
| Onboarding | Public `/join` with faculty/scholar branches, an IIT Mandi institute-domain check at submission (no emailed code), 30-day guide token with resend (0065), office/chair approval with a 15-minute claim, account creation with a single-use recovery link, membership written with the profile, committee shell, provisioning script and Excel export; the 0065 trigger recomputes membership from every live assignment and honours `tenure_end` |
| Committees & progress | DC for PhD/iPhD/Joint PhD, APC for M.Tech (Research) and M.Tech (Coursework); internal and external members; a tokenized read-only review page shows only approved progress reports; committee tokens are 180 days |
| Platform console | Organisation setup and activate/deactivate, feature flags, changelog, and the audited break-glass panel with start, banner, expiry and early end (0066) |
| Account lifecycle | `set_account_status()` is the single writer of `profiles.status` over the five states, with compare-and-set, suspend/alumni rules, the last-super-admin guard and one audit row (0066) |
| Notifications | In-app centre with keyset paging, per-category preferences, real bell count via `GET /api/notifications/count` (`ETag`/304), aggregate delivery metrics for office/chair/platform, event policy with caps/quiet hours/coalescing/dedupe |
| Bulk mail privacy | Audience in `Bcc` above five recipients (40 per provider message); the office/chair seat is resolved into CC; a signed one-click unsubscribe is live with a durable `email_unsubscribes` row |
| Server provisioning | `deploy/configure-pueue-isolation.sh` (per-account Pueue daemons), `deploy/enable-quotas.sh`, `deploy/install-jupyterhub.sh` and `deploy/provision-user.sh`; the portal generates a reviewed per-user script and never executes it. `deploy/setup-cqst-server.sh` is the pre-2026-12-11 bare-host script and is not re-run on the live host |
| Office requests | Any member raises an arrangement/procurement/maintenance/IT request; all members can record support with a comment; the office/chair decides. `CQST/REQ/YYYY/NNNN` |
| Bug reports | In-portal report form; office queue, status, assignee and resolution note; reporter notified |
| PWA / install | Valid manifest and shortcuts, secure-context-only service worker registration, install instructions at `/install`; full install prompts still require HTTPS, which is intentionally not enabled |
| Email coverage | `docs/EMAIL-MATRIX.md`: leave, claims, bookings, meetings, events, announcements, tickets, tasks, resources, compute, minutes and onboarding each notify the next actor; chat sends in-app/push only |
| Directory | Active-member search over the safe `directory` view (0067 excludes on_hold/blocked/alumni), with the approved profile photo |
| Projects | Create, list, detail, add/approve/end members (`office` nominates `pending`; PI/co-PI/chair/super_admin approve) |
| Admin | Accounts (all role keys), five-state lifecycle, role grant/revoke, atomic seat transfer (`transfer_org_seat`; `transfer_chair` is chair/super-admin only since 0071), settings view, org/seat view, audit rows |
| Reports & exports | Official-style leave record and claim report (HTML + PDF), quarterly claims Excel export, onboarding and account exports, public `/verify/[token]` |
| Mail transport | Gmail SMTP verified from the shell and through `/api/mail/probe`; generic SMTP adapter available |
| Health | `/api/health` reports database, storage, mail and signing |
| Backups & integrity | `cqst-backup.timer` nightly at 02:30 IST (14 daily, 8 weekly, 6 monthly snapshots); `cqst-restore --test` verified into a scratch database; `cqst-integrity.timer` verifies the file manifest hourly and reports to `/var/log/cqst-integrity.log` and the audit log |

Roles cover `super_admin`, `chair`, `prof`, `resources_manager`, `office`, `phd`, `iphd`,
`joint_phd`, `mtech`, `mtech_coursework`, `postdoc`, `btech`, `msc`, `project_staff` and
`intern`. Half-day leave is retired for new requests; historical half-day rows still render as
"Half Day" in records and exports.

## New routes, tables and functions at a glance

| Layer | Added by the wave |
|---|---|
| Routes | `/meetings/[id]/edit`, `/calendar/[slug]/edit`, `/calendar/new/event`, `/admin/platform` Access tab, `/admin/org` lifecycle controls, the three-pane `/chat` workspace, shell-preserving loading/error and `src/app/global-error.tsx` |
| API | `GET /api/notifications/count` (bell, ETag), `GET /api/chat/unread` (chat badge, ETag), `POST /api/unsubscribe` (one-click), `GET/POST /api/action` (signed decision, dormant), mail probe, health and exports |
| Tables | `email_unsubscribes` (0064); per-org keys on `events`/`announcements`/`projects`/`resources` (0069), `leave_balances`/`notifications` (0072); `meeting_minutes.revises_id` (0063); `guide_token_expires_at` (0065); chat `teams`/`team_members`/`reactions`/`pins`/`attachments`/`mentions` and the extended channel/message columns (0078), private `chat` bucket (0079) |
| Functions | `app.request_org_id()` (0061), `app.platform_break_glass_active()` and `end_platform_break_glass()` (0066), `public.set_account_status()` (0066), `public.set_org_active()` (0066), `app.update_meeting`/`complete_meeting`/`complete_booking` (0063), org-scoped onboarding sweep (0068), seat-first `transfer_chair` (0071) |

## Partial

| Area | What works | What does not |
|---|---|---|
| **Email automation** | Provider, templates, `email_outbox`, dispatcher route, caps/quiet hours/digest, unsubscribe, delivery events, CC/BCC | The signed `/api/action` endpoint and `email_action_tokens` exist but no call site mints a token or inserts it into mail; approval mail links to the portal |
| **MFA** | GoTrue TOTP enrolment and `/mfa` challenge/enrolment; AAL2 at proxy, guard and actions for privileged roles/seats | Recovery-code UI is not built (office/admin MFA reset via Supabase Auth) |
| **Push notifications** | Manifest, service worker, subscription storage, send helper | Three call sites (leave decision, chat mention/DM/reply, new ticket); most events do not push |
| **Chat integration gate** | Schema, actions, queries, UI and copy as described in [chat-teams.md](./features/chat-teams.md) | The chat RLS allow/deny cases and its Playwright flow are defined in [CHAT_TEAMS_REWRITE.md](./CHAT_TEAMS_REWRITE.md) §8 but have not been run for this revision |
| **Leave documents** | Upload to the private `documents` bucket with magic-byte checks | No server-side virus scanning; the Server Action 1 MB body limit is the practical ceiling |
| **Audit** | Every admin action writes an audit row; hash chain in the table; `/admin/audit` filters by actor/action/entity/date with org/actor scope | No audit CSV export |
| **Multi-org** | Schema, seat authority, per-org keys, active-org header and a two-org RLS fixture | Only CQST is seeded; some policy helpers still test the global role inside the tenant (0070) |

## Not built

- Full-text search / command palette.
- Publication tracking.
- Delegation UI (the table and helper exist; no screen).
- ICS calendar subscription feed (the proxy matcher names `api/ics`, but no handler exists).
- Inbound mail ledger, triage queue and reply-to-decision pipeline (the route is a probe).
- Retention purge scheduler and subject-erasure console.
- TLS / reverse proxy (the app is served over plain HTTP on the LAN).

## Operational gaps

| Item | State |
|---|---|
| GitHub auto-deploy | CI runs typecheck/lint/unit/`test:e2e:list`/build and a separate RLS job; **auto-deploy is not configured** |
| Postgres port exposure | 54322 binds `0.0.0.0`; restrict by firewall if needed |
| Secrets rotation | SSH password and Gmail App Password have appeared in chat; rotate |
| Login rate limiting | Not wired to `consume_rate_limit` in application code; GoTrue may apply its own |

## Test coverage

- Unit tests (`npm test`): the Vitest suite is the unit gate (about 1,005 tests across 65 files at
  this revision), covering leave policy, booking policy and recurrence, provisioning script
  safety, office-request filtering, the access matrix for every role, RBAC, admin permissions,
  crypto, hash chain, email rendering, group mail, escaping, the seat authority rules and the
  platform/onboarding completion contracts.
- Automated RLS suite (`tests/rls/rls-suite.mjs`): 76 live checks, allow **and** deny, across the
  role set and all five profile states, including seat-only actors, the two-org fixture, per-org
  keys, mail/provisioning/bug policies, onboarding intake, committees, progress, TA history,
  returned-leave resubmission, freeze and the leave exemption arithmetic. The suite runs in one
  transaction with savepoints.
- Playwright (`tests/e2e/`): nine critical flows against a seeded local stack — auth, leave,
  projects, claims, bookings, meetings, onboarding, platform and chat. `npm run test:e2e:list`
  compiles them with no server; the run itself needs `supabase start` + `db reset` and the
  no-real-mail setting (`EMAIL_PROVIDER=smtp`, no `SMTP_HOST`). See [E2E.md](./E2E.md).

The chat rewrite also adds unit files (formatting and mentions, unread arithmetic, DM dedupe key)
and `tests/rls/chat-teams.mjs`; the counts above are from the pre-chat run. None of the chat RLS,
Playwright or new unit cases is claimed as run in this revision — they execute at the integration
gate, whose cases are listed in [CHAT_TEAMS_REWRITE.md](./CHAT_TEAMS_REWRITE.md) §8.

## Known defects fixed during the build

Worth recording because each would have broken production:

1. `INSERT ... RETURNING` failed on `leave_requests` because the SELECT policy called a function
   that queried the same table, which cannot see the row mid-statement. Fixed in `0013`.
2. Professor leave could never pass stage one; the policy only allowed the chair to advance it.
   Fixed in `0010`.
3. The service worker cached `/_next/static`, so any deploy could break the app with stale
   chunks. Cache policy rewritten.
4. `[auth.email] enable_signup = false` disabled the email provider entirely, rejecting every
   password login. Corrected to `enabled = true` with global sign-ups off.
5. The weekend/holiday exemption was stored but the day trigger recomputed `total_days` from the
   calendar span, so the quota never shrank. Fixed in `0027`.
6. `transfer_chair()` could never appoint a professor: it granted `chair` while `prof` was still
   present, tripping the 0021 exclusivity trigger. Fixed in `0027`.
7. `meetings` and `meeting_invitees` SELECT policies referenced each other, so every invitee hit
   "infinite recursion detected in policy". Broken with security-definer helpers in `0027`.
8. `INSERT ... RETURNING` failed on meetings, events, announcements, projects, invitations and chat
   channels because their SELECT policies were pure helper calls that cannot see the new row.
   Owner fallbacks added in `0028`.
9. The claims proxy branch allowed office/chair/super_admin to raise a claim for themselves,
   making them claimant and decider. Fixed in `0029`.
10. Chat channels were readable by the whole centre, including direct and support channels.
    Membership scoping added in `0027`.
11. The leave update guard rejected every `approved -> returned` transition, so the office
    raise-back button always failed. Fixed in `0030` (office/super_admin only).
12. `events.audience` did not allow `public`, so the public event page and QR opt-in could never
    find an event. Fixed in `0031`, which also restricts publishing a world-readable event.
13. Project staff drew the 30-day scholar quota; the official form grants 20. Fixed in `0032` at
    balance creation and in `leave_balance_for()`.
14. A live office/chair seat was invisible to `app.is_org_office()` in a secondary org, and every
    write defaulted to the primary org while the chrome showed the second. Fixed by the 0061
    request-org header (and per-org keys in 0069/0072).
15. A role-targeted announcement lost its `announcement_targets` predicate when the function was
    recreated, so the whole centre could see a targeted notice. Fixed in 0067.
16. `leave_balance_for()` hard-coded 30 days where the write path derives 20 for project staff.
    Fixed in 0067.
