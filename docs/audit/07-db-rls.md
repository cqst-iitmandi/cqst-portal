# Audit 07 — Database, RLS and tenant isolation

Repo: `D:\M.Tech\CQST_Portal` · branch `feature/cqst-standalone` · frozen at `8eff7b9`

Scope read end to end:
- migrations `0001`–`0053` (all 53 files, 0043–0053 line by line),
- `supabase/seed.sql`, `src/types/database.ts`,
- every `.from('<table>')` / `.rpc('<fn>')` in `src/**` cross-checked against the
  table, column and function set the migrations actually create,
- the service-role and cron paths (`src/app/api/**`, `src/server/actions/exports.ts`,
  `src/server/email/**`, `src/server/actions/{leave,claims,admin,student-access,org-seat,notifications,accounts}.ts`),
- `src/server/auth/{session,authority,guard}.ts`, `src/lib/{org,authority,rbac}.ts`,
- `docs/MULTI_ORG_SCHEMA.md`, `docs/SECURITY.md`, `graphify-out/GRAPH_REPORT.md`.

Read-only audit. No files changed except this report.

---

## 0. Verdict in one paragraph

The schema itself is the strongest part of this codebase: **90 of 90 tables carry
`ENABLE` + `FORCE` ROW LEVEL SECURITY**, every privileged helper is
`SECURITY DEFINER` with a pinned `search_path`, the freeze/window model uses
`RESTRICTIVE` policies that can only deny, and the 0043 audit hardening closed a
real list of cross-row holes. The weakness is not coverage, it is **authority
consistency**: 0044–0053 introduced a seat-based authority model
(`org_role_seats` + `is_org_office`/`is_org_chair`) and wired it into the *policies*
of a subset of tables, but left the *helpers, guards, UI gates and service-role
exports* keyed on the legacy global `office`/`chair` roles. The result is that a
seat transfer today does not move authority: the previous holder keeps it through
~20 global-role policies and the successor is silently denied on leave decisions,
claim decisions, announcements, role grants, invitations, committees, bug triage
and provisioning. On top of that, the claim/report window helpers fail **open**
whenever no cycle row exists for the current calendar year, the audit ledger is
directly insertable by any signed-in member, and the three register exports read
every tenant through the service role. Single-org CQST is operable but not
seat-correct; a second org activated through `setup_org()` would be read-only for
its own office and chair and would leak registers across tenants.

Severity counts: **2 critical, 7 high, 11 medium, 11 low**, plus 6 must-have gaps.

---

## 1. What is provably correct (so the findings below are proportionate)

| Property | Evidence |
| --- | --- |
| RLS enabled **and forced** on every table | 90/90 created tables appear in an `enable row level security` + `force row level security` pair (0002 block, 0033 loop, 0044 loop, 0005/0007/0010/0017/0022/0026/0040/0041/0045/0048/0049). |
| No blanket policy | No `using (true)` survives on the tenant tables. The 0010 blanket `rooms_read`/`room_blocks_read`/`hall_bookings_read` were replaced in 0015/0043/0045. **One exception:** `prof_groups_read` is still `using (true)` (`0017:78-79`) — see L11. |
| Deny-by-default for anon | `revoke all privileges on all tables in schema public from anon` (`0002:1138`) plus no anon policy; new tables default to no anon policy. |
| Helpers are definer + pinned | All 90 `app.*` helpers have `security definer` and `set search_path = public, extensions, pg_temp`. |
| Seat integrity | `org_role_seats_no_overlap` exclusion (`0045:187-193`) + `org_role_seats_one_open_idx` (`0045:179-181`), `ends_on` documented exclusive. |
| Membership integrity | `org_memberships_one_active_idx` (`0045:130-132`), one live primary (`0045:136-138`). |
| Freeze/window deny-only | `claims_window_*`, `leave_requests_freeze_*`, `progress_reports_window_*`, `claims_stage_one_relationship_only` are `as restrictive` (`0046:959-1275`). |
| Audit chain concurrency | `pg_advisory_xact_lock` + last-row read in `app.set_audit_hash` (`0050:161-195`), update/delete revoked (`0002:1153`), `audit_log.org_id` immutable (`0050:201-219`). |
| Booking double-approval | `hall_no_overlap` exclusion (`0010:161-166`), `resource_requests_no_overlap` (`0043:661-666`), `guard_room_block_overlap` (`0043:691-729`). |
| Terminal-state guards | leave (`0043:95-111`), claims (`0043:380-403`), office requests (`0043:853-870`), resource requests (`0043:669-683`), compute (`0043:891-919`), TA (`0044:585-618`). |
| No unknown relations in the app | every `.from()` target exists; every `.rpc()` target exists (`assign_ta_guide`, `can_manage_ta`, `claim_window_open`, `consume_rate_limit`, `is_frozen`, `is_ta_incharge`, `leave_applicant_is_faculty`, `leave_balance_for`, `leave_faculty_ids`, `report_cycle_open`, `setup_org`, `transfer_chair`, `transfer_org_seat`, `verify_approval_chain`). |
| No missing `org_id` backfill | 0045 loop covers 17 tables; 0047 backfills `profiles`/`onboarding_applications` for a pre-0045 database. |

---

## 2. Bugs by severity

### Critical

