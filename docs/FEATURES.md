# CQST Portal — feature guide

**Scope of this document set.** Everything here describes the portal as built on
`fix/deep-audit-p0`, including the multi-org wave through migration `0079` and the chat
rewrite. Only the Centre for
Quantum Science and Technologies (CQST), IIT Mandi, is seeded and supported. Institute-level
offices above the Centre — the Dean (Academics), the Dean (Students), the Director and their
staff — have no account, no queue and no screen in this portal. Where an ordinance requires Dean
sanction, the portal records the Chair's endorsement and the sanctioning authority on the record;
the actual Dean decision is made outside the portal.

Two changes since the first edition of these documents are structural, not cosmetic:

- **The live office/chair seat is the authority.** A global `office`/`chair` role is a
  transitional marker that applies only while the person is primary in an org with no live seat.
  Every action, route and RLS policy in this wave asks the seat first. The deliberate exception is
  the platform `super_admin`, which is outside the org plane (see [SECURITY.md](./SECURITY.md) §4).
- **The active organisation is a request fact, not a cookie the database cannot see.** The proxy
  re-validates the member's pick against `org_memberships` and stamps it as the `x-org-id` header;
  `app.active_org_id()` (0061) accepts that header only for an org where the caller has a live
  active membership. Reads still union every live membership; writes and `org_id` defaults follow
  the active org. Tenant keys are per org (`(org_id, slug)`, `(org_id, code)`,
  `(org_id, user_id, academic_year)`; 0069 and 0072).

If this document and the code disagree, the code and SQL are the authority and this document is
the bug.

---

## What the product is

The CQST Portal is an invitation-only web application for one research centre. It replaces
approval-by-email-chain with a single record for:

- **Leave** — scholar/project-staff/faculty leave under IIT Mandi ordinance `4706-13`, with a
  guide or office first stage and a Chair final stage (a `project_staff` request closes at the
  project PI in one stage), balances, overlap/clubbing/quota rules, printable records and public
  hash verification.
- **Bills and contingency claims** — submit bills with a receipt per line item; decide them on an
  office, guide or guide → chair route; print a claim record and export a quarterly register.
- **Hall booking and meetings** - conflict-checked room booking with a database exclusion
  constraint, recurring series, outsider tickets, meetings with RSVP, in-place reschedule, a
  completion transition, and minutes approved by the convener.
- **Calendar and communications** — internal events, a public event page with QR ticketing, an
  academic calendar that feeds the leave holiday rule, announcements with audience targeting,
  and a notification centre with per-category channel preferences.
- **Chat** — an in-portal Teams-style workspace: public/private teams, standard/private channels,
  direct and group messages, one-level threads, reactions, pins, `@mentions`, attachments, search,
  read state, mute, archive and ephemeral presence. Nothing leaves the portal and no message is
  emailed.
- **People and access** — a public onboarding form with an institute-domain check and guide
  approval, office account decisions, MTP/internship assignments that bound a course student's
  access, guide (advisor) assignment, research groups, projects, committees and progress reports.
- **Operations** — leave freezes, claim/report cycles, TA incharges and duties, the audit log,
  organisation seats and lifecycle, the five-state account lifecycle, feature flags, a platform
  changelog, audited break-glass and the super-administrator console.

Email is treated as evidence: every workflow message is persisted in `email_outbox`, formal
decisions carry references, the accountable office/chair seat is copied on seat-shaped mail, bulk
audiences above five recipients are BCC-only, a hard bounce suppresses the address, and the outbox
key is per record transition. Routine mail carries a signed one-click `List-Unsubscribe` link
backed by the durable `email_unsubscribes` table; decision, security and statutory mail ignores the
opt-out. Approval mail links to the portal: the signed `/api/action` endpoint and the
`email_action_tokens` schema exist, but no current call site mints an action token, so decisions
are recorded in the portal (see [leave.md](./features/leave.md) §6).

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
| Platform console (orgs, flags, changelog, break-glass) |     Yes                |                      No                      |            No            |                        No                         |                No                 |            No             |

`office` is treated as privileged by `isPrivileged()` in `src/lib/rbac.ts`, so AAL2 is enforced
for office accounts as well as chair, professor and super-admin. A live office/chair **seat**
(`org_role_seats`) carries the same obligation even when the person's portal role is not
privileged: `requiresMfa()` in `src/lib/authority.ts` adds the seat flags, the proxy resolves the
same role/seat/flag facts and stamps `x-org-id` before the request reaches Postgres, and
`getSession()` resolves the answer once per request for the guard, the actions and the settings
page. This is stricter than the older `docs/ROLES.md` wording and is why a seat-only office holder
at AAL1 is sent to `/mfa` before an export or an admin action runs.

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
blocked/suspended sign-out, AAL2 enforcement, the validated `x-org-id` stamp and anonymous
redirects.

