# Administration and platform services

## 1. Purpose and scope

This domain covers the operational console and the shared services that do not belong to leave,
claims, bookings or onboarding:

- the Administration overview and its screens (accounts are documented in
  [onboarding-and-accounts.md](./onboarding-and-accounts.md));
- the audit log and its filters;
- the organisation/seats console and chair transfer;
- Operations: leave freezes, claim cycles, review cycles, TA incharges and TA duties;
- the **platform console** for a super-admin: organisation setup, feature flags and the platform
  changelog;
- office requests, bug reports, tickets, resources, compute jobs and chat;
- the reference guide and PWA/install pages;
- health, mail/preview probes and export endpoints (email-specific probes are in
  [notifications-and-email.md](./notifications-and-email.md)).

CQST only. The platform console is outside the org plane and is not reachable through an
organisation seat. There is no Dean/above console and no institute-wide administration.

## 2. Roles and who can do what

| Capability                               |                    super_admin                     |          chair          |    prof     |   office    | scholars / project staff | btech / msc / intern |
| ---------------------------------------- | :------------------------------------------------: | :---------------------: | :---------: | :---------: | :----------------------: | :------------------: |
| Open Administration (`/admin`)           |                        Yes                         |           Yes           |     No      |     Yes     |            No            |          No          |
| Accounts, onboarding, student access     |                        Yes                         |           Yes           |     No      |     Yes     |            No            |          No          |
| Operations, audit, seats, requests, bugs |                        Yes                         |           Yes           |     No      |     Yes     |            No            |          No          |
| Settings (`/admin/settings`)             |                        Yes                         |           No            |     No      |     No      |            No            |          No          |
| Platform console (`/admin/platform`)     |                        Yes                         |           No            |     No      |     No      |            No            |          No          |
| Read audit                               |                        All                         |       CQST scope        | Own actions | Own actions |            No            |          No          |
| Raise an office request                  |           Action only                              |           Yes           |     Yes     |     Yes     |           Yes            | Yes, while assigned  |
| Support an office request                |           Action only                              |           Yes           |     Yes     |     Yes     |           Yes            | Yes, while assigned  |
| Decide an office request                 |                        Yes                         |           Yes           |     No      |     Yes     |            No            |          No          |
| Report a bug                             |           Action only                              |           Yes           |     Yes     |     Yes     |           Yes            | Yes, while assigned  |
| Triage a bug                             |                        Yes                         |           Yes           |     No      |     Yes     |            No            |          No          |
| Create/triage a ticket                   | Member roles create; office/chair/super triage via `/admin` |              |             |             |                          |                      |
| Manage resources                         |                        Yes                         | Yes (permission matrix) |     No      |     No      |            No            |          No          |
| Submit a compute job                     |                    Action only                     |           Yes           |     Yes     |     Yes     |           Yes            |         Yes          |
| Schedule compute                         |        resources_manager; platform action only     |                         |             |             |                          |                      |
| Chat                                     |            Member roles, membership-scoped         |                         |             |             |                          |                      |
| Reference guide and install pages        |               `/install` only                      |        Everyone         |  Everyone   |  Everyone   |         Everyone         |       Everyone       |

`resources_manager` is a secondary role: it can manage/approve resources and schedule compute,
but it is not a staff console role and does not open `/admin`.

"Action only" means the server action/database accepts the platform role but the member-only
route (`/requests`, `/bugs`, `/compute`, `/chat`, `/resources`) does not admit it; the platform
account administers those queues from `/admin` instead. `/install` is outside the route table and
is open to it; `/guide` is member-only.

## 3. End-to-end flows and states

### 3.1 Administration console

`/admin` reads profile counts (total, active, on-hold, blocked) with the request client and links
to accounts and settings. Office/chair see the console; settings is a super-admin link; a
non-super-admin sees a “Restricted” stamp instead.

The individual admin screens are covered in their domain documents. Their common shape is: narrow
read, a server action with a Zod schema, an explicit authority check, a database policy that can
still deny, and an audit row.

### 3.2 Audit log

- `/admin/audit` is read-only. Filters: actor id, action prefix/text, entity type, entity id,
  from/to date.
- Entity types offered: profile, leave request, claim, freeze window, claim cycle, review cycle,
  TA duty, TA incharge assignment, org role seat, office request, onboarding application, bug
  report, hall booking, announcement, resource, ticket, meeting.
