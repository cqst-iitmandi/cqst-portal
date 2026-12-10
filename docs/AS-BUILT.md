# As built — implementation status

An honest inventory of what the deployed portal actually does, as distinct from the plan.
Anything marked **partial** or **not built** is intentionally stated here so it is not assumed
working.

## Working end to end

| Area | Evidence |
|---|---|
| Authentication | Email + password via GoTrue; neutral failure messages; sign-out; blocked accounts refused |
| Route authorisation | Single matrix in `src/lib/access.ts`, enforced by `requirePageAccess()` on every restricted page; verified by denial tests |
| Leave | Submit (self, or office on behalf), document upload, quota/clash validation, advisor/office → chair decisions, signed approval chain, balance sync, withdraw, timeline, proxy watermark |
| Approvals | Live queue per stage; approve / return / reject with comments |
| Bills | Submit with receipts, private storage, signed-URL viewer, office decisions |
| Calendar | Create, publish, cancel; list and detail; IST-correct grouping |
| Announcements | Create, publish, archive; audience; list and detail |
| Hall booking | Conflict-checked booking (GiST exclusion), confirm/reject/cancel, room blocks |
| Meetings | Create, invite, accept/decline/tentative, cancel, detail |
| Directory | Search over the safe view |
| Projects | Create, list, detail, add/approve/end members |
| Admin | Accounts, hold/block/activate, role grant/revoke, atomic chair transfer, settings view, audit rows |
| Mail transport | Gmail SMTP verified from the shell and through the app (`/api/mail/probe`) |
| Health | `/api/health` reports database, storage, mail, signing |

## Partial

| Area | What works | What does not |
|---|---|---|
| **Email automation** | Provider, templates, `email_outbox` table, dispatcher route | **Nothing drains the outbox.** Submitting a request does not send mail. The dispatcher is still a stub. |
| **MFA** | GoTrue TOTP enrolment enabled; policy requires it for super_admin, chair, prof | **The app does not enforce AAL2.** A privileged user can sign in with a password alone. |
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

- 138 unit tests (`npm test`): leave policy, booking policy, access matrix, crypto, hash chain,
  email rendering, group mail.
- Playwright smoke tests: sign-in page, anonymous redirects, security headers.
- No automated RLS test suite yet; RLS was exercised manually against the running stack.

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