| Route                                                                                                   | Who can open it                                                                                       | Domain doc                                   |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `/login`, `/forgot-password`, `/reset-password`, `/mfa`                                                 | Public / signed-in respectively                                                                       | identity-and-access                          |
| `/access-ended`                                                                                         | Signed-in course student with no live assignment                                                      | student-access-mtp-intern                    |
| `/dashboard`, `/profile`, `/settings`, `/directory`                                                     | Every role, including the platform role                                                               | identity-and-access, notifications-and-email |
| `/leave`, `/leave/new`, `/leave/[ref]`, `/leave/[ref]/record`, `/leave/[ref]/record/pdf`                | Every member role (not the platform role); `/leave/new` excludes chair and course-based roles          | leave                                        |
| `/approvals`                                                                                            | chair, prof, office (the platform role is data-blind)                                                 | leave, claims                                |
| `/claims`, `/claims/new`, `/claims/[id]`, `/claims/[id]/record/pdf`                                     | Every member role (not the platform role); `/claims/new` excludes chair and course-based roles         | claims                                       |
| `/bookings`, `/bookings/new`, `/bookings/[id]`                                                          | Every member role (not the platform role)                                                             | bookings-meetings-calendar                   |
| `/meetings`, `/meetings/[id]`, `/meetings/[id]/edit`                                                    | Every member role; `/meetings/new` is academic staff only; editing is the convener or staff            | bookings-meetings-calendar                   |
| `/calendar`, `/calendar/[slug]`, `/calendar/[slug]/edit`, `/calendar/academic`, `/calendar/new`, `/calendar/new/event` | Every member role; creation is academic staff only, and an event is editable by its creator or staff | bookings-meetings-calendar                   |
| `/events/[slug]`                                                                                        | Public (published `public` events only)                                                               | bookings-meetings-calendar                   |
| `/announcements`, `/announcements/[id]`, `/announcements/new`                                           | Any signed-in role may read; creation is chair/prof/office only                                       | notifications-and-email                      |
| `/notifications`                                                                                        | Every member role                                                                                     | notifications-and-email                      |
| `/projects`, `/projects/new`, `/projects/[code]`                                                        | Academic staff                                                                                        | student-access-mtp-intern                    |
| `/admin/groups`, `/admin/groups/[id]`, `/admin/advisees`                                                | Academic staff / staff                                                                                | student-access-mtp-intern                    |
| `/admin/committees`, `/admin/committees/[scholarId]`                                                    | chair, office, prof (not the platform role)                                                           | student-access-mtp-intern                    |
| `/committee/[token]`                                                                                    | Public bearer-token review page                                                                       | student-access-mtp-intern                    |
| `/supervision`                                                                                          | Academic staff, including the platform role; the nav link appears only with an assignment             | student-access-mtp-intern                    |
| `/assignment`                                                                                           | btech/msc/intern with a live assignment                                                               | student-access-mtp-intern                    |
| `/progress`                                                                                             | Every member role (scholars submit; guides/office/chair decide)                                       | student-access-mtp-intern                    |
| `/tasks`, `/tickets`, `/tickets/[id]`, `/resources`, `/compute`, `/requests`, `/requests/[id]`, `/bugs`, `/bugs/[id]` | Every member role                                                       | admin-and-platform                           |
| `/chat`                                                                                                 | Every member role; a private team, private channel or DM only as a member                             | chat-teams                                   |
| `/join`, `/join/guide/[token]` (and `/join/verify`, a redirect)                                           | Public                                                                                                | onboarding-and-accounts                      |
| `/admin`, `/admin/users`, `/admin/users/new`, `/admin/users/[id]`                                       | super_admin, chair, office (seat or legacy bridge)                                                    | onboarding-and-accounts                      |
| `/admin/onboarding`, `/admin/onboarding/[id]`                                                           | super_admin, chair, office                                                                            | onboarding-and-accounts                      |
| `/admin/students`                                                                                       | super_admin, chair, office                                                                            | student-access-mtp-intern                    |
| `/admin/operations`, `/admin/audit`, `/admin/org`, `/admin/requests`, `/admin/bugs`                     | super_admin, chair, office                                                                            | admin-and-platform                           |
| `/admin/rooms`                                                                                          | super_admin, chair, office                                                                            | admin-and-platform                           |
| `/admin/settings`                                                                                       | super_admin only (office/chair are redirected)                                                        | admin-and-platform                           |
| `/admin/platform`                                                                                       | super_admin only; not reachable through an org seat                                                   | admin-and-platform                           |
| `/guide`, `/guide/server/**`                                                                            | Every member role                                                                                     | admin-and-platform                           |
| `/verify/[token]`                                                                                       | Public, unguessable token                                                                             | leave                                        |
| `/install`                                                                                              | Public PWA instructions                                                                               | admin-and-platform                           |
| `/api/*`                                                                                                | Route-specific (cron secret, session, QR, signed unsubscribe, export gate)                            | domain docs                                  |