- `audit_log_select` (0045/0047): super-admin sees all; a chair sees rows in its org; everyone else
  sees rows where they are the actor. There is no office “read the whole log” branch.
- Rows are append-only and hash-chained; `org_id` is immutable. See
  [data-and-security.md](./data-and-security.md).

### 3.3 Organisation and seats

- `/admin/org` shows the CQST org, its live memberships and the office/chair seat history with
  current/scheduled/ended states.
- `transferOrgSeatAction` (`src/server/actions/org-seat.ts`) calls `transfer_org_seat` for the
  office or chair seat. The RPC ends the current tenure, installs the new holder, requires an
  active member, checks office/chair authority in that org, and audits `org.seat.transfer`.
- Chair transfer from the account screen uses `transferChair` → `transfer_chair` (0043/0027),
  which also moves the global `chair` role marker and globally signs out affected sessions.
- A seat transfer never creates an account, password, mailbox or role grant beyond the transition
  marker the database maintains.
- The legacy global `office`/`chair` role remains a bridge only while the org has no live seat for
  that role (`app.is_org_office` / `app.is_org_chair`).

### 3.4 Operations

`/admin/operations` (`src/server/queries/operations.ts`) has four panels:

**Leave freezes**

- Scope: individual, group or org. Module fixed to `leave`.
- Fields: start (defaults to now), end, optional grace, “freeze now”, notes.
- `setLeaveFreezeAction` requires office/chair (seat-aware) and audits
  `leave.freeze.set`.
- `clearLeaveFreezeAction` requires a reason of at least 5 characters, sets `active = false`,
  clears `frozen_at`, audits `leave.freeze.clear`.
- Effect: `app.is_frozen('leave', applicant)` denies insert/update for the applicant and all
  approvers.

**Claim cycles**

- A yearly `claim_cycles` row per (year, scope). Fields: opens, closes, grace, scope.
- `setClaimCycleAction` creates or updates the row; `freezeClaimCycleAction` sets/clears
  `frozen_at` with a reason.
- Effect: bills ignore the yearly window (only an explicit claims freeze blocks them); contingency
  claims require `app.claim_window_open()`, which honours the cycle and its `frozen_at`.
- No cycle row for the current year means “open”.

**Review cycles**

- `review_cycles` per (year, kind `dc|apc`) for progress reports; `setReviewCycleAction` and
  `freezeReviewCycleAction` live in `src/server/actions/progress.ts`.
- Effect: `app.report_cycle_open(scholar)` uses the scholar's DC/APC kind; `frozen_at` closes the
  cycle even inside the date range.

**TA incharge and duties**

- `assignTaInchargeAction`: office/chair hands the TA incharge seat to an active professor, closing
  the previous `ta_incharge_assignments` tenure. `app.is_ta_incharge()` uses the date range.
- `allocateTaDutyAction`: office/chair creates a `proposed` duty under the live incharge, for a
  scholar and optional event.
- `decideTaDutyAction`: the action requires the live incharge to sign off/cancel. **Known RLS
  mismatch:** `ta_duties_update` is still `app.can_manage_ta()` (office/chair) only, so an
  incharge who is not also office/chair is refused by the policy at write time. It is tracked as
  G2 in [USE_CASES.md](../USE_CASES.md), not presented as working.
- `completeTaDutyAction`: office/chair closes an approved duty as completed.
- Audit actions: `ta.incharge.assign`, `ta.duty.allocate`, `ta.duty.approve/cancel`,
  `ta.duty.complete`.

### 3.5 Settings

`/admin/settings` is **read-only**. It groups `app_settings` by key prefix and shows the value,
timestamp and actor. Only `super_admin` may open it; office/chair are redirected to `/admin`.
There is no settings-edit action in this repository, so “manage settings” is a display capability,
not an editable screen.

### 3.6 Platform console (super-admin only)

`/admin/platform` (`src/app/(app)/admin/platform/page.tsx`, `src/server/actions/platform.ts`) has
four tabs: Organizations, Flags, Changelog and Access. The first three are below; Access is the
break-glass panel.

**Organizations**

- One-time setup wizard: code, name, kind (`school|centre|institute`), parent, logo path, office
  holder, chair holder.
- `setupOrgAction` validates the payload (`validateOrgSetup`), then calls `setup_org`. The RPC
  creates the org row, office/chair seats and memberships in one transaction. It never creates an
  account, password or mailbox; both holders must already be active profiles, the chair must hold
  `prof`, and one person cannot hold both seats.
