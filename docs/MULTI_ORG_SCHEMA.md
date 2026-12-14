# Multi-organisation schema

Status: **shipped**. The model is created by `0045_multi_org.sql`; the tenant
boundary, seat authority, request-time active org and the remaining second-org
blockers were closed by `0046`–`0066`. The authoritative verification is
`tests/rls/rls-suite.mjs` (see §9).

This document is the contract for the org layer: what the tables mean, which
RLS policies are scoped, how the active org is resolved, and what still needs
work before a second organisation is activated for real users.

---

## 1. Model

IIT Mandi schools and centres are peers. CQST is an independent centre with no
parent row. The model allows an `institute` row to be introduced later as a
common parent, but this migration seeds **only CQST**:

| code | name | kind | parent | mailboxes |
| --- | --- | --- | --- | --- |
| `CQST` | Centre for Quantum Science and Technologies | `centre` | `NULL` | `NULL` (`office_email`, `chair_email`) |

No other school/centre row, no account, and no mailbox is created. A future
school or centre is added as another `org_units` row, not as a hard-coded enum.

Two ideas are separate on purpose:

- **Membership** (`org_memberships`) is the authority for org scoping. A person
  can belong to more than one org, with exactly one live primary membership.
- **Home org** (`profiles.org_id`) is a denormalised default used for the
  directory, legacy fallback and a person's first row. It is not the source of
  truth for access.

The request's **active org** (0061) is the write target:

1. `app.request_org_id()` reads `request.headers ->> 'x-org-id'`, the header the
   proxy stamps after re-resolving the member's pick against `org_memberships`.
2. `app.active_org_id()` accepts that choice **only** when the caller holds a
   live active membership in that org. A forged, stale or hand-written header
   cannot move a write into another tenant.
3. With no header (service role, cron, psql, a route outside the proxy
   matcher) it falls back to the primary membership, then the most recent
   active membership, then `super_admin` = `NULL`, then the profile home org /
   CQST.

Reads are unchanged: a member-scoped read unions every live membership
(`app.is_org_member(org_id)`), which is what the org switcher intends. Only the
write/default target follows the active org. The legacy global `office`/`chair`
bridge is pinned to the caller's **primary** membership, so a CQST-era marker
does not confer authority in every org the person merely joins.

`super_admin` stays outside this plane:

- `profiles.org_id IS NULL`;
- no `org_memberships` row;
- `app.active_org_id()` returns `NULL`;
- read policies keep an explicit `app.has_role('super_admin')` override;
- org data-queue writes (`INSERT`/`UPDATE` keyed on
  `org_id = app.active_org_id()`) fail for a platform super admin. A platform
  correction goes through the service role from an audited server action,
  matching the 0044 break-glass rule.

---

## 2. Tables

### 2.1 `public.org_units`

| column | type | notes |
| --- | --- | --- |
| `id` | `uuid` | PK, `gen_random_uuid()` |
| `code` | `citext` | unique, 2-24 chars, `[A-Za-z0-9_-]` |
| `name` | `text` | 2-160 chars |
| `kind` | `text` | `school`, `centre`, `institute` |
| `parent_id` | `uuid` | self-FK, `ON DELETE RESTRICT`; CQST is `NULL` |
| `logo_path` | `text` | storage path, no mailbox implication |
| `office_email` | `citext` | functional mailbox, nullable; **not created here** |
| `chair_email` | `citext` | functional mailbox, nullable; **not created here** |
| `active` | `boolean` | default `true` |
| `timezone` | `text` | default `Asia/Kolkata` |
| `created_at`, `updated_at` | `timestamptz` | `updated_at` trigger |

Indexes: `parent_id`, `(kind, active)`, `active`; the unique `code` index comes
from the constraint.

### 2.2 `public.org_memberships`

| column | type | notes |
| --- | --- | --- |
| `id` | `uuid` | PK |
| `org_id` | `uuid` | FK `org_units`, `ON DELETE CASCADE` |
| `user_id` | `uuid` | FK `profiles`, `ON DELETE CASCADE` |
| `member_type` | `text` | `faculty`, `staff`, `scholar`, `project_staff`, `intern` |
| `is_primary` | `boolean` | default `false` |
| `status` | `text` | `active`, `inactive`, `alumni`, `suspended` |
| `effective_from` | `date` | default `current_date` |
| `effective_to` | `date` | inclusive last day; `NULL` = open-ended |
| `created_at`, `updated_at` | `timestamptz` | `updated_at` trigger |

