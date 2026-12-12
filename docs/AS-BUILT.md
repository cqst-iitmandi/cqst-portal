# As built — implementation status

An honest inventory of what the deployed portal actually does, as distinct from the plan.
Anything marked **partial** or **not built** is intentionally stated here so it is not assumed
working.

## Working end to end

| Area | Evidence |
|---|---|
| Authentication | Email + password via GoTrue; neutral failure messages; sign-out; blocked/suspended accounts refused & sessions revoked; TOTP MFA (AAL2) enforced at `/mfa` for `super_admin`, `chair`, `prof` and enrolled TOTP users |
| Route authorisation | Single matrix in `src/lib/access.ts`, enforced by `requirePageAccess()` on every restricted page (including all 7 roles with `mtech` and proxy `/claims/new`); verified by denial tests |
| Leave | IIT Mandi `4706-13` aligned: 1 Aug – 31 Jul AY (H1/H2), 10-day advance notice, 30 d Personal Leave (21 d stretch cap), separate 30 d Medical pool, Maternity 180 d, Paternity 15 d, no clubbing, station-leave/TA/prior-sanction fields, Chair vs Dean (Academics) sanctioning, office weekend/holiday bridge exemption, office raise-back with a strong reason, returned requests corrected and resubmitted (attempt-versioned), printable `/leave/[ref]/record`, public `/verify/[ref]`, signed email action endpoint `POST /api/action` |
| Approvals | Live queue per stage (`advisor_review` with faculty/office RPC routing, `chair_review`); approve / return / reject with comments; self-approval blocked in app & RLS |
| Bills | Submit with receipts (or proxy entry by office/super_admin with mandatory reason), private storage, signed-URL viewer, office/chair/super_admin decisions (advisors excluded) |
| Calendar | Create, publish, cancel; list and detail; IST-correct grouping; centre-wide (`all`) publishing restricted to `chair`/`office`/`super_admin` |
| Announcements | Create, publish, archive; targeted audiences (`all`, `advisees`, `phd`, `mtech`, `prof`, `office`, `project_staff`); `prof` restricted to own advisees and cannot pin |
| Hall booking | Conflict-checked booking (GiST exclusion + `room_blocks` overlap trigger), confirm/reject/cancel by `office`/`chair`/`super_admin` (0020); recurring series (daily/weekly/monthly, up to 26), outsider invites with QR tickets |
| Meetings | Create (atomically reserving `hall_bookings` when room chosen), invite, accept/decline/tentative, cancel, detail, minutes submitted by invitees and approved by the convener |
| Academic calendar | Office/chair maintain holidays, exams and notices; holidays feed the leave weekend/holiday bridge exemption; notices email the targeted group or role |
| Tasks & Kanban | Group/project tasks with categories (task, deadline, submission, reading, assignment), assignee, priority, due date and submission note/URL; scoped to group members and project members |
| Tickets | Complaints, improvements, maintenance and IT support; priority, assignment, status, resolution note, public and internal comments (internal hidden from the creator) |
| Resources | Books, PDFs, datasets, links and equipment; `common`, role-scoped or user-specific access; time-boxed resource requests approved by a resources manager |
| Compute jobs | Submit a job against the CQST workstation with the 75% fair-use caps (96 CPU, 22 GB, 1 GPU), queue/schedule/run/complete lifecycle, manager notes, live telemetry at `/api/compute/status` |
| Chat | Research-group, WhatsApp-bridge, support and direct channels; membership-scoped visibility (direct/support private), creator auto-enrolled, group channels follow the research group |
| Public events | `/events/[slug]` renders published public events without login; guest opt-in issues a QR ticket; check-in is staff-only |
| Onboarding | Public `/join` form with conditional faculty/scholar branches, IIT Mandi email OTP, guide approval token, office/chair approval, account creation with a single-use recovery link, automatic committee shell, server-provisioning script and a full Excel export; the office can close the form (`onboarding.enabled`) |
| Committees & progress | DC for M.Tech (Research), APC for PhD/iPhD/Joint PhD; internal and external members; external members get a tokenized read-only review page showing only guide-approved progress reports; TA-guide history controlled by office/prof/chair |
| Server provisioning | `deploy/configure-pueue-isolation.sh` (per-account Pueue daemons), `deploy/enable-quotas.sh`, `deploy/install-jupyterhub.sh` and `deploy/provision-user.sh`; the portal generates a reviewed per-user script and never executes it. `deploy/setup-cqst-server.sh` is the pre-2026-12-11 bare-host script and is not re-run on the live host |
| HPC access | Shared Pueue queues (`cpu` 4, `gpu` 1), NAS at `/srv/cqst/nas`, group accounts `cqst_prof`/`cqst_student`, role-based `/guide/server` pages built from the printable server guide, live host inventory in `docs/HPC.md` |
| Office requests | Any CQST member raises an arrangement/procurement/maintenance/IT request; all members can record support with a comment; the office/chair decides. `CQST/REQ/YYYY/NNNN` |
| Bug reports | In-portal bug/feature report form; office queue, status, assignee and resolution note; reporter notified |
| PWA / install | Valid manifest and shortcuts, secure-context-only service worker registration, install instructions at `/install`, in-app banner; full install prompts still require HTTPS, which is intentionally not enabled |
| Email coverage | `docs/EMAIL-MATRIX.md`: leave, claims, bookings, meetings, events, announcements, tickets, tasks, resources, compute, minutes and onboarding each notify the right next actor; chat sends in-app/push notifications only |
| Directory | Active-member search over the safe `directory` view, with the approved profile photo |
| Projects | Create, list, detail, add/approve/end members (`office` nominates `pending`; PI/co-PI/`chair`/`super_admin` approve) |
| Admin | Accounts (all 7 roles incl. `mtech`), hold/block (with global session sign-out)/activate, role grant/revoke (`chair` & `super_admin` only), atomic `transfer_chair` RPC + session sign-out, settings view, audit rows |
| Reports & exports | Official-style leave record and claim report (HTML + PDF), quarterly claims Excel export, public `/verify/[token]` |
| Mail transport | Gmail SMTP verified from the shell and through the app (`/api/mail/probe`) |
| Health | `/api/health` reports database, storage, mail, signing |
| Backups & integrity | `cqst-backup.timer` runs nightly at 02:30 IST (14 daily, 8 weekly, 6 monthly snapshots); `cqst-restore --test` verified into a scratch database; `cqst-integrity.timer` verifies the file manifest hourly and reports to `/var/log/cqst-integrity.log` and the audit log |