The table is `ROUTE_ACCESS` in `src/lib/access.ts`, matched by longest prefix. Two distinctions
matter:

- `EVERYONE` lists the fourteen member role keys and **not** `super_admin`; `PORTAL` adds the
  platform role. That is why the platform account can open `/dashboard`, `/profile`, `/settings`,
  `/directory` and `/announcements`, but not `/leave`, `/claims`, `/bookings`, `/tasks` or another
  member surface. It reads academic decision records (leave, claims, progress) only through the
  audited break-glass grant described in [admin-and-platform.md](./features/admin-and-platform.md)
  §3.6; account/audit administration and the operational request/bug queues under `/admin` are its
  own platform scope.
- A live office/chair seat grants exactly the routes its legacy role is listed on. `/leave/new`
  and `/claims/new` deliberately omit `chair`, so a chair seat is excluded too.

Server-action-only features with no page of their own are called out in the domain documents.
The API-only surfaces are the export/health/probe endpoints, the notification-bell and chat-unread
counts, the one-click unsubscribe and the exported compute/check-in routes; the rest of the product
is page-driven.

---

## Domain documents

| Document                                                                  | Covers                                                                                                                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [identity-and-access.md](./features/identity-and-access.md)               | Sign-in, MFA, password reset, sessions, account states, profile, settings, directory, route/seat authority, org switching.                                                                              |
| [leave.md](./features/leave.md)                                           | Leave policy, balances, submission, guide/office/chair chain, returns, resubmission, withdrawal, records, PDF/QR verification, leave freeze, delegation data.                                           |
| [claims.md](./features/claims.md)                                         | Bills and contingency claims, receipt upload, routing, decisions, return/resubmission, claim record PDF, quarterly exports and claim cycles.                                                            |
| [onboarding-and-accounts.md](./features/onboarding-and-accounts.md)       | Public `/join` with an institute-domain check, guide approval, office approval/rejection, account creation, recovery links, advisor assignment, provisioning script.                                       |
| [bookings-meetings-calendar.md](./features/bookings-meetings-calendar.md) | Hall booking, conflict/buffer rules, recurring series, outsider QR tickets, meetings and RSVP, minutes, events (internal/public), academic calendar.                                                    |
| [chat-teams.md](./features/chat-teams.md)                                 | Teams, standard/private channels, DMs and group DMs, one-level threads, reactions, pins, mentions, attachments, search, read state, presence, permission model, private `chat` bucket and file map.       |
| [notifications-and-email.md](./features/notifications-and-email.md)       | In-app notification centre, per-category preferences, event policy, caps/quiet hours/digest, outbox/dispatch, delivery metrics, bell endpoint, one-click unsubscribe, announcements and changelog.       |
| [admin-and-platform.md](./features/admin-and-platform.md)                 | Admin console, offices/roles/status, seat transfer, operations, audit, org setup, feature flags, platform changelog, tickets, resources, compute, office requests, bug reports, reference guides. |
| [student-access-mtp-intern.md](./features/student-access-mtp-intern.md)   | MTP/internship boundary, office assignment counter, student self-view, supervision, projects, tasks, committees, progress reports and external review links.                                            |
| [data-and-security.md](./features/data-and-security.md)                   | Schema/RLS posture, helper functions, hash chains, storage buckets, exports, rate limits, headers, email-link security and the operational gaps a deployer must know.                                   |

---

## Cross-cutting rules a reviewer should know

1. **The database is the authority.** Every server action re-derives the user from the session,
   validates with Zod, then performs a query that RLS may still deny. Hiding a link is never the
   only control (`src/lib/access.ts`, `src/server/auth/guard.ts`,
   `supabase/migrations/0002_rls.sql`, `0043`, `0045`, `0046`, `0049`, `0052`).
2. **Seat first, global key only where truly global.** A live office/chair seat in the row's org is
   the authority. The legacy global `office`/`chair` role is a bridge only for the caller's primary
   org while that org has no live seat; a transferred-out holder keeps the role row for the audit
   trail but loses the power (0054, 0061, 0067, 0068, 0070, 0071). The global keys that remain are
   deliberate: `super_admin` is platform-wide and outside the org plane; `resources_manager` is a
   secondary capability role; personal branches (owner, assignee, requester, guide, committee
   member, platform reporter) are not org authority.
3. **The active org follows a validated header.** The proxy re-resolves the member's cookie against
   live `org_memberships`, discards any inbound `x-org-id`, and stamps the validated id. Postgres
   accepts it only for a live active membership, so a forged header cannot move a write (0061).