Constraints and indexes:

- `org_memberships_dates`: `effective_to IS NULL OR effective_to >= effective_from`.
- `org_memberships_one_active_idx`: unique `(org_id, user_id)` where
  `status = 'active'`. One active membership per person per org; inactive
  history is kept.
- `org_memberships_one_primary_idx`: unique `(user_id)` where `is_primary`,
  `status = 'active'` and `effective_to IS NULL`. **One live primary per user.**
- `(org_id, status)`, `(user_id, status)`, and a partial primary index.

The unique active index is status-based, not date-based. When a membership ends,
set `status` to `inactive`/`alumni` as well as `effective_to`; otherwise an
expired row still blocks a replacement active row in the same org.

### 2.3 `public.org_role_seats`

| column | type | notes |
| --- | --- | --- |
| `id` | `uuid` | PK |
| `org_id` | `uuid` | FK `org_units`, `ON DELETE CASCADE` |
| `role_key` | `text` | `office` or `chair` |
| `holder_id` | `uuid` | FK `profiles`, `ON DELETE SET NULL`; nullable after account deletion |
| `starts_on` | `date` | default `current_date` |
| `ends_on` | `date` | **exclusive** first day the holder no longer holds the seat |
| `created_by` | `uuid` | FK `profiles`, `ON DELETE SET NULL` |
| `created_at`, `updated_at` | `timestamptz` | `updated_at` trigger |

Exactly one live holder per `(org_id, role_key)` is enforced two ways:

- `org_role_seats_one_open_idx`: unique `(org_id, role_key)` where
  `ends_on IS NULL` — at most one open-ended seat.
- `org_role_seats_no_overlap`: an `EXCLUDE USING gist` on
  `(org_id WITH =, role_key WITH =, daterange(starts_on, ends_on, '[)') WITH &&)`
  — no two tenures for the same seat may overlap, including future-dated rows.

`ends_on` is exclusive so a transfer can be represented without a one-day
overlap:

```text
old: [2026-01-01, 2026-12-13)
new: [2026-12-13, ...)
```

A zero-length row (`ends_on = starts_on`) is used only when a future-dated open
seat is replaced; the empty range does not overlap.

No separate `org_seat_history` table is created. `org_role_seats` keeps every
tenure row, which is the history. A live seat whose holder account is deleted
has `holder_id = NULL` until the office appoints a successor; the one-open-seat
index still prevents a second live seat.

---

## 3. Helpers

All helpers are `SECURITY DEFINER` with a pinned `search_path`. `app` is not
exposed by PostgREST; only the server and RLS call them.

| helper | returns | meaning |
| --- | --- | --- |
| `app.default_org_id()` | `uuid` | CQST row. Used only for a person with no membership rows at all. |
| `app.request_org_id()` | `uuid` | The org named by `x-org-id`, or `NULL` when absent/malformed. A choice only; never an authorisation. |
| `app.active_org_id()` | `uuid` | The write/default org: the validated request choice, else the primary active membership, else the oldest active membership, else the profile home org, else CQST. `NULL` for a platform super admin with no membership. |
| `app.my_org_ids()` | `uuid[]` | Active memberships only. Empty for a platform super admin. This is the allow-list a service-role export must filter on. |
| `app.is_org_member(uuid)` | `boolean` | `active`/`alumni` membership covering today. Legacy fallback only when the person has **no membership rows at all**. |
| `app.has_org_role(uuid, text)` | `boolean` | Active membership plus a live office/chair seat covering today. |
| `app.is_org_office(uuid)` | `boolean` | Live office seat, or — only when no live office seat exists — the legacy global `office` role while the caller is primary in that org. |
| `app.is_org_chair(uuid)` | `boolean` | Live chair seat, or — only when no live chair seat exists — the legacy global `chair` role while the caller is primary in that org. |
| `app.can_manage_org()` | `boolean` | `super_admin` or a live office/chair seat in the **active** org. |
| `app.org_office_email(uuid)` | `citext` | `org_units.office_email`, or `NULL`. Never a personal address. |
| `app.org_chair_email(uuid)` | `citext` | `org_units.chair_email`, or `NULL`. Never a personal address. |

`app.is_org_office` / `app.is_org_chair` use a **seat-wins** bridge: once a live
seat exists for that org and role, the global role no longer grants authority
there. This is what lets `transfer_org_seat()` move authority without editing
`user_roles`. The bridge is transitional and is retired by replacing the
seat-only checks in §8.