- Duplicate setup of the same code is refused; the RPC writes `org.setup`.
- Each row has an Activate/Deactivate control (`setOrgActiveAction` → `set_org_active`): a reason is
  required, the home organisation (CQST) cannot be deactivated, and `org.activate` /
  `org.deactivate` is audited. Seats are left as history; no account, password or mailbox is
  touched.
- CQST predates the wizard; 0066 backfills its `setup_completed_at`, so it no longer reads as
  "not through the wizard".

**Flags**

- Allowlist: `module.leave`, `module.events`, `module.announcements`, `module.directory`,
  `module.conferences`, `module.projects`, `module.digests`, `module.email_inbound`,
  `policy.mfa_required`, `onboarding.enabled`.
- `setFeatureFlagAction` updates the flag and audits `platform.flag.update`; a failed audit rolls the
  flag back and is reported to the actor. Only a super-admin may write (`0051`); office and chair
  cannot.

**Changelog**

- `publishPlatformChangelogAction` writes an `announcements` row with `kind = 'changelog'`,
  `org_id = NULL`, and a `changelog-<version>` slug.
- It fans out in-app notifications to active members in chunks of 500 through
  `createNotificationsForRecipients`, using the stable event key `platform.changelog.<id>`; the
  helper's `(org_id, user_id, event_key)` upsert (0072; the platform row has a null org) makes a
  retry idempotent. It enqueues digest mail only for
  people who explicitly opted into the announcement digest.
- Write is super-admin-only; a published changelog is readable by any member, and the console lists
  recent entries with author and publish time.

**Break-glass**

- The Access tab requests `public.request_platform_break_glass(reason, minutes)`: reason ≥ 10
  characters, duration 5–120 minutes. The grant is an org-less `platform.break_glass.start` audit
  row, so it is time-bounded, hash-chained and visible.
- While a grant is live, the platform console shows a banner with the expiry and an early-end
  control (`endBreakGlassAction` → `end_platform_break_glass`, audited as
  `platform.break_glass.end`). The banner is on `/admin/platform`, not on every portal page. The
  grant expires by clock; no background job is needed.
- The academic queues are denied to the platform role unless a grant is live (`0054` restrictive
  policies), and the console exposes no data queue or export for them.

### 3.7 Office requests

`/requests` and `/admin/requests` (`src/server/actions/office-requests.ts`):

```
open ──decide──> under_review ──decide──> approved ──decide──> fulfilled
  │                    │                       │
  ├─cancel (owner)     └─reject──> rejected <──┘
  └─support / withdraw support at any live stage
```

- Any active CQST member raises an arrangement, procurement, maintenance, IT or other request.
  Title ≥3, description ≥10, optional needed-by date, estimated cost and three-letter currency,
  optional justification.
- Any member can record support with an optional comment; one row per (request, supporter), and it
  can be withdrawn.
- Office/chair/super-admin decide; a rejection needs a reason of at least 5 characters.
- Reference `CQST/REQ/YYYY/NNNN`. Audit `office_request.*`. Mail goes to office recipients on
  create, to the requester on a decision, and to supporters where relevant.

### 3.8 Bug reports

`/bugs` and `/admin/bugs` (`src/server/actions/bug-reports.ts`):

```
open ──triage──> triaged ──> in_progress ──> resolved ──> closed
                                           └─reopen (reporter)
```

- Any active member reports a portal bug/feature request with category `bug|feature|performance|
access|other`, severity `low|normal|high|critical`, optional page URL and browser.
- The report is mailed to the **platform owner** (`bugReportRecipients()` → `super_admin`), not to
  the office; the office/chair triage the queue in-app. The body still carries the reporter's name,
  page URL, browser string and free-text description.
- Office/chair/super-admin change status, assignee and a resolution note; the reporter is notified.
- The reporter can reopen their own resolved/closed report.
- This is the portal's own issue tracker, separate from centre tickets.

### 3.9 Tickets

`/tickets` (`src/server/actions/tickets.ts`): complaints, improvements, maintenance and IT support.
Status `open → in_progress → resolved → closed`; priority, assignee, resolution note, public
comments and internal staff-only comments. Any member creates; office/chair manage. Staff replies
mail the creator; creator replies mail the assignee; internal notes never leave the staff side.