#### C1. A seat transfer does not move authority: the legacy global role keeps it, the seat holder is denied
**Where**
- Seat transfer writes only `org_role_seats` (and, for the chair only, the global
  marker): `0045:977-982` (`transfer_org_seat`), `0047:229-267` (`transfer_chair`
  moves `user_roles.chair`; **nothing** moves `user_roles.office`).
- Victim policies still keyed on `app.has_any(['office'|'chair'])` /
  `app.has_role('office')` with no `is_org_office` / `is_org_chair` branch:
  `announcements_insert 0045:1490-1496`, `announcements_update 0045:1507-1520`,
  `leave_approvals_insert 0045:1864-1873`, `bug_reports_read/update 0041:67-98`,
  `scholar_committees`/`scholar_committee_members` write `0033:276-315`,
  `ta_guide_history` read/write `0033:354-367`, `server_provisioning` read/write
  `0033:370-378`, `meeting_minutes_* 0025:406-455`+`0043:562-588`,
  `rooms_write`/`room_blocks_write 0015:2074-2089`, `advisor_assignments_write
  0015:1454-1458`, `invitations_insert 0027:269-276`, `email_*` selects
  `0015:2696-2734`, `app.can_view_leave 0046:1160-1187`,
  `app.guard_leave_request_update` `v_is_privileged` `0046:622`.
- Authority helpers still global: `app.can_grant_role 0015:119-136`,
  `app.can_invite_role 0027:256-267`, `app.can_approve_leave 0046:590-591,602`,
  `app.is_chair_delegate 0043:53-75`, `app.guard_claim_columns 0043:405-420`.
- UI gates still global: `mayDecide` `src/components/leave/data.ts:711-733`,
  `canDecideClaim` `src/components/claims/data.ts:176-193`,
  `src/app/(app)/admin/committees/page.tsx:49`, exports
  `src/app/api/export/claims/route.ts:172`,
  `src/app/api/export/onboarding/route.ts:182`,
  `src/app/api/export/leave/route.ts:214`.

**Failure path (reachable today, one org)**
1. An office holder (global `office`, seat holder) opens `/admin/org` and
   transfers the office seat to a colleague (`org-seat.ts:66-138`,
   `transfer_org_seat` allows an office holder to do this, `0045:899-908`).
2. `org_role_seats` now points at the colleague. `user_roles` is untouched.
3. The **previous** holder still passes `has_any(['office'])`, so they still
   read/update bug reports, manage committees, read every leave record through
   `can_view_leave`, raise back an approved leave, publish office announcements,
   invite accounts and read the email ledger.
4. The **new** seat holder fails every one of those predicates. `canDecideNow`
   returns false for a faculty applicant's leave (`data.ts:730`), the claim guard
   raises (`0043:414-419`), and `/admin/committees` refuses to render.
5. The same happens immediately for any org created by `setup_org()` (`0053`),
   which deliberately inserts **no** `user_roles.chair/office` at all
   (`0053:249-252`) — the comment at `0047:236-240` only promises the chair
   marker, and `setup_org` does not even do that.

**Impact** Privilege retention after handover (the old holder can approve/deny
leave and claims for people who no longer report to them) plus a half-empowered
successor. This is the single largest correctness gap in the DB layer.

**Fix**
1. In `transfer_org_seat()` (and `setup_org()`), after closing the tenure:
   `delete from user_roles where user_id = <old holder> and role_key = p_role and <the role is only justified by this seat>`; do not grant a global role to
   the successor.
2. Replace every `has_any(['office','chair'])` in the tables above with
   `app.is_org_office(row.org_id) or app.is_org_chair(row.org_id)`, and every
   `has_role('office'|'chair')` helper with `app.can_manage_org()` or the
   org-scoped variant (`app.can_grant_role` needs an `org` argument).
3. Delete the 0045 bridge (`app.is_org_office`/`is_org_chair` fallback branch,
   `0045:414-426,440-452`) in the same release, so "seat wins" is true rather
   than "seat wins only where a seat-aware policy exists".
4. Port the 37 remaining `hasAnyRole(session.roles, [...'office'|'chair'])` call
   sites (list in §6) to `session.isOrgOffice/isOrgChair`.

#### C2. Register exports read every tenant through the service role
**Where**
- `src/app/api/export/onboarding/route.ts:193-198` — `createAdminClient()` then
  `.from('onboarding_applications').select(APPLICATION_COLUMNS)` with no
  `org_id` filter; the column list includes `personal_email`, `phone`,
  `date_of_birth`, `gender`, `blood_group`, `ssh_public_key`, `id_card_path`.
- `src/server/actions/exports.ts:312-326` — same for `claims` (and the leave
  builder alongside it).
- Gates are global-role only: `route.ts:172,182,214`; `exports.ts:312`.
- `src/server/queries/audit.ts:67-103` correctly relies on RLS instead — the
  exports are the exception, not the pattern.

**Failure path** A second org is created (`0053` is shipped for exactly this).
Its office holder (or a CQST office holder) hits `/api/export/onboarding`; the
handler authorises on `hasAnyRole(role, ['super_admin','chair','office'])`, then
the service role returns **all** applications for **all** orgs, including the PII
above. `claims` and `leave` exports behave the same and additionally disclose
`roll_number` and amounts. The same export is also open to a *former* office
holder whose global role was never revoked (C1).