`app.is_org_member` counts `alumni` for read scoping. Seats require an `active`
membership, so an alumnus cannot hold office/chair authority.

---

## 4. `org_id` on data tables

`org_id uuid` is carried by **67 tables** today. The column arrived in waves:

- `0045` (17 tables): `profiles`, `onboarding_applications`, `leave_requests`,
  `claims`, `hall_bookings`, `announcements`, `workspace_tasks`, `resources`,
  `tickets`, `office_requests`, `audit_log`, `ta_duties`,
  `ta_incharge_assignments`, `freeze_windows`, `claim_cycles`, `review_cycles`,
  `chat_reports`.
- `0048` (`notifications`), `0057` (`email_suppressions`, `email_outbox`,
  `email_events`), `0059` (`rooms`).
- `0060` (the remaining 41): events and the academic calendar; projects and
  rosters; meetings, invitees, minutes and booking invites; conference, travel
  and reimbursements; committees, progress reports and TA guide history;
  `digests`; chat channels/messages/members; the email ledger; `invitations`,
  leave delegations/comments/balances/attachments, `claim_approvals`,
  `server_provisioning`, `bug_reports`.

Each addition is guarded by `to_regclass`, so a migration survives a database
that has not applied an earlier one. Each column gets:

- a default that lets existing TypeScript actions keep working without sending
  `org_id`:
  - data tables: `coalesce(app.active_org_id(), app.default_org_id())`. An
    authenticated insert lands in the caller's active org (0061: the validated
    request choice); a service-role insert with no `auth.uid()` (the public
    onboarding form) lands in CQST;
  - `profiles`: `app.active_org_id()` only, so a new account is not silently
    placed in CQST; the office/invite flow assigns the home org;
- a FK to `org_units(id) ON DELETE RESTRICT` (except where a NULL org is
  meaningful, e.g. `notifications`);
- an index on `org_id`, plus composite indexes for the predicates the policies
  add (0060 §7);
- a `BEFORE UPDATE` guard (`app.guard_org_id()`) that only lets
  `super_admin`/`chair`/`office` move a row between orgs;
- `ENABLE` + `FORCE ROW LEVEL SECURITY`, and from 0060 a **RESTRICTIVE**
  `*_org_scope` policy (§5.1).

Backfill:

- every existing row gets the CQST id;
- `profiles.org_id` is then reset to `NULL` for live `super_admin` holders;
- every existing non-super-admin profile gets a CQST membership. The member type
  is derived from current roles (`prof`/`chair` → faculty, `office` → staff,
  `project_staff` → project_staff, scholar roles → scholar, else staff). Profile
  status maps to membership status (`suspended`/`blocked` → suspended,
  `alumni` → alumni, else active). One live primary is assigned.

The membership backfill is data migration, not an org seed. It creates no other
org row and no mailbox.

---

## 5. RLS coverage

### 5.1 The tenant boundary (0060)

Every tenant table carries one **RESTRICTIVE** `*_org_scope` policy for `all`
to `authenticated`. A restrictive policy is ANDed with every permissive rule and
can only deny, so one policy per table makes the boundary hold regardless of
which permissive branch matched:

```text
read:   app.has_role('super_admin') or (org_id is not null and app.is_org_member(org_id))
write:  app.has_role('super_admin') or (app.is_member() and org_id = app.active_org_id())
```

`notifications` and `email_suppressions` keep a `NULL`-org escape because `NULL`
is meaningful there (a platform notification, a global suppression). The 44
tables in the 0060 list now hold this policy. The remaining tables with `org_id`
carry the predicate inline in each permissive policy instead (0045/0048/0049
pattern: `org_id IS NOT NULL AND app.is_org_member(org_id)` on read,
`org_id = app.active_org_id()` on write) — `profiles`, `announcements`,
`hall_bookings`, `office_requests`, `tickets`, `workspace_tasks`, `resources`,
`onboarding_applications`, `rooms`, the cycle/freeze/TA tables, `mtp_students`,
`internships`, `notification_preferences`, `org_memberships`, `org_role_seats`
and `audit_log`.

### 5.2 New tables

| table | policies |
| --- | --- |
| `org_units` | `org_units_select`, `org_units_write` |
| `org_memberships` | `org_memberships_select`, `org_memberships_insert`, `org_memberships_update`, `org_memberships_delete` |
| `org_role_seats` | `org_role_seats_select` (writes go through `public.transfer_org_seat`) |