4. **Tenant natural keys are per org.** Event slugs, announcement slugs, project codes, resource
   codes, leave balances and notification dedupe keys are keyed with `org_id`; two orgs may each
   own the same human-readable key (0069, 0072). A platform row (`org_id` null) keeps its own
   global namespace.
5. **Nothing is deleted for convenience.** Leave, claims, approvals and audit rows are kept;
   accounts are held/blocked/suspended/alumni, assignments are ended, and records are cancelled or
   completed. The only hard deletes in actions are rollback of a half-created record and auth-user
   cleanup after a failed account creation.
6. **Workflow transitions are controlled writes.** Leave (0058) and the meeting/booking
   transitions (0059/0063) are single database RPCs, so the row, its evidence and the audit move
   together. A claim decision writes the `claim_approvals` row and then the status, with a
   compensating delete if the update fails, and the 0055 evidence trigger refuses an `approved`
   claim that has no matching row. A bare status update is refused in every path.
7. **One notification decision, one mail transport.** The policy engine decides the channel per
   recipient; recipients come from the seat-aware resolver; the outbox key is per record
   transition; the accountable seat is in CC; bulk mail is BCC-only above five recipients; routine
   mail carries a signed unsubscribe and formal/security/statutory mail ignores it.
8. **Freeze is read-only, including for approvers.** `app.is_frozen(module, user)` plus
   restrictive RLS policies in `0046` deny writes; the office/chair lifts a freeze through an
   audited action.
9. **Course-based access expires by date.** The role remains; the assignment dates, a recorded
   past tenure, and `app.has_active_student_access()` decide whether the portal opens.
10. **One writer per lifecycle.** `public.set_account_status()` is the only writer of
    `profiles.status` (0066); account state and its audit row commit together. Break-glass is an
    audited, time-boxed grant with an early-end RPC (0066), not a role edit.
11. **A personal task stays personal.** A member without a staff role may create a task only for
    themselves; group/project tasks are staff operations and the insert policy checks the group or
    project is actually theirs (0026/0043, `tasks.ts`).
12. **Dean/above flows stop at the Chair.** `leave_requests.sanctioning_authority` records
    `dean_academics` for Medical, Maternity, Paternity, Special, Duty and Research leave; the
    Chair stage is labelled "Endorse & forward". There is no Dean account or Dean action.
13. **A crash exposes one reference, not internals.** `src/app/global-error.tsx` renders outside
    the shell (inline styles, its own `<html>`), shows no message, stack or path, and offers
    reload plus a fixed `/bugs?ref=` link. `src/lib/error-report.ts` accepts only Next's short
    opaque digest, so a hostile value cannot smuggle a path or query into the report form.

### What the close-out migrations changed

These are the corrections a reviewer should expect to see, because older prose described the
previous behaviour:

- **0067** — the `directory` view exposes active people only (`on_hold`, `blocked`, `alumni` are
  out); `app.can_view_announcement()` restores the `announcement_targets` predicate that a later
  recreation had dropped, so a role-targeted notice is not visible to the whole centre;
  `public.leave_balance_for()` derives the same 20-day project-staff entitlement as the write path
  instead of hard-coding 30; and `claim_approvals_read` follows the live seat, so a seat-only
  reviewer can see the row its own `insert ... returning` wrote.
- **0068** — the mail ledger, provisioning and bug-report read policies follow the live office/chair
  seat instead of the legacy global role; the abandoned-onboarding sweep accepts an org argument so
  a service-role sweep can be scoped to one tenant.
- **0070** — the remaining org-scoped policies are seat-first, and the policy-helper residue is
  listed rather than hidden (see [SECURITY.md](./SECURITY.md) §4).
- **0071** — `transfer_chair()` no longer admits an office seat; only a live chair of that org or a
  platform `super_admin` may install a chair, and the authority check runs before target checks.

---

## Reading the acceptance checks

Each domain document ends with manual checks a reviewer can run in a browser against a seeded
environment. They complement, and do not replace, the automated gates. The local order that
matches CI and the audit wave is:

```bash
npx supabase db reset          # apply every migration + seed to a disposable local DB
npm run test:rls               # live allow/deny suite against that DB
npm run test:e2e               # Playwright against a seeded local app (EMAIL_PROVIDER=smtp, no SMTP_HOST)
npm test                       # Vitest unit suite
npm run typecheck
npm run lint
npm run build
```

`npm run test:e2e:list` proves the specs load without a server. Keep the E2E/RLS database separate
from any database a person is using: the E2E seed writes `E2E ` rows, and the RLS suite's fixture
assumes a freshly reset database. Neither target may be production. The exact per-file coverage
is in [E2E.md](./E2E.md); the ordering rationale is in [RUNBOOK.md](./RUNBOOK.md) and
[ENVIRONMENTS.md](./ENVIRONMENTS.md).