**Fix** Resolve the caller's org set (`session.orgs`) and add
`.in('org_id', orgIds)` to every service-role query; gate on
`session.isOrgOffice || session.isOrgChair || session.isSuperAdmin`; for a
`super_admin` require an explicit `?org=` selection and audit the export.

---

### High

#### H1. Claim and report windows fail **open** outside the current calendar year
**Where** `app.claim_window_open 0050:78-123`, `app.review_window_open
0050:126-158`, `app.report_cycle_open 0046:418-446` (all three end in
`coalesce(<row lookup>, true)`), with the cycle looked up by
`c.year = extract(year from current_date)::int` (`0050:99`, `0050:147`,
`0046:439`).

**Failure path**
1. Office creates `claim_cycles(year = 2026, opens_on = 2026-11-01, closes_on = 2026-12-15)`
   — a normal contingency window that closes before the academic year ends.
2. On 2026-12-16 the lookup still finds the row and returns `false`: correct.
3. On 2027-01-01 the lookup finds **no** row for 2027, `coalesce` returns `true`,
   and every `claims_window_insert/update` restrictive policy
   (`0046:1227-1247`) stops denying. Contingency claims are accepted for the
   remaining eleven months of 2027 until someone remembers to create the 2027 row.
4. The same happens if the office deletes a mis-created cycle, or if a cycle was
   only ever created for the previous year. `report_cycle_open` behaves the same
   for DC/APC reports (`0046:1264-1275`).
5. A cycle that legitimately spans New Year (`opens_on = 2026-12-20`,
   `closes_on = 2027-01-10`) is ignored from 1 January and reads as open.

**Fix** Look up the window by containment rather than by year:
`where current_date between c.opens_on and coalesce(c.grace_until, c.closes_on)`
ordered by `opens_on desc`, and return `false` when a cycle exists for the
module but does not contain today; make "no cycle configured" an explicit,
audited `app_settings` switch (`claims.window.unconfigured = 'open'|'closed'`)
rather than an implicit `true`. Add a unit/RLS test for 31 December → 1 January.

#### H2. A delegate of a *pending* or *co-guide* advisor can approve leave
**Where** `app.is_advisor_delegate_for 0015:156-177` joins
`advisor_assignments aa` with dates only — no `aa.status = 'accepted'`, no
`aa.is_primary`. 0043 fixed exactly this bug for `app.is_advisor_of`
(`0043:34-50` adds `status = 'accepted'`; 0046:85-93 adds `is_primary`), but the
delegate helper was never updated. It is consumed by
`app.can_approve_leave 0046:596`, `public.leave_balance_for 0046:825`,
`public.leave_applicant_is_faculty 0046:739`, `app.can_view_leave 0046:1177`,
and the 0015 select policies.

**Failure path**
1. Prof P has a declined (or pending) assignment for student S, plus any
   `leave_delegations` row (a prof may create one via `leave_delegations_write`,
   `0015:1705-1721`).
2. P's delegate D calls `decideLeaveAction`. `can_approve_leave` returns true via
   `is_advisor_delegate_for(S)` (`0046:596`); the restrictive freeze policy does
   not apply; `leave_approvals_insert` (`0045:1862`) accepts.
3. D records a stage-1 approval for a student who has no accepted guide, and the
   chain verifies.

**Fix** Add `and aa.status = 'accepted' and aa.is_primary` to
`is_advisor_delegate_for` (and keep a separate `_viewer_` variant for reads if a
co-guide delegate should still see the record). Add a deny test for
`status='pending'`.

#### H3. The claim guard denies a seat-only reviewer even where RLS allows it
**Where** `app.guard_claim_columns 0043:405-420` —
`not app.has_any(array['super_admin','chair','office'])` and nothing else. RLS
meanwhile accepts seats: `claims_update_decision 0045:1296-1318`
(`app.is_org_office/is_org_chair`), `claim_approvals_insert 0046:894-933`.

**Failure path** Chair/office holds only a seat (a `setup_org` org, or a
transferred office seat, C1). The action sets `decided_by`, `decided_at`,
`decision_note` on approve/reject (`src/server/actions/claims.ts:537-566`). The
BEFORE UPDATE trigger sees no global role, does not match the guide-stage
exception, and raises `Only an authorised reviewer may set claim decision fields`
(`0043:417-418`). RLS never gets to vote. The claim cannot be decided at all, and
the error is a raw Postgres message.

**Fix** Change the guard's privileged test to
`app.is_org_office(old.org_id) or app.is_org_chair(old.org_id) or app.has_role('super_admin')`.

#### H4. Stage-2 leave approval requires the global chair, not the chair seat
**Where** `app.can_approve_leave 0046:602` returns
`app.has_any(array['chair','super_admin']) or app.is_chair_delegate()`;
`is_chair_delegate` itself requires the *global* chair on the delegator
(`0043:60-75`). The policy that would accept a seat,
`leave_requests_update_decision 0045:1204-1231`, gates its `USING` on
`app.can_approve_leave(id)` — so the stricter helper wins and the seat is denied.

**Failure path** A chair installed by `setup_org()` (seat only, no global chair)
is shown the request in `/approvals` (the list is policy-driven) but every
decision path returns `false`; `mayDecide` also rejects them because it checks
global roles (`src/components/leave/data.ts:714,718-722`). The statutory final
approval cannot be recorded.