All three have `ENABLE` + `FORCE ROW LEVEL SECURITY`. `authenticated` gets select
on all three; `org_units` and `org_memberships` also get insert/update/delete
under their policies; `org_role_seats` deliberately gets select only.

### 5.3 Core tables redefined (0045)

| table | policies redefined with an org predicate |
| --- | --- |
| `profiles` | `profiles_select`, `profiles_update_self`, `profiles_update_admin` |
| `onboarding_applications` | `onboarding_read`, `onboarding_write` |
| `leave_requests` | `leave_requests_select`, `leave_requests_insert`, `leave_requests_update_own`, `leave_requests_update_decision` |
| `claims` | `claims_select`, `claims_insert`, `claims_update_own`, `claims_update_decision`, `claims_update_guide`, `claims_delete_own_draft` |
| `hall_bookings` | `hall_bookings_read`, `hall_bookings_insert`, `hall_bookings_update_own`, `hall_bookings_update_office`, `hall_bookings_update_advisor`, `hall_bookings_update_meeting` |
| `announcements` | `announcements_select`, `announcements_insert`, `announcements_update`, `announcements_delete` |
| `workspace_tasks` | `workspace_tasks_select`, `workspace_tasks_insert`, `workspace_tasks_update` |
| `resources` | `resources_select`, `resources_write` |
| `tickets` | `tickets_select`, `tickets_insert`, `tickets_update` |
| `office_requests` | `office_requests_read`, `office_requests_insert`, `office_requests_update` |
| `audit_log` | `audit_log_select`, `audit_log_insert` |

The original allow rules are preserved. For office/chair authority, the global
`has_any(['office','chair', ...])` is replaced by `app.is_org_office(org_id)` /
`app.is_org_chair(org_id)` where the policy is about acting on an org's data
(0052/0054); where it is not, the restrictive boundary still limits the row to
the caller's org.

`audit_log_insert` also permits a platform super admin to append an
`org_id IS NULL` row. Since 0060 `authenticated` cannot insert into `audit_log`
at all: rows arrive through `SECURITY DEFINER` functions or
`public.write_audit(...)`, which derives `actor_id = auth.uid()` and stamps the
org. `audit_log` remains append-only; update/delete are revoked.

### 5.4 Child policies scoped because they expose a core parent

| child table | policies |
| --- | --- |
| `leave_approvals` | `leave_approvals_insert` |
| `leave_attachments` | `leave_attachments_delete` |
| `claim_items` | `claim_items_select`, `claim_items_write`, `claim_items_delete` |
| `claim_approvals` | `claim_approvals_insert` |
| `ticket_comments` | `ticket_comments_select`, `ticket_comments_insert` |
| `office_request_supporters` | `office_request_supporters_read`, `office_request_supporters_insert`, `office_request_supporters_delete` |
| `announcement_targets` | `announcement_targets_write` |
| `announcement_reads` | `announcement_reads_select` |
| `resource_requests` | `resource_requests_select`, `resource_requests_insert`, `resource_requests_update` |

`leave_approvals_select`, `leave_comments_*` and `leave_attachments_*` inherit
scoping through the redefined `app.can_view_leave()`. `announcement_targets_select`
inherits through the redefined `app.can_view_announcement()`.

### 5.5 0044 tables redefined

| table | policies |
| --- | --- |
| `ta_incharge_assignments` | `ta_incharge_read`, `ta_incharge_insert`, `ta_incharge_update` |
| `ta_duties` | `ta_duties_read`, `ta_duties_insert`, `ta_duties_update` |
| `freeze_windows` | `freeze_windows_read`, `freeze_windows_insert`, `freeze_windows_update` |
| `claim_cycles` | `claim_cycles_read`, `claim_cycles_insert`, `claim_cycles_update` |
| `review_cycles` | `review_cycles_read`, `review_cycles_insert`, `review_cycles_update` |
| `chat_reports` | `chat_reports_read`, `chat_reports_insert`, `chat_reports_update` |

### 5.6 Security-definer views

`public.directory` and `public.hall_booking_directory` are declared with
`security_invoker = false`, so table RLS does not apply inside them. Both are
recreated with an org predicate:

- `directory`: `p.org_id IS NOT NULL AND app.is_org_member(p.org_id) AND app.is_member()`;
- `hall_booking_directory`: `app.is_org_member(b.org_id) OR app.has_role('super_admin')`.

### 5.7 Second-org unique keys (0060)