### 3.10 Resources

`/resources` (`src/server/actions/resources.ts`): books, PDFs, datasets, links and equipment with
`common`, `role_based` or `user_specific` access. A time-boxed request is `pending`, then
`approved`/`rejected`/`cancelled`. Resource managers, chair and super-admin manage the catalogue;
resource managers/approvers decide requests. A CQST-affiliation filter applies to the catalogue.

### 3.11 Compute jobs

`/compute` (`src/server/actions/compute.ts`):

- Submit a job against the CQST workstation with the 75% fair-use ceilings: 96 CPU cores
  (128 threads), 22 GB RAM (30 GiB), 1 GPU (RTX A1000 8 GB).
- Lifecycle `queued → scheduled → running → completed|failed` and `cancelled`.
- The submitter can cancel; `resources_manager`/super-admin schedule and update. Manager notes are
  recorded. `/api/compute/status` exposes telemetry; `src/server/services/compute-runner.ts` wraps
  Pueue and applies the thread/GPU environment.
- Submission notifies compute managers; status changes notify the submitter.

### 3.12 Chat

`/chat` (`src/server/actions/chat.ts`, `src/server/queries/chat.ts`) is the in-portal Teams-style
workspace: public/private teams, standard/private channels, two-person and group direct messages,
one-level threads, reactions, pins, `@mentions`, attachments, search, read state, mute, archive and
ephemeral presence. It has its own domain document — [chat-teams.md](./chat-teams.md) — because
the permission model (private teams and channels, DM member sets, the private `chat` bucket) is
more than an admin-console concern. Chat is deliberately email-free: a mention, a DM and a reply to
your post notify in-app and by best-effort push; no message body or attachment is ever mailed.

### 3.13 Reference guide and install pages

`/guide` renders the role guide from `src/lib/roles-guide.ts`. `/guide/server/**` renders the
printable server/HPC guide (SSH, files, GPU, Jupyter, tmux, VS Code, RustDesk, specs, rules,
troubleshooting) from static content and `public/guide/**` assets. `/install` gives PWA install
instructions; `/manifest.ts` and `public/sw.js` supply the manifest and service worker.

## 4. UI routes and server actions