**Fix** Make `can_approve_leave` org-aware: resolve `r.org_id`, then
`app.is_org_chair(r.org_id)` at stage 2 and `app.is_org_office(r.org_id)` for the
faculty/office stage-1 branch (`0046:591`). Make `is_chair_delegate` accept a
chair *seat* delegator. Mirror both in `mayDecide` via `session.isOrgChair`.

#### H5. Any signed-in member can insert audit rows
**Where** `grant select, insert, update, delete on all tables in schema public to
authenticated` (`0002:1132`); 0002 only revokes `update, delete` on `audit_log`
(`0002:1153`). Policy `audit_log_insert 0045:1815-1824` accepts
`actor_id = auth.uid()` with an arbitrary `action`, `entity_type`, `entity_id`,
`before`, `after`. `app.set_audit_hash` then signs it into the chain.

**Failure path** A member posts directly to PostgREST:
`audit_log { actor_id: <self>, action: 'leave.approve', entity_type: 'leave_request', entity_id: <a real ref>, after: {...} }`.
The row is accepted, linked into the chain, and appears in `/admin/audit` to the
office as a valid, chained entry attributed to that member. `session.ts:256-264`
also reads `audit_log after.reason` for `account.status.change`, so a member can
forge the reason displayed for their own account status.

**Fix** `revoke insert on public.audit_log from authenticated` and write audit
only through a `SECURITY DEFINER` `public.write_audit(...)` that derives
`actor_id = auth.uid()`, stamps `org_id` from the row's org, validates the action
against an allow-list, and is the single grant. Keep `writeAudit`'s user-client
insert (`src/server/actions/admin.ts:276-300`) working by pointing it at that RPC.

#### H6. Two multi-org unique indexes make a second org impossible
**Where**
- `claim_cycles_unique_idx on (year, scope_type, coalesce(scope_id, zero))`
  (`0044:218-223`) — created before `org_id` (`0045` added the column; the index
  was never rebuilt).
- `ta_incharge_one_live_idx on ((true)) where ends_on is null`
  (`0044:70-72`) — exactly one live TA incharge in the **database**.

**Failure path**
1. Org B's office inserts its yearly `claim_cycles` row: unique violation against
   CQST's row for the same year/scope, even though the policies are org-scoped
   (`0045:2403-2427`).
2. Org B appoints a TA incharge: unique violation while CQST's incharge is open.
   `app.is_ta_incharge` also has no org filter (`0044:119-137`), so even after the
   index is fixed the helper answers for both orgs.

**Fix** Drop and recreate both keys with `org_id` first
(`unique (org_id, year, scope_type, coalesce(scope_id, zero))` and
`unique (org_id) where ends_on is null`), and add `org_id` to
`app.is_ta_incharge`. Both are one-line forward migrations; they must land before
`setup_org()` is used for anything but CQST.

#### H7. The "New account" path creates no org membership
**Where** `src/server/actions/accounts.ts:111-150` creates the auth user, upserts
`profiles`, inserts `user_roles`, and stops. The onboarding approval path does
insert a membership (`onboarding-admin.ts:628-657`), and student access
synchronises one (`student-access.ts:239-290`), but a manually created account
through `/admin/accounts` has **no** `org_memberships` row.

**Failure path** The new account is authorised by the legacy fallback in
`app.is_org_member 0045:342-361` (no membership rows → `profiles.org_id`, which
defaults to CQST via `0045:580-583`). Reads work, so it looks correct. But:
`listMyOrgs()` returns `[]` and the chrome falls back to CQST
(`src/lib/org.ts:173-195,225-230`); `org_memberships` shows nothing to the office;
`transfer_org_seat`/`setup_org` refuse the person as a holder (`0045:920-931`);
and the moment the documented plan retires the fallback
(`docs/MULTI_ORG_SCHEMA.md:345-347`) every one of those accounts locks out
silently.

**Fix** Insert the membership inside the same transaction as the profile (or an
`after insert on profiles` trigger that copies `org_id` → `org_memberships` with
`member_type` derived from the role, `is_primary = not exists(primary)`). Then
delete the legacy fallback in 0045 and fix the doc.

---

### Medium

#### M1. `transfer_chair` lets the office replace the chair
`0047:189-197` authorises `app.is_org_office(v_org) or app.is_org_chair(v_org) or
super_admin`, where 0045's general transfer restricted the chair seat to
chair/super only (`0045:894-898`). An office staffer can therefore remove the
academic head who signs off their own records (and, per C1, the outgoing chair's
global marker is moved). **Fix:** chair requires `is_org_chair` or
`super_admin`; keep office for the office seat only.

#### M2. The UI org cookie and `app.active_org_id()` disagree
`getActiveOrg()` honours the `co_org` cookie (`src/lib/org.ts:210-223`), while the
database resolves "active org" from the **primary membership**
(`0045:229-265`). Every write policy of the form `org_id = app.active_org_id()`
(`0045:1168,1260,1382,1490,1509,1579,1655,1705,1710,1733,1752,1774,1792,1821`,
0049:363,424) therefore compares against a different org than the user is looking
at. If the action omits `org_id` the default also resolves to the primary, so the
insert **succeeds into the wrong tenant**; if the action passes
`session.orgId` (e.g. `student-access.ts:403`, `notifications.ts:353`) it is
denied. The doc calls this future work (`MULTI_ORG_SCHEMA.md:354-357`), but
`0053` ships org creation now. **Fix:** pass the active org explicitly in a
`SET LOCAL app.org_id` / GUC and have `app.active_org_id()` prefer it when the
caller is a member; or set `org_id` from the action and relax the policy to
`app.is_org_member(new.org_id) and has write authority there`.