Unique keys that omitted `org_id` made a second org impossible. Rebuilt with
`org_id` first: `claim_cycles (org_id, year, scope_type, scope)`,
`ta_incharge_assignments (org_id) where ends_on is null`,
`digests (org_id, kind, period_start)`, `rooms (org_id, name)`,
`mtp_students (org_id, student_id, term)`,
`internships (org_id, person_id)`. The suite proves both orgs can hold the same
business key and that a duplicate inside one org is still refused.

---

## 6. Seat transfer

```sql
select public.transfer_org_seat(
  p_org          => (select id from public.org_units where code = 'CQST'),
  p_role         => 'chair',
  p_holder       => '<profile uuid>',
  p_effective_on => current_date,
  p_reason       => 'Chair handover'
);
```

What it does:

1. Requires an authenticated active member. A chair seat may be transferred by
   the live chair or a platform super admin; an office seat by office/chair or a
   platform super admin.
2. Requires the new holder to have an active profile and an active membership
   in the org covering the effective date.
3. Closes every seat for `(org, role)` that overlaps the effective date or
   starts after it:
   - a tenure covering the date ends on `p_effective_on` (exclusive);
   - a future-dated seat is collapsed to a zero-length historical row;
   - a seat that already ended on or before the date is left untouched.
4. Inserts the new seat.
5. Appends `org.seat.transfer` to `audit_log` with the old and new holder.

It does **not** create an account, change a password, create a mailbox, send
email, or edit `user_roles`. The legacy global `chair`/`office` grant remains in
`user_roles` for the audit trail, but `app.is_org_chair()` / `app.is_org_office()`
ignore it once a live seat exists for that org and role. Since 0054 the transfer
also moves the single **CQST** global marker to the incoming holder (and gives an
outgoing chair the `prof` rank), so a transferred-out holder loses the
service-role-only powers that still test the global role. A transfer in any other
org never edits the CQST marker.

The bridge is pinned to the caller's **primary** membership (0061), so a legacy
marker cannot confer office/chair authority in an org the person merely belongs
to.

Direct writes to `org_role_seats` are not granted to `authenticated`; the
function is the supported path. The service role can still correct rows.

`public.transfer_chair(target, reason, org)` is the chair-specific wrapper. It
adds the academic rules (target active, holds `prof`, not already chair/super)
and moves the chair seat plus the CQST marker. It currently also admits an
office seat to start the transfer; `transfer_org_seat` is stricter (chair or
super admin only) and is the path the RLS suite asserts.

---

## 7. Operational runbook for a second org

The tenant boundary is in place. Read §8 before opening a second org to real
users: the remaining work is seat-authority parity on five tables and a set of
deliberately global keys, not the boundary itself.

1. **Create the unit.** Insert one `org_units` row (`kind = 'school'` or
   `'centre'`, `parent_id = NULL` or the institute id). Leave `office_email` and
   `chair_email` `NULL` until a mailbox is deliberately provisioned outside this
   repository.
2. **Add memberships.** Add `org_memberships` rows with the correct
   `member_type`, `status` and effective dates. One live primary per person is
   enforced by the unique index. A person may hold a primary in only one org.
3. **Assign seats.** Call `public.transfer_org_seat()` for `office` and `chair`.
   Once a seat exists, the global role no longer applies for that org+role.
4. **Retire the bridge.** Replace `app.is_org_office()` and
   `app.is_org_chair()` with seat-only checks (drop the `not exists ... global
   role` fallback). This is a forward-only migration.
5. **Close the remaining authority gaps.** The tenant boundary already holds for
   every table in §4; before opening the second org, fix the seat-only
   ledger/provisioning rules in §8 so the new office can work in its own org.
6. **Audit the backfill.** Confirm every active profile has a primary
   membership and every org has at most one live office/chair seat.

A session-level active-org switch is implemented as a **request fact**, not a
Postgres session variable: the switcher stores the chosen org id in `co_org`, the
proxy re-validates that id against `org_memberships` and stamps `x-org-id` on the
request, and `app.active_org_id()` (0061) accepts the header only inside a live
active membership. Without a valid header it keeps the old order (primary, then
oldest membership), so a service-role job, a cron request or a client that never
sends the header behaves exactly as before. Reads are unchanged: member-scoped
reads union every live membership, so a person in two orgs sees both orgs' rows
while new rows land in the org they are looking at.

---

## 8. Remaining deliberate limits

