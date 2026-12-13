# CQST Portal — feature guide

**Scope of this document set.** Everything here describes the portal as built at commit
`3fcdab6` on `fix/deep-audit-p0`. Only the Centre for Quantum Science and Technologies
(CQST), IIT Mandi, is seeded and supported. Institute-level offices above the Centre — the Dean
(Academics), the Dean (Students), the Director and their staff — have no account, no queue and no
screen in this portal. Where an ordinance requires Dean sanction, the portal records the Chair's
endorsement and the sanctioning authority on the record; the actual Dean decision is made outside
the portal.

If this document and the code disagree, the code and SQL are the authority and this document is
the bug.

---

## What the product is

The CQST Portal is an invitation-only web application for one research centre. It replaces
approval-by-email-chain with a single record for:

- **Leave** — scholar/project-staff/faculty leave under IIT Mandi ordinance `4706-13`, with a
  guide or office first stage, a Chair final stage, balances, overlap/clubbing/quota rules,
  printable records and public hash verification.
- **Bills and contingency claims** — submit bills with a receipt per line item; decide them on an
  office, guide or guide → chair route; print a claim record and export a quarterly register.
- **Hall booking and meetings** — conflict-checked room booking with a database exclusion
  constraint, recurring series, outsider tickets, meetings with RSVP, and minutes approved by the
  convener.
- **Calendar and communications** — internal events, a public event page with QR ticketing, an
  academic calendar that feeds the leave holiday rule, announcements with audience targeting,
  and a notification centre with per-category channel preferences.
- **People and access** — a public onboarding form with email OTP and guide approval, office
  account decisions, MTP/internship assignments that bound a course student's access, guide
  (advisor) assignment, research groups, projects, committees and progress reports.
- **Operations** — leave freezes, claim/report cycles, TA incharges and duties, the audit log,
  organisation seats, feature flags, a platform changelog and the super-administrator console.

Email is treated as evidence: every workflow message is persisted in `email_outbox`, formal
decisions carry references, and leave decisions can be made from a signed single-use link. Bulk
audiences above five recipients are BCC-only, a hard bounce suppresses the address, and the outbox
key is per record transition. CC roles and the one-click unsubscribe are still policy intent rather
than runtime behaviour: see [notifications-and-email.md](./features/notifications-and-email.md) §6
and §8 for the exact behaviour and the open gaps.

---

## Roles at a glance

The database role keys are in `src/types/database.ts`; labels and ranks are in
`src/lib/rbac.ts`. A person may hold several roles; permissions are the union. Rank decides who
may grant what (`src/lib/rbac.ts` `canGrantRole`, `src/components/admin/permissions.ts`).

| Role key                                                           | Label                              | Rank | Usual holder                                        |
| ------------------------------------------------------------------ | ---------------------------------- | ---: | --------------------------------------------------- |
| `super_admin`                                                      | Super Administrator                |  100 | Platform/technical owner                            |
| `chair`                                                            | Chairperson, CQST                  |   80 | The Centre's Chair                                  |
| `prof`                                                             | Professor / Faculty Advisor        |   60 | CQST faculty, project PIs                           |
| `resources_manager`                                                | Resources Manager                  |   45 | Secondary role for resources and compute scheduling |
| `office`                                                           | Office Staff                       |   40 | CQST office team                                    |
| `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc` | Research scholars                  |   20 | Degree/project scholars                             |
| `btech`, `msc`                                                     | Course-based students              |   20 | MTP / M.Sc project students                         |
| `project_staff`                                                    | Project Staff (JRF/SRF/RA)         |   20 | Project-funded staff                                |
| `intern`                                                           | Research Intern / Visiting Student |   10 | Short-term intern                                   |

### Role matrix (capability, not screen visibility)