| Route                                                                                      | Purpose                                       | Actions / reads                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin`                                                                                   | Overview counts and links                     | direct profile counts                                                                                                                                                                                    |
| `/admin/users*`                                                                            | Accounts                                      | see onboarding-and-accounts                                                                                                                                                                              |
| `/admin/onboarding*`                                                                       | Applications                                  | see onboarding-and-accounts                                                                                                                                                                              |
| `/admin/students`                                                                          | MTP/intern access                             | see student-access-mtp-intern                                                                                                                                                                            |
| `/admin/operations`                                                                        | Freeze/cycles/TA                              | `setLeaveFreezeAction`, `clearLeaveFreezeAction` (`leave.ts`); `setClaimCycleAction`, `freezeClaimCycleAction` (`claims.ts`); `setReviewCycleAction`, `freezeReviewCycleAction` (`progress.ts`); `ta.ts` |
| `/admin/rooms`                                                                             | Room inventory, buffer and maintenance blocks | `createRoomAction`, `updateRoomAction`, `blockRoomAction`, `deleteRoomBlockAction` (`bookings.ts`)                                                                                                       |
| `/admin/audit`                                                                             | Audit search                                  | `loadAuditEntries`, `loadAuditActorNames` (`src/server/queries/audit.ts`)                                                                                                                                |
| `/admin/org`                                                                               | Org and seats                                 | `transferOrgSeatAction` (`org-seat.ts`); `transferChair` (`admin.ts`)                                                                                                                                    |
| `/admin/requests`                                                                          | Office-request queue                          | `office-requests.ts`                                                                                                                                                                                     |
| `/admin/bugs`                                                                              | Bug queue                                     | `bug-reports.ts`                                                                                                                                                                                         |
| `/admin/settings`                                                                          | Read-only settings                            | `listSettings` (`src/app/(app)/admin/_lib/data.ts`)                                                                                                                                                      |
| `/admin/platform`                                                                          | Orgs, flags, changelog                        | `setupOrgAction`, `setFeatureFlagAction`, `listPlatformFlagsAction`, `publishPlatformChangelogAction` (`platform.ts`)                                                                                    |
| `/admin/groups`, `/admin/groups/[id]`                                                      | Research groups                               | `src/server/actions/groups.ts`                                                                                                                                                                           |
| `/admin/advisees`                                                                          | Guide assignment                              | `assignAdvisor` (`accounts.ts`)                                                                                                                                                                          |
| `/requests`, `/requests/[id]`                                                              | Office requests                               | `createOfficeRequestAction`, `supportOfficeRequestAction`, `withdrawSupportAction`, `decideOfficeRequestAction`, `cancelOwnRequestAction`                                                                |
| `/bugs`, `/bugs/[id]`                                                                      | Bug reports                                   | `createBugReportAction`, `updateBugReportAction`, `reopenOwnBugAction`                                                                                                                                   |
| `/tickets`, `/tickets/[id]`                                                                | Tickets                                       | `createTicketAction`, `updateTicketStatusAction`, `addTicketCommentAction`                                                                                                                               |
| `/resources`                                                                               | Resources catalogue and requests              | `createResourceAction`, `requestResourceAction`, `decideResourceRequestAction`                                                                                                                           |
| `/compute`                                                                                 | Compute queue                                 | `submitComputeJobAction`, `updateComputeJobAction`, `cancelComputeJobAction`, `readComputeJobLogAction`                                                                                                  |
| `/chat`                                                                                    | Teams, channels, DMs, threads                 | `createTeamAction`, `createChannelAction`, `startDmAction`, `sendChatMessageAction`, `toggleReactionAction`, `pinMessageAction`, `searchChatAction` (`chat.ts`); `loadChatSidebar`, `loadChannel`, `loadThread` (`queries/chat.ts`)                                                    |
| `/guide`, `/guide/server/**`, `/install`                                                   | Reference and PWA                             | static content                                                                                                                                                                                           |
| `/api/health`                                                                              | Liveness/readiness                            | `src/app/api/health/route.ts`                                                                                                                                                                            |
| `/api/export/leave`, `/api/export/claims`, `/api/export/onboarding`, `/admin/users/export` | Registers                                     | `src/server/actions/exports.ts` and route handlers                                                                                                                                                       |
| `/api/compute/status`                                                                      | Compute telemetry                             | `src/app/api/compute/status/route.ts`                                                                                                                                                                    |

## 5. Data tables and RLS helpers

| Area           | Objects                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Administration | `profiles`, `user_roles`, `roles`, `org_units`, `org_memberships`, `org_role_seats`, `app_settings`, `feature_flags`, `audit_log`. |
| Operations     | `freeze_windows`, `claim_cycles`, `review_cycles`, `ta_incharge_assignments`, `ta_duties`, `ta_guide_history`.                     |
| Requests/bugs  | `office_requests`, `office_request_supporters`, `bug_reports`.                                                                     |
| Tickets        | `tickets`, `ticket_comments`.                                                                                                      |
| Resources      | `resources`, `resource_requests`.                                                                                                  |
| Compute        | `compute_jobs`, `server_provisioning` (adjacent), `rate_limits`.                                                                   |
| Chat           | `chat_channels`, `chat_channel_members`, `chat_messages`, `chat_reports`.                                                          |
| Exports/health | `audit_log`, `profiles`, `user_roles`, `leave_requests`, `claims`, `onboarding_applications`.                                      |

RLS and helpers:

- `app.can_manage_org()` / `public.can_manage_org()` — seat-aware office/chair or platform admin.
- `app.can_manage_ta()`, `app.is_ta_incharge()`, `app.is_org_member/office/chair`,
  `app.has_role`, `app.has_any`, `app.rank`.
- `audit_log_select` and immutable `org_id`; `guard_audit_org`.
- `app.guard_office_request_status` prevents terminal states reopening;
  `app.guard_resource_request_status`; `app.guard_compute_job_update`;
  `app.can_manage_chat_channel`/`can_view_chat_channel`; ticket comment visibility.
- `feature_flags_write` is super-admin-only (`0051`); platform changelog write is super-admin-only
  (`0053`).
- `app.is_frozen`, `app.claim_window_open`, `app.review_window_open`, `app.report_cycle_open`.

## 6. Notifications and emails

| Area             | Message                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| Office request   | Office on create; requester on decision; supporters where relevant.                            |
| Bug report       | Platform owner (`super_admin`) on report; reporter on status/resolution.                       |
| Ticket           | Office/resources manager on create; creator on status/assignment; staff/assignee on a comment. |
| Resource request | Resource managers on a pending request; requester on decision.                                 |
| Compute          | Managers on submit; submitter on schedule/status/cancel.                                       |
| TA duty          | Scholar/guide/incharge on allocation; submitter/incharge on sign-off.                          |
| Chat             | **No mail by design**; web push + in-app only.                                                 |

All of this goes through `sendPortalEmail` / `queueAndSendEmail`; event classes and caps are in
[notifications-and-email.md](./notifications-and-email.md). Recipients are resolved through the
shared seat-aware resolver, and a send above five recipients is BCC-only. The accountable
office/chair seat is resolved into CC by `src/server/email/cc.ts` for every plan that names a seat
slot, deduplicated against `To`. Bug-report mail goes to the platform owner; chat stays mail-free
and uses web push plus in-app.

## 7. Errors, freeze/window rules and edge cases

| Situation                                                    | Behaviour                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Non-staff opens `/admin`                                     | Redirect to dashboard with a denial flag.                                       |
| Non-super-admin opens `/admin/settings` or `/admin/platform` | Redirect/deny; platform policies accept only `super_admin`.                     |
| Audit read outside scope                                     | RLS returns no rows; the screen is not an error page.                           |
| Seat transfer to an inactive account                         | RPC refuses.                                                                    |
| Office/chair seat transfer by a non-holder                   | `canManageOrg`/RPC refuse.                                                      |
| Freeze without a reason when clearing                        | Refused (≥5 characters).                                                        |
| Claim cycle end before start, or grace before close          | Zod refuses.                                                                    |
| TA duty decision by a non-incharge                           | Refused.                                                                        |
| TA duty completion before approval                           | Refused.                                                                        |
| Settings edit                                                | No edit action exists; the screen is read-only.                                 |
| Feature flag outside the allowlist                           | Refused.                                                                        |
| `setup_org` duplicate code / same person for both seats      | RPC refuses and audits the successful case only.                                |
| Changelog slug collision                                     | The action reserves a unique address and asks for another version if it cannot. |
| Office request terminal state reopened                       | DB guard refuses.                                                               |
| Bug/ticket/resource/compute terminal state                   | Guarded; the action returns a readable message.                                 |
| Compute over the fair-use ceiling                            | Zod refuses before insert.                                                      |
| Chat non-member                                              | Channel and messages are hidden by membership-scoped RLS.                       |

There is no admin-wide freeze. Each module has its own freeze/cycle as described in §3.4.

## 8. Known limitations and out of scope

- **Settings are view-only.** No UI edits `app_settings`; “manage settings” is not implemented as
  an editor.
- **No audit export button.** The audit screen filters and reads; the CSV/Excel export described in
  some planning documents is not present.
- **`setReportFreezeAction` has no UI.** The Operations screen exposes leave freezes, claim cycles
  and review cycles; a separate reports-freeze action exists only as a server action.
- **TA incharge sign-off is blocked by RLS.** The action and the UI offer it to the live incharge,
  but `ta_duties_update` still requires `can_manage_ta()` (office/chair). An incharge who is not
  also office/chair cannot save the decision; see USE_CASES G2.
- **No mail-ledger or triage UI.** The `email_triage` and `email_messages` tables have no screen.
- **Break-glass lives only in the platform console.** The Access tab requests, displays and ends the
  audited grant; there is no per-module break-glass prompt, and the RPC can still be called directly
  by an operator.
- **Bug-report mail carries the full report.** The recipient is now the platform owner, but the
  body still includes the free-text description and browser string.
- **No data-erasure or retention console.**
- **No organisation rename/logo/mailbox edit.** Setup, activate/deactivate and seat transfer are in
  the console; changing name, logo, timezone or the mailbox columns is still a database operation.
- **Only CQST is seeded.** The console can create a second organisation, but a live deployment
  starts with one. The two-org fixture in `tests/rls/rls-suite.mjs` exercises the boundary, the
  seat rules and the per-org keys; no second org, account or mailbox is seeded by a migration.
- **`resources_manager` is not an admin-console role.** It has resource/compute capabilities, not
  `/admin`.
- **No background job dashboard.** Cron/outbox health is visible through `/api/health` and logs,
  not a table.
- **No ticket SLA, escalation or knowledge base.**
- **No resource fine/overdue workflow.**
- **No compute cost accounting or GPU queue fairness report.**
- **No chat moderation UI beyond the `chat_reports` table/schema.**
- **The platform console is deliberately not seat-reachable.** An org office/chair cannot use it
  even with a live seat.
- **No institute-level (Dean/Director) console.** Out of scope.

## 9. Manual acceptance checks

1. **Console access.** As office and chair, open `/admin`, `/admin/operations`, `/admin/audit`,
   `/admin/org`, `/admin/requests` and `/admin/bugs`: all must open. Open `/admin/settings` and
   `/admin/platform`: both must redirect/deny. As super-admin, both must open.
2. **Audit scope.** As a professor, open `/admin/audit` (if the route were reachable) or query the
   audit table through an allowed surface: only your own actor rows should be visible. As office,
   confirm you see only your own actor rows; as chair, the CQST scope; as super-admin, all.
3. **Seat transfer.** As office, transfer the office seat to another active member. The old holder
   loses office authority on the next request; the new holder gains it; `/admin/org` shows the
   ended/current tenures; the audit log has `org.seat.transfer`.
4. **Chair transfer.** Transfer the chair seat/role to an active professor. Confirm the old Chair
   cannot decide stage 2, the new Chair can, the audit log records the before/after state, and
   the action signs out the affected sessions.
5. **Leave freeze.** Create an org-wide leave freeze from Operations with “freeze now”. A scholar
   cannot submit and an approver cannot decide. Clear it with a reason and confirm both work.
6. **Claim cycle.** Set a current-year contingency cycle that closed yesterday. A contingency claim
   is refused; a bill succeeds. Freeze the cycle explicitly; the contingency is still refused even
   if the dates are future.
7. **Review cycle.** Set an APC/DC cycle that is open, then freeze it. A scholar's progress
   submission must be refused with the window message; reopen and confirm it works.
8. **TA chain.** Assign a TA incharge, allocate a proposed duty to a scholar, sign it off as the
   incharge, then complete it as office. A non-incharge must not see the sign-off action. If the
   incharge is only an incharge (not office/chair), the write is currently refused by
   `ta_duties_update` (G2 in USE_CASES); confirm that failure rather than assuming success.
9. **Feature flag.** As super-admin toggle `onboarding.enabled` and `policy.mfa_required`. The
   `/join` form and the MFA gate must change accordingly; each toggle must appear in the audit log.
10. **Platform org setup.** As super-admin run setup for a second org. The org, two seats and two
    memberships must exist; no auth user, password or mailbox should be created. Repeat the same
    code and confirm refusal.
11. **Changelog.** Publish a changelog. Every active member must get an in-app row; a member with
    no digest opt-in must not get mail; the changelog is readable on `/announcements/<id>`.
12. **Office request.** Raise a request as a scholar, support it as a professor, decide it as
    office through `under_review → approved → fulfilled`. Reject another without a reason: refused.
13. **Bug report.** Report a bug as a scholar; the platform owner receives the mail, the office sees
    it in the queue, and triage/resolution notifies the reporter, who can reopen it.
14. **Ticket.** Create a maintenance ticket as a scholar; as office assign it and add an internal
    note. Confirm the internal note is invisible to the creator and the public reply is visible.
15. **Resource and compute.** Create a role-scoped resource as resources manager; request it as an
    eligible scholar and approve it. Submit a compute job at 97 CPU cores: refused; at 96: queued.
16. **Chat privacy.** Create a direct channel with one other person. A third member must not see it
    in the channel list or be able to read its messages.
17. **Health.** Call `/api/health` anonymously: only `{ ok }` and status. Call with the cron secret:
    the detailed checks map. Confirm database, storage, mail and signing reflect the environment.
18. **Break-glass.** As super-admin open `/admin/platform?tab=access` and request 15 minutes with a
    reason. The banner appears on every tab; the audit log has `platform.break_glass.start`. End it
    early: `platform.break_glass.end` appears and the banner disappears. An office request is
    refused, and a 3-minute duration is refused.
19. **Organisation lifecycle.** Activate/deactivate a second org with a reason: the status stamp and
    audit row change, and no account, password or mailbox row is created. Deactivating CQST is
    refused. CQST shows "Setup complete".
20. **Account lifecycle.** As office, hold and block a scholar (reason required); a stale second
    attempt reports a reload. Suspend is not offered; as super-admin it is. Marking an active scholar
    alumni succeeds and the status/membership become terminal; the office cannot block the chair.