The tenant *boundary* is complete: every table with `org_id` is readable and
writable only inside that org (0060 + the inline predicates in the 0045-era
tables), and the RLS suite proves it in both directions. Seat authority is also
complete as of the 0068-0076 wave: the mail ledger, provisioning, bug reports,
the whole policy inventory (0070), the app-layer helpers (0075) and
`compute_jobs` (0076) all resolve the row's own org seat, and the suite asserts
allow + cross-org deny + stale-global-role deny for each.

**0081 closed the last tenant reads.** `prof_groups` now carries `org_id` (back
filled CQST, org-scoped RLS, advisor rules keyed to the group's org), and
`org_units_select` is limited to the caller's orgs; a narrow `org_units_public`
view exposes id/code/name/kind/logo only. A new org created through the platform
console starts with zero rows in the 12 tenant tables (proved in
`tests/rls/tenant-isolation.mjs`), so it cannot inherit CQST's rooms, groups,
projects, announcements or chat.

**What is deliberately still global** (not a tenant leak):

- delivery identity: `email_messages.message_id`,
  `email_outbox.idempotency_key`, `email_suppressions.email`,
  `server_provisioning.linux_username` — provider/account identifiers, not
  tenant data;
- `leave_approvals` has no own `org_id`; isolation is the parent
  `leave_requests.org_id` join;
- human refs (`TKT-YYYY-NNNN`, `JOB-YYYY-NNNN`) are random rather than a
  sequence; a collision is a failed insert, not a boundary issue.

**Seat transfer is strict.** `transfer_chair` is chair/super-admin only (0071),
`transfer_org_seat` requires a professor for the chair and staff/faculty
membership for the office (0074), and both audit `org.seat.transfer` with the
seat's org. CQST alone owns the legacy global marker.

**Other open items**

- `org_units_select` exposes every active unit (and its nullable mailbox
  columns) to every member. A member-facing view that hides the mailbox columns
  is still the right fix.
- `storage.objects` policies for `documents`/`receipts` scope by relationship,
  not by the object path's org; `avatars` is a public bucket. The org plane does
  not reach them yet.
- `observability`: `audit_log` is chained globally but read per org (audit 07
  M7), so an org's office sees gaps as `unverified`. Per-org chaining or a daily
  checkpoint is still open.
- `super_admin` write policy: queue writes are blocked and platform writes go
  through the audited break-glass/super-admin paths; whether that remains the
  rule for a second org is a product decision.

**Schema choices that are settled**

- `alumni` keeps read access and is excluded from seats.
- No separate `org_seat_history` table: `org_role_seats` keeps every tenure.
- `ends_on` is exclusive for seats (unlike the inclusive date ranges used by
  leave); documented on the table and in §2.3.
- The active org is a validated request header (§1), not a Postgres session
  variable.

---

## 9. Validation performed

- Every migration in the chain applies to an empty local database
  (`npx supabase db reset`), and the chain was replayed forward onto a database
  left at an earlier version.
- `tests/rls/rls-suite.mjs` is the behaviour gate. It runs against a live
  Postgres in one rolled-back transaction and asserts, for the second org, that:
  - every table listed in §4 is readable **and** writable only inside its own
    org, in both directions, with a foreign reader that the permissive rule
    would otherwise admit;
  - a defaulted `org_id` and the `x-org-id` header route a write into the
    validated active org, while a forged or malformed header falls back to the
    primary membership and an explicit foreign `org_id` is refused;
  - seat transfer authority is org-local, and a second-org transfer never
    creates or moves a legacy global marker;
  - the per-org unique keys in §5.7 admit both orgs and still refuse a duplicate
    inside one;
  - a member cannot insert an `audit_log` row, `write_audit()` derives the actor
    and stamps the org, and only a platform super admin can append an org-less
    row;
  - `app.my_org_ids()` is a member's export allow-list, a platform super admin
    has none, and the service role sees every org (the reason the export must
    filter).
- Run it with `npm run test:rls` against `supabase start` + `supabase db reset`.
  `node --check` and ESLint validate the script only, not the database.
- The suite currently records one deliberate gap as a passing check (the
  seat-only ledger/provisioning case in §8), so closing that gap fails the test
  until the note is removed.

## 10. Files

- `supabase/migrations/0045_multi_org.sql` — the org model.
- `supabase/migrations/0046`–`0066` — authority, org completeness, request-time
  active org and the remaining platform lifecycle.
- `tests/rls/rls-suite.mjs` — the two-org fixture and every allow/deny case.
- `tests/rls/README.md` — how to run it and what each fixture proves.
- `docs/MULTI_ORG_SCHEMA.md` — this document.