#### M3. A `setup_org` chair cannot grant roles or invite anyone
`app.can_grant_role 0015:119-136` requires the global `chair`; `can_invite_role
0027:256-267` requires global `office`/`chair` (a `prof` may invite only
`project_staff`). `setup_org` gives the chair a `prof` role and a seat
(`0053:165-174,249-252`). The new org's chair can therefore never onboard its own
staff. **Fix:** org-scope both helpers and derive rank from the seat.

#### M4. Deleting an account deletes the statutory record
`leave_requests.applicant_id`, `claims.claimant_id`,
`conference_requests.applicant_id`, `hall_bookings.requested_by` are all
`on delete cascade` from `profiles` (`0001:240,630`, `0007:23`, `0043:959-962`), and
`profiles.id` cascades from `auth.users` (`0001:61`). 0043 relaxed only the
`raised_by`/`decided_by` columns (`0043:928-947`). Deleting one auth user erases
their entire leave/claim history, which is exactly the evidence the audit chain
and the ordinance retention rules exist to preserve. **Fix:** `on delete restrict`
for the applicant/claimant, and a separate, audited erasure routine that
anonymises (`full_name = 'Removed account'`, null the personal columns) while
keeping the request rows.

#### M5. `leave_approvals` lost the stage invariant in 0045
0015 required the inserted stage to equal the request's current stage
(`0015:1659-1665`: `r.current_stage = leave_approvals.stage`). The 0045 rewrite
(`0045:1851-1875`) keeps only `app.can_approve_leave` and org membership, and
`can_approve_leave` does not check the stage. A chair (who passes at either
stage) can insert a stage-1 approval row on a request sitting at
`chair_review`, producing a trail that says the guide stage ran when it did not.
There is also no `unique (request_id, stage, attempt)`. **Fix:** restore
`and r.current_stage = leave_approvals.stage` and add the unique key.

#### M6. The stage-1 restrictive policy deadlocks the office
`claims_stage_one_relationship_only 0046:959-980` denies **every** update to a
`guide`/`guide_chair` stage-1 claim except by the claimant, the raiser, the
primary guide, the PI or `super_admin`. Century office cannot return, cancel or
re-route a claim stuck with an unavailable guide, and cannot correct a mis-filed
one. **Fix:** add `or app.is_org_office(org_id) or app.is_org_chair(org_id)` to
the exemption (the permissive policies still decide what they may do), or give
the office an audited `reassign` path.

#### M7. The audit chain is global but its read policy is per-org
`app.set_audit_hash` chains across the whole table (`0050:170-192`), while
`audit_log_select` (`0047:390-406`) shows an org only its own rows. The UI is
honest about this — `src/server/queries/audit.ts:108-124` treats any id gap as
`unverified` — but in practice an org's office will almost always see
`unverified`, so the ledger's tamper-evidence is not usable by the people who
need it. **Fix:** chain per org (`prev = last hash where org_id = new.org_id`)
and keep the advisory lock keyed on the org, or mint a daily
`audit_checkpoint(org_id, upto_id, hash)` row that the office can verify against.

#### M8. Fan-out notifications to arbitrary recipients (service role)
`createNotificationsForRecipients` (`src/server/actions/notifications.ts:315-372`)
authorises the caller then inserts with `createAdminClient()` for **any** uuid in
`recipients`; nothing checks the recipient is in the caller's org. A CQST office
holder can therefore write in-app rows into another org's notification bell, and
`enqueueChangelogDigests` may email them (`notifications.ts:378-386`). **Fix:**
intersect `recipients` with `org_memberships` of the active org, or pass the org
predicate into a definer RPC.

#### M9. Session revocation is called with the wrong API and always fails
`admin.auth.admin.signOut(target.id, 'global')` (`src/server/actions/admin.ts:363,632`)
passes a **user id** where supabase-js requires a **JWT**
(`node_modules/@supabase/auth-js/.../GoTrueAdminApi.d.ts:61`). Both calls are
swallowed (`Promise.allSettled`, `await` in a try), so the "force session refresh"
in `transferChair` never happens and a suspended account keeps a valid Supabase
session. The blast radius is contained — `app.is_member()`/`can_access_portal()`
re-read `profiles.status` on every request and `getSession` re-reads `user_roles`,
so data access is still denied — but `0008_profile_states.sql:5` promises
"blocked - sessions are revoked", and that promise is not kept. **Fix:** use the
admin sessions API or `auth.admin.updateUserById(id, { ban_duration })` for
suspension, and revoke refresh tokens explicitly for a role transfer.

#### M10. Every active org and its mailbox columns are visible to every member
`org_units_select 0045:759-769` exposes all `active` units to any portal user,
and the table carries `office_email`/`chair_email` (`0045:45-46`) — null today,
functional mailbox addresses once a unit is configured. `org_units` also has no
column-level grant restriction. **Fix:** select only `id, code, name, kind,
logo_path, timezone` through a view for ordinary members, or add
`app.is_org_member(id)` to the predicate.