| Capability                                |           super_admin            |                    chair                     |           prof           |                      office                       | research scholars / project staff |   btech / msc / intern    |
| ----------------------------------------- | :------------------------------: | :------------------------------------------: | :----------------------: | :-----------------------------------------------: | :-------------------------------: | :-----------------------: |
| Sign in, edit own profile, read directory |               Yes                |                     Yes                      |           Yes            |                        Yes                        |                Yes                |    Yes, while assigned    |
| MFA (AAL2)                                |             Required             |                   Required                   |         Required         |                     Required                      |     Required only if enrolled     | Required only if enrolled |
| Raise own leave                           | No queue route; DB override only |                      No                      |           Yes            |                        Yes                        |      Yes (not course-based)       |   No — office enters it   |
| Recommend leave (stage 1)                 |         DB override only         |                     Yes                      |   Own primary advisees   |              Faculty/office requests              |                No                 |            No             |
| Final leave decision (stage 2)            |         DB override only         |   Yes, except the project-PI single stage    |            No            |                        No                         |                No                 |            No             |
| Submit own bill/contingency               |                No                |                      No                      |           Yes            |                        No                         |                Yes                |            No             |
| Decide a bill                             |         DB override only         |                      No                      |            No            |                        Yes                        |                No                 |            No             |
| Book a hall room                          |               Yes                |                     Yes                      |           Yes            |                        Yes                        |                Yes                |    Yes, while assigned    |
| Auto-confirm own booking                  |               Yes                |                     Yes                      |            No            |                        Yes                        |                No                 |            No             |
| Call a meeting                            |               Yes                |                     Yes                      |           Yes            |                        Yes                        |                No                 |            No             |
| Create/publish an event                   |               Yes                |                     Yes                      |  Own, non-wide audience  |                        Yes                        |                No                 |            No             |
| Publish an announcement                   |               Yes                |                     Yes                      |     To own advisees      |                        Yes                        |                No                 |            No             |
| Create a project                          |               Yes                |                     Yes                      |     Yes (self as PI)     |                  Yes, with a PI                   |                No                 |            No             |
| Form a committee / supervise MTP          |               Yes                |                     Yes                      | Own scholars/assignments |                        Yes                        |                No                 |            No             |
| Manage accounts, roles, seats             |               Yes                | Accounts; grants below chair; no super_admin |            No            | Accounts/status below super_admin; no role grants |                No                 |            No             |
| Platform console (orgs, flags, changelog) |               Yes                |                      No                      |            No            |                        No                         |                No                 |            No             |

`office` is treated as privileged by `isPrivileged()` in `src/lib/rbac.ts`, so AAL2 is enforced
for office accounts as well as chair, professor and super-admin. A live office/chair **seat**
(`org_role_seats`) carries the same obligation even when the person's portal role is not
privileged: `requiresMfa()` in `src/lib/authority.ts` adds the seat flags, and `getSession()`
resolves it once per request for the guard, the actions and the settings page. This is stricter
than the older `docs/ROLES.md` wording.

### Course-based boundary (btech / msc / intern)

These three roles are the only ones whose portal access depends on a dated assignment
(`supabase/migrations/0049_student_access.sql`, mirrored in `src/lib/access.ts`):

- `btech` / `msc`: access requires a live `mtp_students` row **or** a live `internships` row;
  `ends_on` is inclusive.
- `intern`: access requires a live `internships` row. An external intern has no mailbox.
- Any account holding one of the other twelve role keys is unconditional.
- With no live assignment the shell redirects to `/access-ended`; the account and records are
  kept, and the office extends or ends the assignment rather than deleting anything.

Course-based students cannot raise leave or claims themselves; the office raises leave on their
behalf and there is no claim path for them.

---

## Route map

All authenticated routes live under `src/app/(app)/`. Access is enforced by
`requirePageAccess()` (`src/server/auth/guard.ts`) against the single table in
`src/lib/access.ts`; a live office/chair **seat** grants the routes its legacy role is listed
for, no more. The proxy (`src/proxy.ts` → `src/lib/supabase/middleware.ts`) adds session refresh,
blocked/suspended sign-out, AAL2 enforcement and anonymous redirects.