Roles now cover `super_admin`, `chair`, `prof`, `resources_manager`, `office`, `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc`, `project_staff` and `intern`. Half-day leave is retired for new requests; historical half-day rows still render as "Half Day" in records and exports.

## Partial

| Area | What works | What does not |
|---|---|---|
| **Email automation** | Provider, templates, `email_outbox` table, dispatcher route, signed email action `GET/POST /api/action` | Dispatcher cron drains queued mail when scheduled; outbound triggering wired to email action tokens |
| **MFA** | GoTrue TOTP enrolment and `/mfa` challenge/enrolment flow; AAL2 enforced for `super_admin`, `chair`, `prof` and enrolled TOTP users | Recovery-code UI is not yet built (office/admin MFA reset via Supabase Auth) |
| **Push notifications** | Manifest, service worker, subscription storage, send helper | No event triggers a push yet. |
| **Leave documents** | Upload to the private `documents` bucket with magic-byte checks | No server-side virus scanning. |
| **Audit** | Every admin action writes an audit row; hash chain in the table | No audit viewer UI yet. |

## Not built

- Full-text search / command palette.
- Publication tracking.
- Delegation UI (the table and helper exist; no screen).
- TLS / reverse proxy (the app is served over plain HTTP on the LAN).

## Operational gaps

| Item | State |
|---|---|
| GitHub auto-deploy | CI runs typecheck/lint/unit/build/RLS; **auto-deploy is not configured** |
| Postgres port exposure | 54322 binds `0.0.0.0`; restrict by firewall if needed |
| Secrets rotation | SSH password and Gmail App Password have appeared in chat; rotate |

## Test coverage

- Unit tests (`npm test`): 209 tests covering leave policy (IIT Mandi `4706-13` rules, Aug 1 AY, H1/H2, 10-day advance notice, 21-day stretch cap, no-clubbing, weekend/holiday bridge exemption, separate Medical/Maternity/Paternity pools, project-staff 20-day entitlement, half-day retirement), booking policy and recurrence expansion, provisioning script safety, office-request filtering, access matrix (all roles including `mtech_coursework`, `intern`, `iphd`, `joint_phd`, `postdoc` and `resources_manager`), RBAC helpers, admin permissions, crypto, hash chain, email rendering, group mail, HTML escaping.
- Automated RLS verification suite (`tests/rls/rls-suite.mjs`): 29 checks exercising allow **and** deny paths across all roles and profile states, including the operational tables (calendar, tasks, tickets, resources, compute, minutes, invites, chat, office requests), onboarding intake, committees, progress reports, TA history, office raise-back, returned-leave resubmission, public events and the leave exemption arithmetic.
- Playwright smoke tests: **not wired yet** (no config or `tests/e2e/` in this repo).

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