#### M11. Invitations have no org
`invitations` predates 0045 and never got `org_id`; `can_invite_role` and
`invitations_insert` (`0027:269-276`) are global. The table answers "who may
join", which is precisely the multi-org decision, yet no invitation records
which org the invitee joins. **Fix:** add `org_id`, require
`is_org_office(org_id)`, and have the acceptance path create the matching
`org_memberships` row.

---

### Low

| # | Finding | Evidence / fix |
| --- | --- | --- |
| L1 | `default_entitlement` omits the newer scholar roles, so an iPhD/Joint-PhD/coursework-M.Tech holder who is also `project_staff` gets 20 days instead of 30 | `0032:22-35` lists `phd, mtech, postdoc, prof, office, chair, super_admin` only. Add `iphd, joint_phd, mtech_coursework`. |
| L2 | `notifications_delete` is a dead policy: the delete grant is revoked in the same migration | `0048:168-176`. Remove the policy or restore the grant; today it misleads a reader into thinking deletion is supported. |
| L3 | Redundant / superseded objects | `org_memberships_primary_idx` (`0045:125-127`) duplicates the unique `org_memberships_one_primary_idx`; `org_role_seats_one_open_idx` (`0045:179-181`) is subsumed by the exclusion constraint; `audit_log_org_guard` (`0045:607-612`) and `audit_log_org_immutable` (`0050:216-219`) do the same thing on the same table; 0043's `hall_bookings_read/insert/update_advisor` (`0043:591-655`) are fully replaced by 0045 (`0045:1357-1449`) and 0043's `transfer_chair` (`0043:732-843`) by 0047. Drop them in the next cleanup (they cost a trigger fire each). |
| L4 | A booking invitee cannot open the booking they are invited to | `0043:592-601` restricts read to requester/advisor/office/chair; `booking_invites` participants are not included, so `/bookings/[id]` 404s for them. Add `or exists (select 1 from booking_invites bi where bi.booking_id = hall_bookings.id and bi.invitee_id = auth.uid())`. |
| L5 | Public wrappers leak relationship facts about arbitrary users | `public.leave_authority_route` (`0046:462-470`), `public.project_lead_for` (`0046:472-480`), `public.is_project_lead_of` (`0046:482-490`), `public.is_frozen(p_module,p_user)` (`0044:364-372`), `public.claim_window_open(p_user)` (`0044:394-402`), `public.report_cycle_open(p_scholar)` (`0046:452-460`) accept any uuid with no caller check. Any signed-in user can learn another person's role class, PI, freeze state and window state. Add `p_user = auth.uid() or <authority>` to each. |
| L6 | A `private`-visibility leave comment is hidden from its own author | `0015:1668-1691` requires `visibility = 'participants'` or staff; add `author_id = auth.uid()`. |
| L7 | An office/chair can re-point a membership row | `org_memberships_update 0045:803-821` allows office/chair to change `user_id`, `is_primary`, `status`, `effective_to` for any row in their org. Flipping `is_primary` changes that person's `app.active_org_id()` and therefore where their future rows land. Add a guard trigger pinning `user_id`, and require an audited path for `is_primary`/`status`. |
| L8 | `notification_preferences` is keyed `(user_id, category)` while carrying `org_id` | `0048:196-204` — a preference set in one org silently applies to all. Either drop `org_id` (it is not part of the key) or key on `(user_id, org_id, category)`. |
| L9 | `profiles.ssh_public_key` is self-editable | the 0043 guard lists identity fields but not `ssh_public_key` (`0043:296-311`). It is not consumed by provisioning today (`onboarding-admin.ts:912` uses the application row), so this is latent only. Add it to the frozen list. |
| L10 | Doc drift: `MULTI_ORG_SCHEMA.md §8` still lists `is_frozen`, `claim_window_open`, `review_window_open` as org-agnostic | 0050 made all three org-aware (`0050:43-158`). Update the section, and add the two unique-index blockers (H6) and the membership bootstrap (H7) to the runbook. |
| L11 | `prof_groups_read` is a blanket read | `0017:78-79` — `for select to authenticated using (true)`, with no status or org gate, so a suspended JWT can enumerate every group name, description and advisor. Replace with `app.can_access_portal() and (app.is_org_member(org_id) or ...)` once groups get `org_id`, or at minimum `app.can_access_portal()`. |

---

## 3. Must-have gaps (cannot ship a second org without these)

1. **Seat-authority completion (C1, H3, H4, M1, M3).** Policies, guards, helpers,
   UI gates and action gates must all ask the same question. Today the DB asks it
   in three different ways.
2. **Org id on the write path (M2).** A session-scoped active org (GUC or
   explicit column) is required before `setup_org()` can be used for real.
   Otherwise every write of a multi-org member lands in their primary org.
3. **Org-scoped unique keys (H6).** `claim_cycles` and `ta_incharge`.
4. **Membership bootstrap (H7)** for every profile-creating path, so
   `org_memberships` really is the authority.
5. **No RLS test suite.** `AGENTS.md` ("Definition of done") requires allow **and**
   deny cases, and `docs/MULTI_ORG_SCHEMA.md §9` lists validation, but there is no
   `tests/rls/` directory and `vitest.config.mts` only picks up `tests/unit`.
   Nothing in CI would catch C1, C2, H1–H6: they are all SQL semantics that no
   TypeScript unit test exercises. Minimum suite: one file per critical domain
   (leave, claims, org/seat, audit, exports) with two roles each (seat-only vs
   global-only) asserting `0 rows` / `42501` on the deny side.