| Route                                                                               | Who can open it                                                                        | Domain doc                                   |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------- |
| `/login`, `/forgot-password`, `/reset-password`, `/mfa`                             | Public / signed-in respectively                                                        | identity-and-access                          |
| `/access-ended`                                                                     | Signed-in course student with no live assignment                                       | student-access-mtp-intern                    |
| `/dashboard`                                                                        | Every role                                                                             | identity-and-access                          |
| `/profile`, `/settings`                                                             | Every role                                                                             | identity-and-access, notifications-and-email |
| `/directory`                                                                        | Every role                                                                             | identity-and-access                          |
| `/leave`, `/leave/new`, `/leave/[ref]`, `/leave/[ref]/record`                       | Everyone except the platform role; `/leave/new` excludes chair and course-based roles  | leave                                        |
| `/approvals`                                                                        | chair, prof, office (the platform role is data-blind)                                  | leave, claims                                |
| `/claims`, `/claims/new`, `/claims/[id]`, `/claims/[id]/record/pdf`                 | Everyone except the platform role; `/claims/new` excludes chair and course-based roles | claims                                       |
| `/bookings`, `/bookings/new`, `/bookings/[id]`                                      | Everyone                                                                               | bookings-meetings-calendar                   |
| `/meetings`, `/meetings/[id]`                                                       | Everyone; `/meetings/new` is academic staff only                                       | bookings-meetings-calendar                   |
| `/calendar`, `/calendar/[slug]`, `/calendar/academic`, `/calendar/new`              | Everyone; creation is academic staff only                                              | bookings-meetings-calendar                   |
| `/events/[slug]`                                                                    | Public (published `public` events only)                                                | bookings-meetings-calendar                   |
| `/announcements`, `/announcements/[id]`, `/announcements/new`                       | Everyone signed in may read; creation is chair/prof/office only                        | notifications-and-email                      |
| `/notifications`                                                                    | Every role                                                                             | notifications-and-email                      |
| `/projects`, `/projects/new`, `/projects/[code]`                                    | Academic staff                                                                         | student-access-mtp-intern                    |
| `/admin/groups`, `/admin/advisees`                                                  | Academic staff / staff                                                                 | student-access-mtp-intern                    |
| `/admin/committees`, `/admin/committees/[scholarId]`                                | chair, office, prof (not the platform role)                                            | student-access-mtp-intern                    |
| `/committee/[token]`                                                                | Public bearer-token review page                                                        | student-access-mtp-intern                    |
| `/supervision`                                                                      | Academic staff; the nav link appears only with an assignment                           | student-access-mtp-intern                    |
| `/assignment`                                                                       | btech/msc/intern with a live assignment                                                | student-access-mtp-intern                    |
| `/progress`                                                                         | Every role (scholars submit; guides/office/chair decide)                               | student-access-mtp-intern                    |
| `/tasks`, `/tickets`, `/resources`, `/compute`, `/chat`, `/requests`, `/bugs`       | Every role                                                                             | admin-and-platform                           |
| `/join`, `/join/verify`, `/join/guide/[token]`                                      | Public                                                                                 | onboarding-and-accounts                      |
| `/admin`, `/admin/users`, `/admin/users/new`, `/admin/users/[id]`                   | super_admin, chair, office                                                             | onboarding-and-accounts                      |
| `/admin/onboarding`, `/admin/onboarding/[id]`                                       | super_admin, chair, office                                                             | onboarding-and-accounts                      |
| `/admin/students`                                                                   | super_admin, chair, office                                                             | student-access-mtp-intern                    |
| `/admin/operations`, `/admin/audit`, `/admin/org`, `/admin/requests`, `/admin/bugs` | super_admin, chair, office                                                             | admin-and-platform                           |
| `/admin/rooms`                                                                      | super_admin, chair, office                                                             | admin-and-platform                           |
| `/admin/settings`                                                                   | super_admin only (office/chair are redirected)                                         | admin-and-platform                           |
| `/admin/platform`                                                                   | super_admin only; not reachable through an org seat                                    | admin-and-platform                           |
| `/guide`, `/guide/server/**`                                                        | Every role                                                                             | admin-and-platform                           |
| `/verify/[token]`                                                                   | Public, unguessable token                                                              | leave                                        |
| `/install`                                                                          | Public PWA instructions                                                                | admin-and-platform                           |
| `/api/*`                                                                            | Route-specific (cron secret, signed token, session, QR)                                | domain docs                                  |

Server-action-only features with no page of their own are called out in the domain documents.
The API-only surfaces are the export/health/probe endpoints and the signed `/api/action` endpoint;
the rest of the product is page-driven.

---

## Domain documents

