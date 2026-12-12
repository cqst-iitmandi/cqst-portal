# Multi-organisation schema (draft)

Status: migration draft, not applied. The SQL lives in
`supabase/migrations/0045_multi_org.sql`.

This document is the contract for the org layer: what the tables mean, which
RLS policies were scoped in this draft, and what is deliberately deferred before
a second organisation can be activated.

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
| `app.active_org_id()` | `uuid` | Default for new rows: primary active membership, else oldest active membership, else profile home org, else CQST. `NULL` for a platform super admin with no membership, and `NULL` when membership rows exist but none is active. |
| `app.my_org_ids()` | `uuid[]` | Active memberships only. Empty for a platform super admin. |
| `app.is_org_member(uuid)` | `boolean` | `active`/`alumni` membership covering today. Legacy fallback only when the person has **no membership rows at all**. |
| `app.has_org_role(uuid, text)` | `boolean` | Active membership plus a live office/chair seat covering today. |
| `app.is_org_office(uuid)` | `boolean` | Live office seat, or — only when no live office seat exists — the legacy global `office` role in the caller's active org. |
| `app.is_org_chair(uuid)` | `boolean` | Live chair seat, or — only when no live chair seat exists — the legacy global `chair` role in the caller's active org. |
| `app.org_office_email(uuid)` | `citext` | `org_units.office_email`, or `NULL`. Never a personal address. |
| `app.org_chair_email(uuid)` | `citext` | `org_units.chair_email`, or `NULL`. Never a personal address. |

`app.is_org_office` / `app.is_org_chair` use a **seat-wins** bridge: once a live
seat exists for that org and role, the global role no longer grants authority
there. This is what lets `transfer_org_seat()` move authority without editing
`user_roles`. The bridge is transitional and should be retired when a second org
is activated (see §7).

`app.is_org_member` counts `alumni` for read scoping. Seats require an `active`
membership, so an alumnus cannot hold office/chair authority.

---

## 4. `org_id` on data tables

`org_id uuid` is added to:

- `profiles`
- `onboarding_applications`
- `leave_requests`
- `claims`
- `hall_bookings`
- `announcements`
- `workspace_tasks`
- `resources`
- `tickets`
- `office_requests`
- `audit_log`
- 0044 tables when present: `ta_duties`, `ta_incharge_assignments`,
  `freeze_windows`, `claim_cycles`, `review_cycles`, `chat_reports`

Each addition is guarded by `to_regclass`, so the migration survives a database
that has not applied 0044. Each column gets:

- a default that lets existing TypeScript actions keep working without sending
  `org_id`:
  - data tables: `coalesce(app.active_org_id(), app.default_org_id())`. An
    authenticated insert lands in the caller's active org; a service-role
    insert with no `auth.uid()` (the public onboarding form) lands in CQST;
  - `profiles`: `app.active_org_id()` only, so a new account is not silently
    placed in CQST; the office/invite flow assigns the home org;
- a FK to `org_units(id) ON DELETE RESTRICT`;
- an index on `org_id`;
- a `BEFORE UPDATE` guard (`app.guard_org_id()`) that only lets
  `super_admin`/`chair`/`office` move a row between orgs.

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

## 5. RLS coverage in this draft

### 5.1 New tables

| table | policies |
| --- | --- |
| `org_units` | `org_units_select`, `org_units_write` |
| `org_memberships` | `org_memberships_select`, `org_memberships_insert`, `org_memberships_update`, `org_memberships_delete` |
| `org_role_seats` | `org_role_seats_select` (writes go through `public.transfer_org_seat`) |

All three have `ENABLE` + `FORCE ROW LEVEL SECURITY`. `authenticated` gets select
on all three; `org_units` and `org_memberships` also get insert/update/delete
under their policies; `org_role_seats` deliberately gets select only.

### 5.2 Core tables redefined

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

The original allow rules are preserved. The org predicate is one of:

- read: `app.has_role('super_admin') OR (org_id IS NOT NULL AND app.is_org_member(org_id) AND <original rule>)`;
- write: `org_id = app.active_org_id() AND <original rule>`.

For office/chair authority, the global `has_any(['office','chair', ...])` is
replaced by `app.is_org_office(org_id)` / `app.is_org_chair(org_id)` where the
policy is about acting on an org's data.

`audit_log_insert` also permits a platform super admin to append an
`org_id IS NULL` row. `audit_log` remains append-only; update/delete are still
revoked.

### 5.3 Child policies scoped because they expose a core parent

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

### 5.4 0044 tables redefined

When the tables exist:

| table | policies |
| --- | --- |
| `ta_incharge_assignments` | `ta_incharge_read`, `ta_incharge_insert`, `ta_incharge_update` |
| `ta_duties` | `ta_duties_read`, `ta_duties_insert`, `ta_duties_update` |
| `freeze_windows` | `freeze_windows_read`, `freeze_windows_insert`, `freeze_windows_update` |
| `claim_cycles` | `claim_cycles_read`, `claim_cycles_insert`, `claim_cycles_update` |
| `review_cycles` | `review_cycles_read`, `review_cycles_insert`, `review_cycles_update` |
| `chat_reports` | `chat_reports_read`, `chat_reports_insert`, `chat_reports_update` |