6. **A single owner for "who is office/chair"**. `app.is_org_office`,
   `app.is_org_chair`, `app.can_manage_org`, `session.isOrgOffice`,
   `canManageOrg()` and `hasAnyRole(...)` are five answers to one question. Pick
   one (the SQL function) and make the rest call it.

---

## 4. Improvements

1. **Make authority a single SQL surface.** Add `app.is_office_for(p_org)` /
   `app.is_chair_for(p_org)` and use them in every `has_any(['office','chair'])`
   site; delete the global-role predicates from the 25 policies listed in C1.
2. **Failure messages.** The claim guard, the leave guard and the org transfer
   functions raise English sentences (`42501`) that the actions surface raw
   (`claims.ts:533`, `leave.ts:493`). Wrap them in a stable SQLSTATE/message pair
   (`CQST_DENIED: …`) so the UI can translate instead of printing Postgres text.
3. **`writeAudit` as the only audit writer.** One definer RPC that takes
   `(action, entity_type, entity_id, before, after, org_id?)`, derives the actor,
   validates `action` against a check-table, and refuses a client-supplied
   `actor_id` (H5).
4. **Freeze semantics documentation.** `is_frozen` freezes on `frozen_at` *or*
   after grace (`0050:56`), so setting `frozen_at` on a window that has not
   started still freezes (`starts_at <= now()` guards it, but a window whose
   `starts_at` is in the past and `frozen_at` set freezes retroactively). Document
   the three states (open / frozen / closed) in `docs/ORDINANCE.md`, and expose
   them on `/admin/operations` so the office can see why a submission is denied.
5. **Deterministic `audit_log` ordering.** `order by id desc` is correct, but the
   chain also relies on `created_at` inside the hash (`0050:187`). Two inserts in
   the same transaction share `now()`, so a re-verifier must use `id`, not time.
   Add a `comment on column audit_log.created_at` stating that.
6. **`claimed_at/claimed_by` (0043:1069-1071) are written by nobody.** The email
   outbox drain claims by updating the row (`queue.ts:219-241`). Either use the
   lease columns or drop them — an unused lease looks like protection that is not
   there.
7. **Column-level grants for `profiles`.** The table carries `phone_enc`,
   `bank_*`, `address_enc`, `emergency_contact_enc`, `date_of_birth`,
   `blood_group`. RLS is row-level only; the office can read those columns for
   their org today (the guard only prevents *writing* them, `0043:312-327`). A
   `security definer` view (`directory`, which already exists and excludes them)
   should be the only way non-owners read a profile; revoke `select` on the
   sensitive columns from `authenticated` and grant the safe view instead.
8. **`storage.objects` is partly unscoped.** `documents_read` and `receipts_read`
   still let any global office/chair read any object (`0015:1950-2004`), and
   `avatars` is a public bucket (`0006:15`) so its policy is decorative. Give
   documents/receipts an org predicate via the first path segment → profile →
   org, or move to short-lived signed URLs minted in a server action (as
   `records` already does, `0006:109-118`).

---

## 5. Optimizations

1. **Constant-fold the authority helpers.** Every row of a large result evaluates
   `app.has_any(array[...])` → `app.roles()` → `app.can_access_portal()` →
   `has_active_student_access()` (3 nested scans of `profiles`/`user_roles`). Wrap
   the constant calls as `(select app.has_any(...))` in the hot policies
   (`leave_requests_select`, `claims_select`, `profiles_select`,
   `hall_bookings_read`, `notifications_select`, `audit_log_select`) so the
   planner evaluates them once per statement (InitPlan) instead of per row.
2. **Missing composite indexes** matching the actual predicate order:
   - `audit_log (org_id, created_at desc, id desc)` — `/admin/audit` filters by
     org and orders by both; today it scans `audit_log_pkey` backwards.
   - `leave_requests (org_id, status, starts_on)` — RLS adds `org_id` to every
     list query.
   - `claims (org_id, status, incurred_on)` — export + queue.
   - `hall_bookings (org_id, starts_at)` — the directory view filters by org.
   - `org_memberships (org_id, status, effective_to)` for `is_org_member`.
3. **`notifications (user_id, read_at)` exists; add `(org_id, read_at)`** for the
   RLS-inside query (`0048:151` adds an org predicate the index does not cover).
4. **`session.ts` issues 6 queries per request** (`profiles`, `user_roles`,
   `org_role_seats`, AAL, flag, then orgs + seats again inside `getActiveOrg`).
   `getActiveOrg` re-reads `org_units` and `org_memberships` that `listMyOrgs`
   already read (`src/lib/org.ts:95-148,210-231`). Fold into one cached read.
   `org_role_seats` is read without an `org_id` filter and relies on RLS; with
   many orgs that is a full live-seat scan per request.
5. **`app.set_audit_hash` holds a global advisory lock for every audit insert**
   (`0050:170`). During a bulk onboarding approval (dozens of audit rows) this
   serialises the whole table. Per-org chaining (M7) removes both the lock
   contention and the verification gap.
6. **Onboarding export loads 5000 rows and then a second `profiles` query**
   (`route.ts:193-231`); use a single join through a view.
7. **`app.roles()` sorts with `order by role_key`** on every call
   (`0015:63`). The sort is unnecessary (callers use `= any` / `&&`); drop it.

