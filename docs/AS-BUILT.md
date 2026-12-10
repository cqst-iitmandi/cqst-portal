# As built — implementation status

An honest inventory of what the deployed portal actually does, as distinct from the plan.
Anything marked **partial** or **not built** is intentionally stated here so it is not assumed
working.

## Working end to end

| Area | Evidence |
|---|---|
| Authentication | Email + password via GoTrue; neutral failure messages; sign-out; blocked/suspended accounts refused & sessions revoked; TOTP MFA (AAL2) enforced at `/mfa` for `super_admin`, `chair`, `prof` and enrolled TOTP users |
| Route authorisation | Single matrix in `src/lib/access.ts`, enforced by `requirePageAccess()` on every restricted page (including all 7 roles with `mtech` and proxy `/claims/new`); verified by denial tests |
| Leave | IIT Mandi `4706-13` aligned: 1 Aug – 31 Jul AY (H1/H2), 10-day advance notice, 30 d Personal Leave (21 d stretch cap), separate 30 d Medical pool, Maternity 180 d, Paternity 15 d, no clubbing, station-leave/TA/prior-sanction fields, Chair vs Dean (Academics) sanctioning, printable `/leave/[ref]/record`, public `/verify/[ref]`, signed email action endpoint `POST /api/action` |
| Approvals | Live queue per stage (`advisor_review` with faculty/office RPC routing, `chair_review`); approve / return / reject with comments; self-approval blocked in app & RLS |
| Bills | Submit with receipts (or proxy entry by office/super_admin with mandatory reason), private storage, signed-URL viewer, office/chair/super_admin decisions (advisors excluded) |
| Calendar | Create, publish, cancel; list and detail; IST-correct grouping; centre-wide (`all`) publishing restricted to `chair`/`office`/`super_admin` |
| Announcements | Create, publish, archive; targeted audiences (`all`, `advisees`, `phd`, `mtech`, `prof`, `office`, `project_staff`); `prof` restricted to own advisees and cannot pin |
| Hall booking | Conflict-checked booking (GiST exclusion + `room_blocks` overlap trigger), confirm/reject/cancel by `office`/`super_admin` (`chair` excluded) |
| Meetings | Create (atomically reserving `hall_bookings` when room chosen), invite, accept/decline/tentative, cancel, detail |
| Directory | Active-member search over the safe `directory` view |
| Projects | Create, list, detail, add/approve/end members (`office` nominates `pending`; PI/co-PI/`chair`/`super_admin` approve) |
| Admin | Accounts (all 7 roles incl. `mtech`), hold/block (with global session sign-out)/activate, role grant/revoke (`chair` & `super_admin` only), atomic `transfer_chair` RPC + session sign-out, settings view, audit rows |
| Mail transport | Gmail SMTP verified from the shell and through the app (`/api/mail/probe`) |
| Health | `/api/health` reports database, storage, mail, signing |

## Partial

| Area | What works | What does not |
|---|---|---|
| **Email automation** | Provider, templates, `email_outbox` table, dispatcher route, signed email action `GET/POST /api/action` | Dispatcher cron drains queued mail when scheduled; outbound triggering wired to email action tokens |
| **MFA** | GoTrue TOTP enrolment and `/mfa` challenge/enrolment flow; AAL2 enforced for `super_admin`, `chair`, `prof` and enrolled TOTP users | Recovery-code UI is not yet built (office/admin MFA reset via Supabase Auth) |
| **Push notifications** | Manifest, service worker, subscription storage, send helper | No event triggers a push yet. |
| **Leave documents** | Upload to the private `documents` bucket with magic-byte checks | No server-side virus scanning. |
| **Audit** | Every admin action writes an audit row; hash chain in the table | No audit viewer UI yet. |

## Not built

- Event registration and attendance (events exist; sign-up does not).
- Recurring events / RRULE expansion.
- Email template editor.
- Full-text search / command palette.
- Publication tracking.
- Meeting minutes and action items.
- CSV/XLSX exports.
- Delegation UI (the table and helper exist; no screen).
- TLS / reverse proxy (the app is served over plain HTTP on the LAN).

## Operational gaps

| Item | State |
|---|---|
| Nightly backup timer | Script exists (`deploy/backup.sh`); **systemd timer not installed** |
| GitHub auto-deploy | Workflow exists; **repo secrets not set**, so it skips |
| Postgres port exposure | 54322 binds `0.0.0.0`; restrict by firewall if needed |
| Secrets rotation | SSH password and Gmail App Password have appeared in chat; rotate |

## Test coverage

- Unit tests (`npm test`): leave policy (IIT Mandi `4706-13` rules, Aug 1 AY, H1/H2, 10-day advance notice, 21-day stretch cap, no-clubbing, separate Medical/Maternity/Paternity pools), booking policy, access matrix (all 7 roles including `mtech` and proxy `/claims/new`), RBAC helpers, admin permissions, crypto, hash chain, email rendering, group mail.
- Automated RLS verification suite (`tests/rls/rls-suite.mjs`): exercises allow and deny paths across all 7 roles and profile states (`active`, `on_hold`, `blocked`, `suspended`, `alumni`).
- Playwright smoke tests: sign-in page, anonymous redirects, security headers.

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