### 5.5 Security-definer views

`public.directory` and `public.hall_booking_directory` are declared with
`security_invoker = false`, so table RLS does not apply inside them. Both are
recreated with an org predicate:

- `directory`: `p.org_id IS NOT NULL AND app.is_org_member(p.org_id) AND app.is_member()`;
- `hall_booking_directory`: `app.is_org_member(b.org_id) OR app.has_role('super_admin')`.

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
ignore it once a live seat exists for that org and role.

Direct writes to `org_role_seats` are not granted to `authenticated`; the
function is the supported path. The service role can still correct rows.

---

## 7. Operational runbook for a second org

Do not activate a second org until the deferred list in §8 is closed.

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
5. **Close the remaining policies.** Scope the tables in §8 before opening the
   second org to users. Until then, a global chair/office could read or act on
   deferred rows across orgs.
6. **Audit the backfill.** Confirm every active profile has a primary
   membership and every org has at most one live office/chair seat.

A session-level active-org switch is not implemented. `app.active_org_id()` uses
the primary active membership, then the oldest active membership. A future
switch can be added as a server-set GUC; until then, a person with two orgs
writes new rows into their primary org.

---

## 8. Deferred work

These tables still have policies that use global roles or no org predicate. They
are intentionally out of scope for this draft. Do not activate a second org
until they are migrated.

**Identity and governance**

- `roles`, `user_roles`, `invitations`, `advisor_assignments`,
  `auth_events`, `consent_records`
- `leave_balances`, `leave_delegations`, `leave_comments`, `leave_attachments`
  (these inherit the redefined `app.can_view_leave()` for reads, but the tables
  themselves have no `org_id`)
- `claim_approvals` (select/update policies; only insert was scoped)
- `scholar_committees`, `scholar_committee_members`,
  `scholar_progress_reports`, `ta_guide_history`

**Conference, travel and money**

- `conference_requests`, `conference_approvals`,
  `conference_budget_lines`, `travel_itineraries`, `reimbursements`

**Events, rooms and meetings**

- `events`, `event_occurrences`, `event_speakers`, `event_registrations`,
  `event_reminders`, `calendar_subscriptions`
- `rooms`, `room_blocks`, `meetings`, `meeting_minutes`, `meeting_invitees`,
  `booking_invites`

**Projects and compute**

- `projects`, `project_members`, `compute_jobs`, `server_provisioning`

**Communication and storage**

- `announcement_targets_select` (inherits `app.can_view_announcement()`, which
  is now org-aware), `announcement_reads_insert`
- `notifications`, `digests`, `digest_preferences`
- `email_threads`, `email_messages`, `email_attachments`, `email_action_tokens`,
  `email_triage`, `email_suppressions`, `email_outbox`
- `chat_channels`, `chat_messages`
- `push_subscriptions`, `academic_calendar_items`
- `storage.objects` policies (`avatars`, `documents`, `leave`, `claims`,
  `reports`, `resources`, etc.)

**Helpers still org-agnostic**

- `app.is_frozen`, `app.claim_window_open`, `app.review_window_open`,
  `app.is_ta_incharge` read the 0044 tables without an `org_id` filter. With
  only CQST this is harmless; with two orgs a freeze or incharge seat in one org
  would affect the other.
- `app.can_view_conference`, `app.can_view_event`, `app.can_view_email`,
  `app.can_view_project` still rely on the parent tables that have no `org_id`
  yet.
- `app.can_approve_leave` is relationship- and role-based; the
  `leave_requests_update_decision` and `leave_approvals_insert` policies add the
  org check around it.
- `app.is_chair_delegate` is global; the policy adds the org membership check.

**Schema choices left open**

- Whether `super_admin` should ever write org rows through the API, or only
  through the service role. This draft blocks queue writes and keeps read
  overrides.
- Whether `alumni` should keep read access. This draft counts alumni as
  members for reads and excludes them from seats.
- A separate `org_seat_history` table. Not needed: `org_role_seats` keeps every
  tenure.
- Session-level active-org switching.
- `ends_on` is exclusive for seats (unlike the inclusive date ranges used by
  leave). This is documented in the table comment and in §2.3.

---

## 9. Validation performed

- `pglast` parsed the migration: 222 statements, about 84 KB. The parse covers
  top-level DDL and the SQL inside `DO` blocks as strings.
- `pglast` does **not** execute PL/pgSQL function bodies. The two `DO` blocks,
  `app.*` bodies and `public.transfer_org_seat()` were reviewed manually against
  the existing schema.
- The migration was **not** applied to a database, and no Supabase stack was
  started. This is a draft by instruction.
- No TypeScript, `rbac`, `seed.sql`, action, or UI file was changed.

---

## 10. Files

- `supabase/migrations/0045_multi_org.sql` — the migration.
- `docs/MULTI_ORG_SCHEMA.md` — this document.