---

## 6. Domain completeness

Measured against the DB contract this repo sets for itself (RLS + org predicate +
seat authority + a verified test).

| Domain | Tables | RLS on/forced | org-scoped | Seat-aware authority | Complete |
| --- | --- | --- | --- | --- | --- |
| Org model (`org_units`, `org_memberships`, `org_role_seats`) | 3 | 3/3 | 3/3 | n/a (is the model) | **85%** — missing membership bootstrap, primary-org switch, guard on `user_id` |
| Leave | 7 | 7/7 | requests yes; approvals/comments/attachments/balances/delegations no | reads yes, decisions no | **60%** — H2, H4, M5, M6 |
| Claims | 3 | 3/3 | claims yes; items/approvals partly | writes yes, guard no | **65%** — H3, M6, H1 |
| Cycles / freeze | 4 (`freeze_windows`, `claim_cycles`, `review_cycles`, +0044 TA) | 4/4 | 4/4 | yes (0052) | **55%** — H1 fail-open, H6 unique keys |
| Campus operations (bookings, rooms, meetings, minutes) | 7 | 7/7 | bookings yes; the rest no | no | **35%** |
| Notifications | 4 | 4/4 | 3/4 | self-only (correct) | **80%** — L2, L8, M8 |
| Audit | 1 | 1/1 | yes | yes | **55%** — H5 forgeable insert, M7 chain split |
| Onboarding / student access | 2 + 2 | 4/4 | yes | yes | **75%** — H7, C2 export |
| Committees / reports / TA | 6 | 6/6 | no | partly (0052 reports) | **40%** |
| Projects / compute / provisioning | 5 | 5/5 | resources/compute only | no | **30%** |
| Email ledger | 8 | 8/8 | no | no | **25%** (deliberately deferred, documented) |
| Directory / storage | 2 views + 4 buckets | n/a | directory yes, objects partly | no | **55%** |
| **Overall** | **90 tables** | **100%** | **28% carry `org_id`; ~41% of tenant-scoped tables have an org predicate on every policy** | **~45% of policy surfaces, 68% of action call sites (77 seat-aware refs vs 37 global-role refs)** | **~55%** |

Read that last row carefully: the *safety* of single-org CQST is high (RLS is
complete and forced), the *generality* of the authority model is about half done.
The numbers are derived from the 90 `create table` statements, the final policy
map (277 policies after applying every `drop policy` in order), and a count of
`canManageOrg|isOrgOffice|isOrgChair` (77) against
`hasAnyRole(session.roles, [...'office'|'chair'])` (37) in `src/**`.

---

## 7. Graph insight (from `graphify-out/GRAPH_REPORT.md`)

- **`createAdminClient()` is a god node with 210 edges spanning ~60 communities**
  — it touches every second feature. That is the structural reason C2 (and M8)
  are possible: the service role is a routine, not an exception. 62 files call
  it, with `email/notify.ts` (11), `actions/groups.ts` (10), and
  `actions/{committees,onboarding-admin,onboarding,progress}.ts` (8 each) at the
  top. The DB cannot defend a path that never passes through RLS; each of those
  call sites needs the org predicate the export routes lack.
- **The graph shows two authority hubs that should be one**:
  `hasAnyRole()` (117 edges) and `requirePageAccess()` (180) on the legacy side,
  versus `canManageOrg`/`OrgAuthorityFacts` (community 68) and
  `getActiveOrg`/`listMyOrgs` (community 70) on the seat side. Community 4
  (leave/advisor helpers) and community 53 (claim authority) sit on the
  legacy side; community 52 (admin authority) and 119 (org seat) on the new side.
  The split is measurable in the graph, not just in the SQL — C1 is the same
  fracture seen from two directions.
- **`getSession` (138 edges) is the natural enforcement point** for the UI half
  of C1/H4: it already computes `isOrgOffice`/`isOrgChair` per org
  (`session.ts:212-241`) and exposes them; the call sites simply do not use them.
- **Community 121 (`nextChainHash`/`verifyChain`)** is the JS hash chain, not the
  DB `audit_log` chain. The graph has no node linking the two verifiers, which
  matches the finding that there is no test or page that verifies the SQL chain
  end to end — only the JS unit test.
- **Community 91 is the migration test harness**, and it only reads/writes the
  migration files (`walk()`, `migrationPath`, `sql`); there is no RLS behaviour
  test in the graph at all. Confirms must-have gap 5.

---

## 8. Suggested regression tests (so the above stay fixed)

1. Seat-only chair/office: approve a leave at stage 2, decide a claim, publish an
   announcement, grant a `phd` role → **allow**; then transfer the seat and assert
   the old holder is **denied** on the same five calls (C1, H3, H4, M3).
2. `claim_window_open` on 31 Dec / 1 Jan with a closed prior-year cycle → `false`
   (H1).
3. Insert `leave_approvals` with `stage = 1` on a `chair_review` request →
   `42501` (M5).
4. `authenticated` insert into `audit_log` → denied (H5).
5. Two orgs: `claim_cycles` row per org, TA incharge per org → both insert (H6);
   export as org-A office → zero org-B rows (C2).
6. `is_advisor_delegate_for` with `status='pending'` → false (H2).
7. Delete an auth user with a leave history → either restricted or the history is
   anonymised, never silently removed (M4).