| Document                                                                  | Covers                                                                                                                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [identity-and-access.md](./features/identity-and-access.md)               | Sign-in, MFA, password reset, sessions, account states, profile, settings, directory, route/seat authority, org switching.                                                                              |
| [leave.md](./features/leave.md)                                           | Leave policy, balances, submission, guide/office/chair chain, returns, resubmission, withdrawal, records, PDF/QR verification, leave freeze, delegation data.                                           |
| [claims.md](./features/claims.md)                                         | Bills and contingency claims, receipt upload, routing, decisions, return/resubmission, claim record PDF, quarterly exports and claim cycles.                                                            |
| [onboarding-and-accounts.md](./features/onboarding-and-accounts.md)       | Public `/join`, email OTP, guide approval, office approval/rejection, account creation, recovery links, advisor assignment, provisioning script.                                                        |
| [bookings-meetings-calendar.md](./features/bookings-meetings-calendar.md) | Hall booking, conflict/buffer rules, recurring series, outsider QR tickets, meetings and RSVP, minutes, events (internal/public), academic calendar.                                                    |
| [notifications-and-email.md](./features/notifications-and-email.md)       | In-app notification centre, per-category preferences, event policy, caps/quiet hours/digest, email outbox/dispatch, templates, announcements, platform changelog, signed link delivery.                 |
| [admin-and-platform.md](./features/admin-and-platform.md)                 | Admin console, offices/roles/status, seat transfer, operations, audit, org setup, feature flags, platform changelog, tickets, resources, compute, chat, office requests, bug reports, reference guides. |
| [student-access-mtp-intern.md](./features/student-access-mtp-intern.md)   | MTP/internship boundary, office assignment counter, student self-view, supervision, projects, tasks, committees, progress reports and external review links.                                            |
| [data-and-security.md](./features/data-and-security.md)                   | Schema/RLS posture, helper functions, hash chains, storage buckets, exports, rate limits, headers, email-link security and the operational gaps a deployer must know.                                   |

---

## Cross-cutting rules a reviewer should know

1. **The database is the authority.** Every server action re-derives the user from the session,
   validates with Zod, then performs a query that RLS may still deny. Hiding a link is never the
   only control (`src/lib/access.ts`, `src/server/auth/guard.ts`,
   `supabase/migrations/0002_rls.sql`, `0043`, `0045`, `0046`, `0049`, `0052`).
2. **Organisation scope is CQST.** `org_units` seeds only CQST. A live office/chair seat wins; the
   legacy global `office`/`chair` role is a transitional bridge only while the org has no live seat
   (`0045`, `session.ts`, `src/lib/authority.ts`). A transferred-out holder's role row survives for
   the audit trail but carries no authority.
3. **Nothing is deleted for convenience.** Leave, claims, approvals and audit rows are kept;
   accounts are held/blocked, assignments are ended, and records are cancelled or completed.
   The only hard deletes in actions are rollback of a half-created record and auth-user cleanup
   after a failed account creation.
4. **Workflow transitions are database RPCs.** Leave (0058) and claim approval (0055) refuse a bare
   status/stage update; the decision, its approval evidence and the audit row commit together.
5. **One notification decision, one mail transport.** The policy engine decides the channel per
   recipient; recipients come from the seat-aware resolver; the outbox key is per record
   transition; bulk mail is BCC-only above five recipients.
6. **Freeze is read-only, including for approvers.** `app.is_frozen(module, user)` plus
   restrictive RLS policies in `0046` deny writes; the office/chair lifts a freeze through an
   audited action.
7. **Course-based access expires by date.** The role remains; the assignment dates and
   `app.has_active_student_access()` decide whether the portal opens.
8. **Dean/above flows stop at the Chair.** `leave_requests.sanctioning_authority` records
   `dean_academics` for Medical, Maternity, Paternity, Special, Duty and Research leave; the
   Chair stage is labelled "Endorse & forward". There is no Dean account or Dean action.

---

## Reading the acceptance checks

Each domain document ends with manual checks a reviewer can run in a browser against a seeded
environment. They are deliberately not automated tests: this repository has no Playwright suite
(`tests/e2e/` does not exist), and the existing automated gates are `npm run typecheck`,
`npm run lint`, `npm test` and `npm run test:rls`.
