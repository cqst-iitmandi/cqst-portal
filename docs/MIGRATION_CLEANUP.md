# Migration cleanup plan (0001 → 0047)

Status: **plan plus implementation and snapshot.** The audit below is unchanged.
Section 8 records what shipped on `fix/deep-audit-p0` - the generator, the
`supabase/baseline/` snapshot at head `0082`, the static checks and this
documentation. No existing migration was edited, renamed, renumbered or deleted
for this work.

Branch audited: `feature/cqst-standalone`, head commit `25fe99d`
(`feat: multi-org session, PI/guide authority, freeze enforcement, org admin fixes`).
Head at audit time was `0047`; the chain has since moved on (§8.1). The applied
history, not this document, remains the authority on what production has run.

---

## 0. Scope, method and headline numbers

### 0.1 What was audited

Every file in `supabase/migrations/`, read end to end or, for the three largest,
by section plus a full pass over every `create` / `drop` statement.

| Measure | Value |
| --- | --- |
| Migration files | 46 (`0001`–`0047`, **no `0004`**) |
| Total lines | 15,989 |
| Total size | ~560 KB |
| `create table` statements | 86 (86 distinct tables) |
| `create policy` statements | 491 |
| `drop policy` statements | 318 |
| **Distinct policies in the final state** | **253** |
| `create [or replace] function` statements | 161 |
| **Distinct functions in the final state** | **113** |
| `create [unique] index` statements | 154 |

The chain is 2.4× longer than the schema it produces: 491 policy definitions
collapse to 253 live ones, and 161 function definitions to 113.

### 0.2 In-flight work that invalidates this snapshot

The working tree is **not clean**. `git status --short` shows two untracked
migrations that are newer than `0047`:

```
?? supabase/migrations/0048_notifications.sql
?? supabase/migrations/0049_student_access.sql
```

They matter to this plan because they **supersede objects audited here**:

- `0049_student_access.sql:252` redefines `app.can_access_portal()` and
  `0049:274` redefines `app.is_member()`. Those two functions are called by
  essentially every policy in `0002`, `0015`, `0043`, `0045` and `0046`. One
  migration after `0047`, the entire permission baseline changes.
- `0049:299` re-creates `public.directory`, superseding `0045:2534` (and
  `0002:1172`, `0015:1249`).
- `0048_notifications.sql:137`, `:146`, `:160` redefine `notifications_select`
  / `_update` / `_delete`, superseding `0002:1017–1026` and `0015:2537–2548`.

**Consequence for this plan:** the baseline in §3 must be cut at a *frozen*
head, not at `0047`. §3.5 gives the cut rule. Any baseline written today against
`0047` would be wrong the moment `0048`/`0049` are committed. The rest of this
document audits `0001`–`0047` as instructed and flags every place `0048`/`0049`
already overturns a conclusion.

### 0.3 Verdict vocabulary

| Verdict | Meaning |
| --- | --- |
| **LIVE** | Contributes at least one object to the final schema. Required for a fresh install. |
| **PARTIAL** | The file's DDL survives but its policies/functions are all superseded, or vice versa. |
| **DEAD** | Every object it creates is redefined or dropped later. Archivable for new installs. |
| **SEED** | Its only remaining effect is reference data. |
| **DELETED** | `0004`. Described in §5.3. |

---

## 1. Inventory: migration by migration

### 1.1 Foundation: `0001` – `0016`

| File | Lines | What it creates / changes | Live objects today | Verdict |
| --- | --- | --- | --- | --- |
| `0001_schema.sql` | 1564 | 5 enums (`:32`, `:34`, `:48`, `:50`, `:52`, `:54`), 46 tables (`:60`–`:966`), 48 indexes, `app.set_updated_at` `:981`, `app.roles` `:999`, `app.current_roles` `:1012`, `app.next_ref` `:1030`, `app.academic_year_for` `:1053`, `app.set_leave_ref` `:1070`, `app.compute_leave_days` `:1086`, `app.leave_balance_bucket` `:1119`, `app.sync_leave_balance` `:1139`, `app.approval_signature` `:1220`, `app.set_approval_signature` `:1253`, `app.set_email_hash` `:1281`, `app.set_audit_hash` `:1319`, `app.guard_last_super_admin` `:1357`, `app.guard_profile_status` `:1399`, `app.guard_profile_columns` `:1441`, all triggers `:1500`–`:1564` | All tables/enums/indexes/triggers. 11 of 16 functions survive. Superseded: `roles` (→`0015:52`), `academic_year_for` (→`0015:511`), `compute_leave_days` (→`0027:19`), `sync_leave_balance` (→`0015:1015`), `guard_profile_columns` (→`0015:1265`→`0043:280`) | **LIVE** |
| `0002_rls.sql` | 1191 | 46 `enable row level security` + 46 `force row level security` (`:380`–`:471`), 105 policies, 19 helper functions, `public.directory` `:1172`, `revoke update, delete on audit_log` `:1153` | RLS block `:380`–`:471` (essential), 9 policies (`email_messages_select` `:734`, `email_attachments_select` `:738`, `event_occurrences_select` `:795`, `event_speakers_select` `:804`, `event_reminders_select` `:830`, `conference_approvals_select` `:882`, `conference_budget_lines_select` `:890`, `travel_itineraries_select` `:911`, `announcement_targets_select` `:977`), `app.my_email` `:32`, `app.is_delegate_for` `:115` | **PARTIAL** — 96 of 105 policies are dead; the RLS block and 9 policies are load-bearing |
| `0003_functions.sql` | 236 | `public.leave_balance_for` `:18`, `public.dashboard_summary` `:83`, `public.verify_approval_chain` `:157` | None — all three redefined (`0032:73`/`0046:798`, `0015:605`, `0015:674`) | **DEAD** (see §3.3) |
| `0004_scheduling.sql` | — | Deleted in commit `c041f50`. Created `app.invoke_cron`, `app.cron_health`, two `cron.schedule` calls | Nothing — no reference in `supabase/` or `src/` | **DELETED** (§5.3) |
| `0005_push.sql` | 47 | `public.push_subscriptions` `:6`, 5 policies `:24`–`:42` | Table only. All 5 policies redefined at `0015:2511`–`2532`, and `push_select_admin` dropped at `0043:975` | **PARTIAL** |
| `0006_storage.sql` | 119 | 4 buckets `:13`–`:26` (`avatars`, `documents`, `receipts`, `records`), 11 `storage.objects` policies `:30`–`:111` | Buckets. All 11 policies redefined at `0015:1918`–`2025` | **PARTIAL** |
| `0007_claims.sql` | 186 | `public.claim_status` `:13`, `claims` `:20`, `claim_items` `:43`, `app.set_claim_ref` `:63`, `app.sync_claim_total` `:88`, 7 policies | Tables + both functions. All 7 policies superseded (`0045:1235`–`1347`, `0045:1879`–`1931`) | **PARTIAL** |
| `0008_profile_states.sql` | 12 | `alter type profile_status add value 'on_hold'` `:8`, `'blocked'` `:9` | Both enum values (used by `0015:33`, `0045:679`) | **LIVE** |
| `0009_on_behalf.sql` | 104 | Proxy-request columns (`raised_by`, `on_behalf_of`) + 2 policies `:71`, `:85` | Columns. Both policies superseded (`0045:1256`, `0045:1904`) | **PARTIAL** |
| `0010_leave_flow_rooms_meetings.sql` | 339 | `app.can_approve_leave` `:15`, `rooms` `:104`, `room_blocks` `:122`, `hall_bookings` `:136`, `meetings` `:196`, `meeting_invitees` `:213`, `app.set_hall_ref` `:171`, `app.set_meeting_ref` `:226`, **room seed `:114`–`116`** (`Common Hall`, `Seminar Room`), 17 policies | 5 tables, both ref functions, the room seed. `can_approve_leave` superseded (→`0046:512`). Most policies superseded | **PARTIAL** (contains the only `rooms` seed) |
| `0011_policy_fixes.sql` | 72 | 4 project policies `:16`–`:55` | None — all four redefined at `0015:2329`–`2389` | **DEAD** |
| `0012_leave_delegate_fix.sql` | 18 | One policy, `leave_requests_update_decision` `:11` | None — redefined `0015:1615`, `0024:134`, `0045:1204` | **DEAD** |
| `0013_leave_select_returning.sql` | 49 | 2 policies `:21`, `:34` | None — redefined `0015:1566`, `0015:1630`, `0045:1141` | **DEAD** |
| `0014_mtech_role_profile_fields.sql` | 26 | `roles` row `mtech` `:9`, `profiles.joined_on` `:23` | Both. `mtech` is also in `seed.sql:29` | **SEED** + column |
| `0015_rbac_and_ordinance_alignment.sql` | 2776 | The real permission layer: 34 functions (`:22`–`:1265`), 129 policies (all `drop … if exists` + `create`), `profiles` expansion, `directory` `:1249`, ordinance columns, leave_types seed `:965`, `app_settings` seed `:941`, chair transfer `:820` | `app.is_advisor_delegate_for` `:156`, `app.academic_half_for` `:527`, `guard_hall_booking_room_block` `:2042`, `guard_announcement_fields` `:2206`, the ordinance DDL, the seeds. ~88 of 129 policies survive | **LIVE** (largest single contributor) |
| `0016_account_corrections.sql` | 36 | `one_live_chair` unique index `:10`, data cleanup `:15`–`:33` | Nothing — index **dropped at `0047:40`** | **DEAD** |

### 1.2 Feature buildout: `0017` – `0042`

| File | Lines | What it creates / changes | Live objects today | Verdict |
| --- | --- | --- | --- | --- |
| `0017_profile_groups_verification.sql` | 93 | `prof_groups` `:11`, `claims.kind` index `:72`, 2 policies | Table, index, `prof_groups_read`/`_write` | **LIVE** |
| `0018_booking_advisor_approval.sql` | 35 | `postdoc` role `:27`, `hall_bookings_update_advisor` `:11` | `postdoc` role. Policy redefined `0043:641`, `0045:1431` | **SEED** |
| `0019_claims_postdoc_bloodgroup_view.sql` | 55 | `blood_group` column `:30`, **`public.my_guides` view `:37`**, `claims_insert` `:8` | Column. View is **unused** (§4.2). Policy superseded | **PARTIAL** |
| `0020_booking_policy_alignment.sql` | 38 | 2 hall policies `:12`, `:29` | None — redefined `0043:625`, `0045:1378`, `0045:1411` | **DEAD** |
| `0021_chair_prof_exclusive.sql` | 56 | `app.enforce_chair_prof_exclusive` `:9` + trigger `:46` | **Live and still binding** (§4.3) | **LIVE** |
| `0022_claim_routing.sql` | 73 | `claim_approvals` `:15`, 3 policies | Table + `claim_approvals_read` `:36` | **PARTIAL** |
| `0023_claim_approval_constraints.sql` | 17 | Drops `unique (claim_id, stage)`, adds grants | Live | **LIVE** |
| `0024_rbac_postdoc_resources_manager_fixes.sql` | 203 | `resources_manager` role `:11`, `postdoc` in leave_types `:26`, `can_approve_leave` `:56`, 4 policies | Role, leave_types update. `can_approve_leave` superseded `0043:213`→`0046:512`; policies superseded | **SEED** |
| `0025_tickets_resources_compute_mom_events.sql` | 500 | `tickets` `:13`, `ticket_comments` `:32`, `booking_invites` `:129`, `resources` `:200`, `resource_requests` `:217`, `compute_jobs` `:307`, `meeting_minutes` `:376`, 19 policies | All 7 tables, 8 live policies (`booking_invites` ×3, `compute_jobs` ×3, `meeting_minutes` insert/update) | **LIVE** |
| `0026_calendar_tasks_chat_resources_mfa.sql` | 214 | `academic_calendar_items` `:26`, `workspace_tasks` `:59`, `chat_channels` `:169`, `chat_messages` `:181`, `resources.category` check `:162`, `feature_flags` seed `:15`, MFA flag `:11` | All 4 tables, category constraint, seeds, `academic_calendar_*` policies | **LIVE** |
| `0027_audit_fixes.sql` | 432 | `compute_leave_days` `:19`, `transfer_chair` `:61`, `chat_channel_members` `:293`, 9 helper functions `:167`–`:410`, 13 policies | `chat_channel_members` + 3 policies, 7 helper functions (`can_view_meeting`, `can_manage_meeting`, `meeting_is_scheduled`, `can_invite_role`, `can_view_chat_channel`, `chat_creator_membership`, `can_manage_chat_channel`). `transfer_chair` superseded `0043:732`→`0047:54` | **LIVE** |
| `0028_insert_returning_policies.sql` | 71 | 9 policies (INSERT…RETURNING fix) | 3 survive: `events_select` `:21`, `conference_requests_select` `:58`, `projects_select` `:26`… redefined at `0045` for announcements/meetings/chat/invitations | **PARTIAL** |
| `0029_claims_self_claim_guard.sql` | 28 | `claims_insert` `:11` | None — redefined `0045:1256` | **DEAD** |
| `0030_leave_raise_back_guard.sql` | 89 | `guard_leave_request_update` `:11` | None — redefined `0043:78`→`0046:607` | **DEAD** |
| `0031_public_event_audience.sql` | 45 | `events.audience` value + 2 policies `:17`, `:31` | The audience value. Policies redefined `0045`? No — `events` policies are **not** in `0045`'s redefinition list, so `0031:17`/`:31` are the final definitions | **PARTIAL → LIVE** |
| `0032_project_staff_entitlement.sql` | 137 | `app.default_entitlement` `:14`, `app.set_leave_balance_entitlement` `:40`, `leave_balance_for` `:73` | Both helpers. `leave_balance_for` superseded `0046:798` | **LIVE** |
| `0033_onboarding_and_committees.sql` | 378 | 4 roles (`iphd`, `joint_phd`, `mtech_coursework`, `intern`) `:14`–`:22`, 19 profile columns `:30`–`:50` (incl. `affiliation` `:34`), `onboarding_applications` `:57` with the 5-value affiliation check `:71`, `scholar_committees` `:141`, `scholar_committee_members` `:152`, `scholar_progress_reports` `:173`, `ta_guide_history` `:194`, `server_provisioning` `:209`, `feature_flags` seed `:232`, 13 policies | All 6 tables, 4 roles, profile columns, 9 live policies | **LIVE** (but the affiliation check is superseded — §4.3) |
| `0034_onboarding_form_support.sql` | 99 | `ta_guide_id` `:39`, `prof_groups.code`, `app.set_onboarding_ref` `:39`, `resources_select` with the **`affiliation = 'cqst'` gate** `:74`–`:91` | `set_onboarding_ref`, `prof_groups.code`. The affiliation gate is superseded by `0045:1687` | **PARTIAL** |
| `0035_committee_policy_recursion.sql` | 53 | `app.is_committee_member` `:10`, `app.can_view_committee` `:25`, 2 policies | All live | **LIVE** |
| `0036_onboarding_otp_attempts.sql` | 13 | OTP attempt tracking | Live | **LIVE** |
| `0037_scholar_role_leave_eligibility.sql` | 37 | `leave_types.applicable_roles` update, `leave_requests_insert` `:19` | The data update. Policy redefined `0045:1164` | **PARTIAL** |
| `0038_scholar_role_claim_eligibility.sql` | 30 | `claims_insert` `:10` | None — redefined `0045:1256` | **DEAD** |
| `0039_onboarding_extra_fields.sql` | 21 | Extra applicant columns | Live | **LIVE** |
| `0040_office_requests.sql` | 124 | `office_requests` `:10`, `office_request_supporters` `:36`, `app.set_office_request_ref` `:49`, 6 policies | Tables + function. All 6 policies redefined `0045:1762`–`2061` | **PARTIAL** |
| `0041_bug_reports.sql` | 98 | `bug_reports` `:9`, `app.set_bug_report_ref` `:35`, 3 policies | All live (never redefined) | **LIVE** |
| `0042_compute_pueue_dispatch.sql` | 23 | `compute_jobs.pueue_task_id` / login account columns | Live | **LIVE** |

### 1.3 Hardening and multi-org: `0043` – `0047`

| File | Lines | What it creates / changes | Live objects today | Verdict |
| --- | --- | --- | --- | --- |
| `0043_audit_hardening.sql` | 1203 | 26 numbered fixes. `is_advisor_of` `:34`, `is_chair_delegate` `:53`, `guard_leave_request_update` `:78`, `guard_leave_request_insert` `:178`, `can_approve_leave` `:213`, `guard_profile_columns` `:280`, `guard_claim_columns` `:358`, `guard_workspace_task_columns` `:536`, `guard_resource_request_status` `:669`, `guard_room_block_overlap` `:691`, `transfer_chair` `:732`, `guard_office_request_status` `:846`, `guard_compute_job_update` `:891`, `guard_one_live_chair` `:978`, `consume_rate_limit` `:1079`, `assign_ta_guide` `:1121`; FK fixes `:928`–`:972`; `phone_enc` bytea→text `:1016`; `meetings.room_booking_id` `:1023`; 8 indexes `:1043`–`:1066`; outbox/onboarding leases `:1069`–`:1076`; `returned_at` `:1200` | `is_chair_delegate` `:53` (final), `guard_leave_request_insert`, `guard_profile_columns`, `guard_claim_columns`, `guard_workspace_task_columns`, `guard_resource_request_status`, `guard_room_block_overlap`, `guard_office_request_status`, `guard_compute_job_update`, `consume_rate_limit`, `assign_ta_guide`, all FK/column/index/lease DDL. Superseded: `is_advisor_of`→`0046:85`; `guard_leave_request_update`→`0046:607`; `can_approve_leave`→`0046:512`; `transfer_chair`→`0047:54`; **`guard_one_live_chair` dropped at `0047:39`** | **LIVE** (largest live DDL contributor after `0001`) |
| `0044_cqst_features.sql` | 769 | `btech`/`msc` roles `:37`, `ta_incharge_assignments` `:56`, `ta_duties` `:79`, `freeze_windows` `:163`, `claim_cycles` `:197`, `review_cycles` `:230`, `scholar_progress_reports` review columns `:429`, `chat_reports` `:456`, `app.is_ta_incharge` `:119`, `can_manage_ta` `:143`, `is_frozen` `:251`, `claim_window_open` `:287`, `review_window_open` `:332`, 5 `public.*` wrappers `:364`–`:404`, 19 policies | Every table, `app.is_ta_incharge`, `app.can_manage_ta`, **`app.is_frozen` `:251` (final — never redefined)**, all 5 public wrappers, all 19 policies (none redefined except the 0045 org-scoped rewrite) | **LIVE** |
| `0045_multi_org.sql` | 2578 | `org_units` `:37` + CQST seed `:77`, `org_memberships` `:96`, `org_role_seats` `:152`, `app.guard_org_id` `:513`, `org_id` loop `:538`–`:614`, membership backfill `:634`, seat bootstrap `:706`, 13 org helpers `:209`–`:513`, `transfer_org_seat` `:853`, **61 policy redefinitions** `:1024`–`:2189`, 0044-table rewrites `:2264`–`:2525`, `can_view_leave` `:2198`, `can_view_announcement` `:2226`, `directory` `:2534`, `hall_booking_directory` `:2557` | All 3 new tables, all org helpers, ~27 surviving policies, `hall_booking_directory`, `can_view_announcement`. `can_view_leave` superseded `0046:1156`; `directory` superseded `0049:299` | **LIVE** |
| `0046_authority_freeze.sql` | 1293 | `has_primary_guide` `:42`, `is_primary_guide_of` `:64`, `is_advisor_of` `:85`, `is_advisor_viewer_of` `:97`, 5 project helpers `:125`–`:236`, `leave_authority_route` `:270`, `review_kind_for` `:315`, `claim_window_open` `:340`, `review_window_open` `:386`, `report_cycle_open` `:418`, 4 public wrappers `:452`–`:482`, `can_approve_leave` `:512`, `guard_leave_request_update` `:607`, `leave_applicant_is_faculty` `:715`, `leave_faculty_ids` `:755`, `leave_balance_for` `:798`, 25 policies (`:867`–`:1271`), 5 indexes `:1278`–`:1292` | Everything except the 4 functions superseded by nothing and the 1 policy superseded by nothing — this file is almost entirely final | **LIVE** |
| `0047_org_admin_fixes.sql` | 409 | **Drops** `user_roles_one_chair` trigger `:38`, `app.guard_one_live_chair()` `:39`, `one_live_chair` index `:40`, `transfer_chair(uuid, text)` `:52`. Creates `transfer_chair(uuid, text, uuid)` `:54`, affiliation normalisation `:311`–`:349`, `audit_log_select` `:390` | The 3-arg `transfer_chair`, the affiliation constraint, `audit_log_select` | **LIVE** |

### 1.4 Summary of the cleanup surface

| Group | Files | Lines | Share |
| --- | --- | --- | --- |
| **DEAD** — every object redefined or dropped later | `0003`, `0011`, `0012`, `0013`, `0016`, `0020`, `0029`, `0030`, `0038` | 1,055 | 6.6% |
| **PARTIAL** — DDL lives, control layer dead | `0002`, `0005`, `0006`, `0007`, `0009`, `0010`, `0019`, `0022`, `0028`, `0031`, `0034`, `0037`, `0040` | 4,169 | 26.1% |
| **SEED** — only reference data remains | `0014`, `0018`, `0024` | 265 | 1.7% |
| **LIVE** | the remaining 21 files | 10,500 | 65.7% |

---

## 2. Superseded and obsolete objects

### 2.1 Functions: final definition and dead predecessors

| Function | Dead definitions (file:line) | **Final definition** | Notes |
| --- | --- | --- | --- |
| `app.is_advisor_of` | `0002:97`, `0015:138`, `0043:34` | **`0046:85`** | Final requires `aa.status = 'accepted'` **and** `aa.is_primary`. `0043:34` required only `accepted` (any guide). `0015:138` required neither. |
| `app.guard_leave_request_update` | `0015:1167`, `0030:11`, `0043:78` | **`0046:607`** | Final relaxes the stage-1→approved rule for a project PI (`0046:682`) and adds the freeze interaction via the restrictive policies (`0046:1200`). |
| `app.can_approve_leave` | `0002:178`, `0010:15`, `0015:222`, `0024:56`, `0043:213` | **`0046:512`** | Final derives the chain from `app.leave_authority_route()` (`0046:270`) instead of inlining role checks. |
| `public.transfer_chair` | `0015:820`, `0027:61`, `0043:732` | **`0047:54`** (3 args) | 2-arg signature explicitly dropped at `0047:52` so `{p_target, p_reason}` binds through the default `p_org`. `0043:732` was the last version gated on `p.affiliation = 'cqst'` (`0043:773`). |
| `app.is_chair_delegate` | `0002:134`, `0015:179` | **`0043:53`** | Final honours a scoped delegation rather than institute-wide chair power. |
| `app.can_view_leave` | `0002:155`, `0015:200`, `0045:2198` | **`0046:1156`** (built dynamically at `0046:1139`–`:1184`) | Final adds co-guide and project-PI reads and **conditionally** injects the `org_id` predicate (`0046:1143`–`1153`). See the ordering hazard in §3.4. |
| `app.can_view_announcement` | `0002:287`, `0015:366` | **`0045:2226`** | Org-scoped. |
| `app.guard_profile_columns` | `0001:1441`, `0015:1265` | **`0043:280`** | |
| `app.sync_leave_balance` | `0001:1139` | **`0015:1015`** | |
| `app.compute_leave_days` | `0001:1086` | **`0027:19`** | |
| `public.leave_balance_for` | `0003:18`, `0015:541`, `0032:73` | **`0046:798`** | |
| `public.dashboard_summary` | `0003:83` | **`0015:605`** | |
| `public.verify_approval_chain` | `0003:157` | **`0015:674`** | |
| `app.leave_applicant_is_faculty` | `0015:742` | **`0046:715`** | |
| `app.leave_faculty_ids` | `0015:781` | **`0046:755`** | |
| `app.claim_window_open` | `0044:287` | **`0046:340`** | Adds `c.frozen_at` handling. |
| `app.review_window_open` | `0044:332` | **`0046:386`** | Adds `r.frozen_at` handling. |
| `app.guard_claim_columns` | `0015:1760` | **`0043:358`** | |
| `app.roles` / `app.academic_year_for` / `app.is_member` / `app.has_role` / `app.has_any` / `app.rank` / `app.can_grant_role` / `app.is_delegate_for` / `app.is_project_lead` / `app.can_view_project` / `app.can_view_email` / `app.can_view_event` / `app.can_manage_event` / `app.can_view_conference` / `app.can_approve_conference` | `0001`, `0002` | `0015` (all), plus `0049:252`/`0049:274` for `can_access_portal`/`is_member` (in-flight) | `0002`'s 19 helpers are an earlier draft of `0015`'s 34. |

**Dropped outright (no final definition):**

| Object | Created | Dropped | Consequence |
| --- | --- | --- | --- |
| `app.guard_one_live_chair()` | `0043:978` | `0047:39` | Global one-chair rule retired. |
| `trigger user_roles_one_chair` | `0043:1002`–`1005` | `0047:38` | |
| `index public.one_live_chair` | `0016:10` (comment `0016:35`) | `0047:40` | Replaced by `org_role_seats_one_open_idx` `0045:179` + `org_role_seats_no_overlap` `0045:188`. |
| `policy push_select_admin` | `0005:42`, `0015:2532` | `0043:975` | Office can no longer read push secrets. |
| `constraint onboarding_applications_affiliation_check` (5-value enum) | `0033:71` | `0047:321`–`330` (dropped by definition, then re-added at `0047:343` as a code-shape check) | |
| `policy resources_select` (affiliation gate) | `0034:74`–`91` | `0045:1686` | See §2.3. |
| `unique (claim_id, stage)` on `claim_approvals` | `0022` | `0023` | Intentional (0023 header). |

### 2.2 Policies: the churn table

The eight most-redefined policies. Each line is a full `drop … if exists` +
`create` cycle, i.e. only the last one is executed state.

| Policy | Definitions (file:line) | Executed |
| --- | --- | --- |
| `claims.claims_insert` | `0007:125`, `0009:71`, `0015:1815`, `0019:8`, `0029:11`, `0038:10`, `0045:1256` | **`0045:1256`** |
| `leave_requests.leave_requests_insert` | `0002:626`, `0010:67`, `0015:1581`, `0024:33`, `0037:19`, `0045:1164` | **`0045:1164`** |
| `leave_requests.leave_requests_update_decision` | `0002:644`, `0010:96`, `0012:11`, `0015:1615`, `0024:134`, `0045:1204` (`0046:867` adds a sibling) | **`0045:1204`** + `0046:867` |
| `hall_bookings.hall_bookings_insert` | `0010:281`, `0015:2097`, `0020:12`, `0043:625`, `0045:1378` | **`0045:1378`** |
| `audit_log.audit_log_select` | `0002:1089`, `0015:2736`, `0045:1801`, `0047:390` | **`0047:390`** |
| `claim_approvals.claim_approvals_insert` | `0022:46`, `0043:336`, `0045:1935`, `0046:894` | **`0046:894`** |
| `resources.resources_select` | `0025:244`, `0034:75`, `0045:1687` | **`0045:1687`** |
| `profiles.profiles_select` | `0002:481`, `0015:1297`, `0045:1026` | **`0045:1026`** |

`0002_rls.sql` is the clearest artefact: 105 policies, 96 dead. `0015` was a
wholesale rewrite of `0002`, executed 3 hours later the same evening.

### 2.3 The `resources_select` affiliation gate — exact history

This is the item called out in the brief, and it is a clean three-generation
example of a CQST-only rule being replaced by an org rule.

1. **`0025:244`** — first definition: role/scope only, no affiliation.
2. **`0034:74`–`91`** — adds a hard link to a five-value enum column:

   ```sql
   and exists (
     select 1 from public.profiles p
     where p.id = auth.uid() and p.affiliation = 'cqst'
   )
   ```

   Right for a single-centre portal: SPS/SCEE/SMSS logins must not read CQST's
   lab and GPU inventory.
3. **`0045:1686`–`1698`** — replaces the affiliation test with membership:

   ```sql
   and (app.has_role('super_admin') or app.is_org_member(resources.org_id))
   ```

**Status: dead.** `0034:74-91` never runs. `profiles.affiliation` is no longer
read by any policy after `0045`; it survives only as a display/profile field and
as a `guard_profile_columns` lock (`0043:302`) — see §4.3.

---

## 3. Consolidation proposal

### 3.1 Shape

Two artefacts, one history:

```
supabase/migrations/
  0001 … 00NN          ← unchanged, forward-only, still the production path
  00NN+1_baseline_guards.sql   ← only if a post-baseline fix is needed
supabase/baseline/
  0001_schema.sql      ← squashed, new deployments only
  0002_seed_reference.sql
```

- **Production keeps the linear chain.** Applied migrations are never edited,
  renumbered, squashed in place or deleted. `supabase migration list` on the
  deployed project must stay a prefix of this directory.
- **New installs never replay 46 files.** They apply
  `supabase/migrations/0001 … 00NN` *or* `supabase/baseline/*`, never both.
  `supabase/config.toml:18-20` points `db.seed` at `./seed.sql`; the baseline
  directory is operator-applied, not auto-applied, precisely so a fresh
  `db reset` cannot run two competing schemas.

Rationale: `0002` alone is 1,191 lines of dead policy, and `0003`, `0011`,
`0012`, `0013`, `0016`, `0020`, `0029`, `0030`, `0038` contribute **nothing** to
the final schema. A replay is 6.6% pure dead weight and 26% half-dead.

### 3.2 Baseline section order

Build the baseline by *state*, not by file. Six sections, in this order. Each
section names the source files it must merge, and the merges that are not
mechanical.

**B1 — Types, extensions, core tables, hash chain.** Source: `0001` (all),
`0002:380`–`471`, `0008:8`–`9`, `0007:13`.

- `0001:32`–`54` enums, then the two `add value` statements from
  `0008:8`–`9` folded into the `profile_status` literal
  (`active, on_hold, blocked, suspended, alumni`). One enum, not three
  statements.
- All 46 `0001` tables, with the column changes applied in place rather than
  altered afterwards:
  - `phone_enc` / `bank_account_enc` as **`text`** (`0043:1016`–`1020`). Do not
    reproduce the `bytea` → `encode(...,'escape')` conversion.
  - `profiles`: `joined_on` (`0014:23`), the 19 columns from
    `0033:30`–`50` **without** the `affiliation` check (`0033:71`); use the
    final code-shape check from `0047:343`–`344` directly.
  - `meetings.room_booking_id` (`0043:1023`), `claims.returned_at`
    /`resubmitted_at` (`0043:1200`), `email_outbox.claimed_at/by`
    (`0043:1069`), `onboarding_applications.approval_claim_at/by` (`0043:1074`),
    `compute_jobs` pueue columns (`0042`).
- All FKs as final: the `on delete set null` / `cascade` corrections from
  `0043:928`–`972` go **into the `create table`**, not into a later `alter`.
- The hash-chain trio (`0001:1220`, `:1253`, `:1319`) verbatim, including
  `pg_advisory_xact_lock` at `0001:1328`. Never re-derive.

**B2 — Indexes and constraints, final form only.** Source: `0001`, `0007:39`,
`0010:168`, `0017:72`, `0022:26`, `0025`, `0026`, `0032:55`, `0033:52`,
`0043:1043`–`1066`, `0045:172`–`193`, `0046:1278`–`1292`.

- Fold `alter table … drop constraint if exists … add constraint` from
  `0043:1008`–`1013` (committee uniqueness) into the table definition.
- `org_role_seats` exclusion constraint (`0045:187`–`193`) as the single
  source of the one-live-seat rule. **Do not** carry `one_live_chair`
  (`0016:10`) or `user_roles_one_chair` (`0043:1002`) at all.

**B3 — Helper functions, final body only.** Source: the winner of every row in
§2.1, plus the org helpers `0045:209`–`504`.

- Write each function **once**, at its final body.
- `app.can_view_leave`: the final body is the one built at
  `0046:1139`–`1184`, but in a baseline the `org_id` column always exists, so
  emit the **`v_org` non-empty branch only** (`0046:1150`–`1152`). The
  `information_schema` probe and the `execute format(...)` wrapper are
  chain artefacts, not design.
- Keep the `app` / `public` split exactly as today: `app.*` is RLS-internal and
  not exposed by PostgREST (`0045:205`); `public.*` wrappers exist for server
  actions (`0044:361`–`412`, `0046:452`–`482`). Preserve both sets — dropping
  the wrappers would force the rules back into TypeScript.
- Fold `0008` enum usage and `app.guard_org_id` (`0045:513`) together with the
  helpers.

**B4 — RLS: `enable` + `force`, then 253 policies, once each.** Source: the
executed winner of every §2.2 row, plus `0002:380`–`471` (46 tables), plus the
new tables from `0005:6`, `0007:20`, `0010:104`–`213`, `0017:11`, `0022:15`,
`0025`, `0026`, `0033`, `0040`, `0041`, `0044`, `0045:37`–`192`.

- `ENABLE` **and** `FORCE` for every table, no exceptions
  (AGENTS.md "Database" row).
- Emit each policy once. The `drop policy if exists` + `create policy` pairs
  collapse to a single `create policy`.
- Restrictive policies (`0046:1193`–`1271`) must be created **after** their
  permissive siblings in the same section so a reader sees the AND order; SQL
  itself does not care.
- Do not reproduce `0002`'s 96 superseded policies, or the 6 intermediate
  versions of `claims_insert`.

**B5 — Views and storage.** Source: `0006:13`–`26` (buckets), `0045:2534`
(`directory`), `0045:2557` (`hall_booking_directory`), `0046:1084`–`1134`
(storage authority reads), `0015:1918`–`2025` (storage policies, final).

- **Drop `public.my_guides`** (`0019:37`) from the baseline. It has zero
  references in `src/` and is dead surface area (§4.2).
- `directory`: use `0049:299` when it lands, else `0045:2534`.
- Re-state the grants (`revoke all … from anon; grant select … to authenticated,
  service_role`) as in `0045:2554`–`2555`, `2573`–`2574`.

**B6 — Reference data.** Source: `0010:114`–`116` (**rooms**), `0014:9`,
`0018:27`, `0024:11`, `0033:14`–`22`, `0044:37` (roles), `0015:941`
(`app_settings`), `0015:965` + `0024:26` + `0037` (leave_types),
`0026:15` + `0033:232` (feature flags), `0045:77`–`90` (**`org_units` CQST**).

- This is the merge with the highest data risk: reference data is currently
  split between six migrations and `supabase/seed.sql`. §5.4 gives the rule.
- `org_units` CQST **must** be in the baseline. `0045:544`–`548` raises
  `'CQST org row is missing; cannot backfill org_id'` if it is absent, and
  `app.default_org_id()` (`0045:209`) returns NULL without it, which silently
  makes `coalesce(app.active_org_id(), app.default_org_id())` NULL for
  service-role inserts.

### 3.3 Archive list — dead for new installs, frozen in history

These nine files can be **excluded from the baseline** and marked archived. They
must stay in `supabase/migrations/` for every existing database.

| File | Why it is safe to skip in a baseline |
| --- | --- |
| `0003_functions.sql` | All 3 functions rewritten in `0015`. |
| `0011_policy_fixes.sql` | All 4 policies rewritten in `0015:2329`–`2389`. |
| `0012_leave_delegate_fix.sql` | Its one policy rewritten 3×. |
| `0013_leave_select_returning.sql` | Both policies rewritten in `0015`/`0045`. |
| `0016_account_corrections.sql` | Its index is dropped by `0047:40`; its data cleanup (delete student chairs) is a one-time repair, not schema. |
| `0020_booking_policy_alignment.sql` | Both policies rewritten `0043`/`0045`. |
| `0029_claims_self_claim_guard.sql` | `claims_insert` rewritten in `0045:1256` (the guard survives inside that body). |
| `0030_leave_raise_back_guard.sql` | `guard_leave_request_update` rewritten `0043:78`→`0046:607`. |
| `0038_scholar_role_claim_eligibility.sql` | `claims_insert` rewritten in `0045:1256` (eligibility survives in the body). |

**Do not archive these, even though their control layer is dead** — they hold
live DDL or live data:

- `0002` (RLS block `:380`–`471`, 9 surviving policies, 2 helpers)
- `0005`, `0006` (tables/buckets)
- `0007`, `0009`, `0010`, `0019`, `0022`, `0028`, `0031`, `0034`, `0037`,
  `0040`

`0016:15`–`33` in particular deletes `chair`/`prof`/`office`/`super_admin`
grants from `%@students.iitmandi.ac.in` accounts. It is a *repair*, not a rule;
a new install must not replay it, but an existing database may need it to have
run. That asymmetry is exactly why the file must stay in history.

### 3.4 Dependency order for `0043` → `0047`

The brief asks for the exact order. It is **`0043` → `0044` → `0045` → `0046` →
`0047`**. Two edges are hard, and one of them fails *silently* in reverse —
which is why the order must never be rearranged to "tidy up" the numbering.

| Edge | Type | Evidence |
| --- | --- | --- |
| `0043` → `0044` | none | `0044` adds tables only. |
| `0044` → `0045` | **soft** | `0045:2264`–`2525` wraps every 0044-table policy in `if to_regclass(...) is not null`. Reverse order would leave the 0044 policies un-scoped, not broken. |
| `0045` → `0046` | **HARD — silently wrong in reverse** | `0046:1139`–`1184` builds `app.can_view_leave` by probing for `leave_requests.org_id`. If `0046` runs before `0045`, the probe fails, `v_org` stays empty, and `can_view_leave` is created **without the org predicate**. No error; a leak. |
| `0046` → `0047` | soft, but `0045` → `0047` is **hard** | `0047:38`–`40` use `drop … if exists`, safe either way. But `0047:269`–`293` writes `audit_log.org_id`, which only exists after `0045:561`. |
| `0043` → `0047` | soft in SQL, hard in intent | `0047:40` drops `public.one_live_chair` (created `0016:10`) and `0047:39` drops `app.guard_one_live_chair()` (created `0043:978`). Both `if exists`, so the drop is safe — but the retirement is only meaningful if both existed first. |
| `0044` → `0046` | **HARD** | `0046:1194`–`1271` reference `freeze_windows`, `claim_cycles` and `review_cycles` unguarded. |
| `0047` → `0048`/`0049` | uncommitted | Cannot be assessed until committed. |

**Additional hard edges inside the migration set** that a squash must respect:

1. `0001` → everything (enums, tables, triggers).
2. `0008` → `0015` (`'on_hold'`, `'blocked'` used at `0015:33`, `0045:679`).
3. `0033` → `0045` (`onboarding_applications` is in the `org_id` loop
   `0045:552`), `0047` (`profiles.affiliation` at `0047:311`).
4. `0044` → `0045` (see above).
5. `0025`/`0026`/`0033`/`0040` → `0045` (all are unguarded direct policy
   redefinitions at `0045:1356`–`2189`).
6. `0006` → `0015` → `0045`/`0046` for `storage.objects` (three generations of
   the same bucket policies).

### 3.5 Cut rule for the baseline

Do **not** cut the baseline until:

1. `0048_notifications.sql` and `0049_student_access.sql` are committed (or
   removed) and their own supersessions are folded into this document.
2. `app.can_access_portal()` / `app.is_member()` have reached their final body
   (`0049:252`, `0049:274` today, but validate against head, not this file).
3. `supabase db reset` on the full chain is green (§7).

The baseline is then generated from the *state* of a freshly reset database, not
by concatenating files: `pg_dump --schema-only` of a clean `db reset`, then
hand-edited into B1–B6. That is the only way to guarantee no dead object slips
through — a concatenation would reproduce all 491 policy definitions.

---

## 4. Duplicate and conflicting objects

### 4.1 Duplicate definitions

| Kind | Count | Detail |
| --- | --- | --- |
| Policies defined more than once | **166** distinct policies carry **238** redundant definitions (491 total → 253 live) | Top offenders in §2.2. |
| Functions defined more than once | 30 | `can_approve_leave` ×6, `guard_leave_request_update` ×4, `is_advisor_of` ×4, `leave_balance_for` ×4, `transfer_chair` ×4. |
| `app.*` + `public.*` mirror pairs | 9 |  `0044:251/364` (`is_frozen`), `0044:119/374`, `0044:143/384`, `0044:287/394`, `0044:332/404`, `0046:418/452` (`report_cycle_open`), `0046:270/462` (`leave_authority_route`), `0046:155/472` (`project_lead_for`), `0046:190/482` (`is_project_lead_of`). **These are intentional** (RLS vs server action) and must survive the squash as pairs. |
| Views redefined | `directory` ×4 (`0002:1172`, `0015:1249`, `0045:2534`, `0049:299`), `hall_booking_directory` ×2 (`0043:605`, `0045:2557`) | |
| Same constraint re-added | `affiliation` check ×2 (`0033:71` created, `0047:321`–`330` dropped by definition, `0047:343` re-added) | |

### 4.2 Unused tables

Tables created by the chain and **never read or written** by `src/`. The only
occurrence in the app is the generated type map `src/types/database.ts`.

| Table | Created at | Only reference |
| --- | --- | --- |
| `consent_records` | `0001:179` | `database.ts:1604` |
| `email_threads` | `0001:372` | `database.ts:1668` |
| `email_messages` | `0001:384` | `database.ts:1674` |
| `email_attachments` | `0001:433` | `database.ts:1681` |
| `email_triage` | `0001:468` | `database.ts:1699` |
| `email_suppressions` | `0001:484` | `database.ts:1705` |
| `event_occurrences` | `0001:556` | `database.ts:1723` |
| `event_speakers` | `0001:568` | `database.ts:1729` |
| `calendar_subscriptions` | `0001:608` | `database.ts:1741` |
| `event_reminders` | `0001:597` | `database.ts:1747` |
| `conference_requests` | `0001:627` | `database.ts:1753` |
| `conference_approvals` | `0001:667` | `database.ts:1762` |
| `conference_budget_lines` | `0001:689` | `database.ts:1771` |
| `travel_itineraries` | `0001:702` | `database.ts:1777` |
| `ref_counters` | `0001:901` | `database.ts:1862` (written only by `app.next_ref` `0001:1030`) |
| `job_runs` | `0001:938` | `database.ts:1856` |
| `auth_events` | `0001:163` | `database.ts:1598` |
| `leave_comments` | `0001:319` | `database.ts:1641` |

Two more dead objects outside that table:

- **`public.my_guides`** (`0019:37`) — a `security_invoker`-less view granted to
  `authenticated` (`0019:52`) with zero references anywhere. Remove from the
  baseline; drop in a forward migration only if no deployment uses it.
- **`resource_allocations`** and **`event_invites`** — named in the header of
  `0025` (`0025:6`, `0025:9`) but **never created**. Documentation drift, not a
  missing table: the functionality lives in `resources`/`resource_requests` and
  `booking_invites`/`event_registrations`.

`0026:9` similarly claims it seeds "the CQST GPU Workstation
(`172.18.72.31`)" — no such insert exists. `resources` is seeded nowhere.

**Do not drop the unused tables in this cleanup.** 18 of them are the
conference/reimbursement/email ledger. Dropping them is a product decision, it
would break `src/types/database.ts`, and `docs/MULTI_ORG_SCHEMA.md:378–404`
lists several as deferred-but-retained. The recommendation is to *remove them
from the baseline's RLS budget* (they cost ~40 policies) only after a product
sign-off; until then they are dead weight, not broken.

### 4.3 Old CQST-only rules that must change before a second org

These are **live** rules that assume one centre. They are correct today and
wrong the day a second `org_units` row is activated.

| # | Rule | Location | Why it breaks with two orgs |
| --- | --- | --- | --- |
| 1 | `app.is_frozen` matches `w.scope_type = 'org'` with **no `org_id` filter** | `0044:251`–`279`, clause at `:266` | One org's freeze window freezes every org. `freeze_windows.org_id` exists (`0045:565`) but is ignored. Also acknowledged: `MULTI_ORG_SCHEMA.md:408`–`411`. |
| 2 | `app.claim_window_open` — same omission | `0046:340`–`382`, clause at `:363` | `claim_cycles.org_id` (`0045:566`) ignored. |
| 3 | `app.review_window_open` / `app.report_cycle_open` — **no org clause at all** | `0046:386`–`414`, `0046:418`–`446` | `review_cycles.org_id` (`0045:567`) ignored. A closed DC window in org A denies org B. |
| 4 | `app.guard_org_id` authorises by **global role**, not seat | `0045:513`–`533`, test at `:525` | A `chair` of org A passes `app.has_any(['chair'])` and may re-point a row of org B. Should be `app.is_org_chair(old.org_id)`. |
| 5 | Office/chair authority falls back to the legacy global role | `0045:406`–`457` (comment `:401`–`405`) | Deliberate bridge; documented to be retired (`MULTI_ORG_SCHEMA.md:345`–`347`). |
| 6 | `transfer_chair` deletes **every** global `chair` marker | `0047:245`–`247` | `delete … where role_key='chair' and user_id <> p_target` is not org-scoped. Transferring org A's chair clears org B's marker. `0047:236`–`244` states this is known. |
| 7 | `app.enforce_chair_prof_exclusive` forbids `chair` + `prof` on any account | `0021:9`–`48`, trigger `0021:46` | A chair is now a *seat* (`0045:152`). The rule survives only because `transfer_chair` strips `prof` (`0047:249`–`251`). With several orgs, one person legitimately chairs A and professes in B — this trigger blocks it. |
| 8 | `guard_profile_columns` freezes `affiliation` as an identity field | `0043:302` | After `0047:305`–`349`, `affiliation` is an `org_units.code`. The office can no longer correct it without `chair`/`super_admin` (`0043:294`), which contradicts the "membership is the authority" intent at `0047:138`. |
| 9 | `app.default_org_id()` hard-codes `'CQST'` | `0045:209`–`220` | Correct as a fallback, but `0045:544` raises if the row is absent, and the `org_id` default (`0045:581`) is `coalesce(active, default)`. Any org-less service-role insert lands in CQST. |
| 10 | `app.can_grant_role` treats `chair`/`super_admin` as un-grantable | `0015:119`–`136`, clause `:130` | Chair authority now moves through `org_role_seats`, so this guard protects a role that is no longer the seat of power — a `chair` global grant and a chair *seat* can disagree. |
| 11 | `one_live_chair` / `user_roles_one_chair` | dropped `0047:38`–`40` | Already retired. Listed so the baseline does not resurrect them (§3.2 B2). |

Items 1–4 are the substantive ones. They are **known** (`MULTI_ORG_SCHEMA.md:408`–`411`
for 1; `:363`–`365` for the general rule) and out of scope for this cleanup;
they belong to the "retire the bridge" migration named in
`MULTI_ORG_SCHEMA.md:345`. The baseline should carry a one-line comment on each
so the next reader does not assume org isolation is complete.

### 4.4 Redundant indexes

| Index | Location | Assessment |
| --- | --- | --- |
| `org_units_active_idx (active)` | `0045:69` | Redundant with `org_units_kind_idx (kind, active)`’s trailing column? No — different leading column, so it is not a strict duplicate, but `active` is boolean on a table that will hold tens of rows. **Drop.** |
| `profiles_status_idx (status)` | `0001:79` | Same shape of waste, but `status` is read by `app.can_access_portal` on every request. **Keep.** |
| 16 × `<table>_org_id_idx` | `0045:598`–`602` | Required: every org-scoped policy filters on `org_id` first. **Keep all.** |
| `audit_log_actor_idx (actor_id, created_at desc)` + `audit_log_time_idx (created_at desc)` | `0001:927`–`928` | Not duplicates (different leading column), but `audit_log_time_idx` is now redundant with the `org_id` predicates added at `0045:561`… it has no `org_id`. Once `audit_log_select` (`0047:390`) filters `org_id`, an `(org_id, created_at desc)` index is the useful one. **Add later; do not drop `time_idx` yet.** |
| `claims_status_idx (status)` (`0007:40`) and `tickets_status_idx (status, created_at desc)` (`0025:30`) | — | Fine. |
| `leave_requests_academic_year_idx` | `0043:1062` | Keep. |
| `hall_bookings_room_idx` (`0010:168`) and `meetings_room_idx` (`0043:1059`) | — | Different tables. Keep both. |
| `projects_status_idx (status)` (`0001:862`) and `projects_status_pi_idx (status, pi_id)` (`0046:1278`) | — | The second subsumes the first for any query that also needs `pi_id`, but `0001:862` still serves `status` alone. **Borderline; keep.** |
| `org_units_parent_idx` / `org_units_code` unique | `0045:67`, `0045:39` | Fine. |

Net recommendation: drop exactly one index (`org_units_active_idx`), add one
(`audit_log (org_id, created_at desc)`). Everything else is load-bearing.

---

## 5. Risks

### 5.1 Hash chain and audit ledger

| Risk | Evidence | Mitigation |
| --- | --- | --- |
| `org_id` is **outside** the hash | `app.set_audit_hash` hashes actor, role, action, entity, before, after, created_at (`0001:1333`–`1349`); `audit_log.org_id` was added later at `0045:561` | A row's tenant can be changed (`0045:525` permits staff) without breaking the chain. Either add `org_id` to the digest or accept it and say so in `SECURITY.md`. **Do not** change the digest in the baseline — it would make a fresh database's chain incompatible with an existing one's verifier (`public.verify_approval_chain` `0015:674` reads `app.approval_signature` `0001:1220`). |
| Chain is serialised, not parallel | `pg_advisory_xact_lock(hashtext('audit_log:chain'))` `0001:1328`, then `order by id desc limit 1` `:1330` | Correct (`id` is `bigserial` `0001:910`), but every audit insert is a global serialisation point. Multi-org makes this a cross-tenant lock. Flag for capacity planning, not for this cleanup. |
| Append-only is enforced by grant, not by trigger | `0002:1153` `revoke update, delete on audit_log`; policies at `0045:1801`, `0047:390` | Preserve the `revoke` in the baseline verbatim. A squash that forgets it silently makes the ledger mutable. |
| Baseline must not re-seed `audit_log` | — | It holds no reference data. B6 must never touch it. |

### 5.2 Historical data

| Risk | Detail |
| --- | --- |
| `0016:15`–`33` is destructive | Deletes `chair`/`prof`/`office`/`super_admin` grants on `%@students.iitmandi.ac.in` accounts and inserts `phd` instead. A baseline must **not** replay it; an existing database must have run it. Its presence in history is the only record of that repair. |
| `0043:1016`–`1020` re-types columns | `phone_enc` / `bank_account_enc` `bytea` → `text` via `encode(…, 'escape')`. On a fresh install the columns must simply *be* `text`; replaying the conversion on already-`text` data would double-encode. This is the single most likely baseline bug. |
| `0045:604` backfills `org_id` | `update <table> set org_id = CQST where org_id is null`. Correct once; a baseline creates rows already owned. Harmless if re-run, but it also means the baseline's `org_id` default (`0045:581`) is the thing that decides ownership for service-role inserts. Keep the default. |
| `0045:634`–`699` backfills memberships from roles | The `else 'staff'` at `0045:668` misclassifies a role-less profile. Only matters for pre-existing data, never for a fresh install. |
| `0045:706`–`732` bootstraps seats from the earliest `chair`/`office` grant | `order by ur.granted_at asc nulls last` (`0045:714`). With two legacy holders the earliest wins silently. Fresh installs have no grants, so the seat table starts empty and `transfer_org_seat` (`0045:853`) is the only way in. |
| `0047:311`–`319` normalises `affiliation` twice | The `update` is issued twice (`:311`–`314` and `:317`–`319`) — once for `profiles`, once for `onboarding_applications`. Not a bug, but a copy-paste a squasher must not flatten into one table. |
| `0043:1069`–`1076` additive leases | Purely additive; safe to fold into the table definition. |

### 5.3 Applied migrations and the `0004` precedent

- **`0004_scheduling.sql` was deleted** in commit `c041f50`. It created
  `app.invoke_cron`, `app.cron_health` and two `cron.schedule` jobs. Nothing in
  `supabase/` or `src/` references them today (checked: 0 matches for
  `invoke_cron`, `cron_health`, `pg_cron`, `cron.schedule`).
- It was safe *because it was never applied to a shared environment*. It is
  still the precedent this plan forbids: deleting an applied migration makes
  `supabase migration list` diverge between environments with no way to detect
  it. **Never do this again.** From now on, superseded migrations are archived
  (§3.3), not deleted.
- The numbering gap `0003 → 0005` is harmless (the CLI sorts by filename), but a
  baseline must not "fill" it.
- **Applied-state risk:** the deployed project's
  `supabase_migrations.schema_migrations` table is the authority on what ran.
  Any baseline or archive decision must be validated against it, not against
  this repository:
  ```bash
  npx supabase migration list --linked
  ```
  If production stops at, say, `0042`, then `0043`–`0047` are *unapplied* and the
  "forward-only history" argument changes shape: `0043`–`0047` become part of
  the baseline and only `0042` need be replayed.

### 5.4 `seed.sql` interplay

`supabase/config.toml:18-20` runs `./seed.sql` after every `db reset`.

| Object | Seeded in `seed.sql` | Also seeded in a migration | Risk |
| --- | --- | --- | --- |
| `roles` | `:23`–`35` (7 roles), `:39`–`50` (`btech`, `msc`) | `0014:9` (`mtech`), `0018:27` (`postdoc`), `0024:11` (`resources_manager`), `0033:14` (`iphd`, `joint_phd`, `mtech_coursework`, `intern`), `0044:37` (`btech`, `msc`) | Two sources of truth. `seed.sql:23` uses `on conflict do update`, so it **overwrites** rank/label for the 7 base roles on every reset; the migration inserts use `do nothing`/`do update` inconsistently. `btech`/`msc` are seeded **twice** (`0044:37` and `seed.sql:39`) with identical bodies. |
| `leave_types` | `:58`–`:86` (`on conflict do update`) | `0015:965`, `0024:26` (`postdoc` append), `0037` (role append), `seed.sql:89`–`95` | `seed.sql` wins on every reset. The migration-time appends are invisible for the 10 base types. This is the correct end state but the redundancy should be collapsed into `seed.sql`. |
| `app_settings` | `:107` | `0015:941` | Same pattern. |
| `feature_flags` | `:154` | `0026:15`, `0033:232` | Same pattern. |
| `rooms` | **not seeded** | `0010:114`–`116` (`on conflict (name) do nothing`) | **The only source.** Archiving `0010` without moving this seed to `seed.sql` leaves a fresh install with zero rooms — and `hall_bookings` needs one (`0006` and the booking UI). This is the highest-impact seed gap. |
| `org_units` | **not seeded** | `0045:77`–`90` (`on conflict (code) do update`) | **The only source.** `0045:544` raises without it. A baseline must include it; moving it to `seed.sql` would be wrong because `app.default_org_id()` is needed during migration. |
| `profiles` | none (by design, `seed.sql:10`–`15`) | — | Correct. No user rows anywhere. |

**Rule for the squash:** reference data splits in two.
*Structurally required* rows (`org_units` CQST, `rooms`) stay in the schema
migration because functions/defaults need them at DDL time. *Configurable*
rows (`roles`, `leave_types`, `app_settings`, `feature_flags`) move to
`seed.sql` only, and the baseline migration stops carrying them.

---

## 6. Recommended path

Recommendation: **option B** — keep the linear chain untouched, add a
`baseline/` directory, never edit an applied file.

### 6.1 Options compared

| Option | What it means | Verdict |
| --- | --- | --- |
| A. Do nothing | 46 files, 491 policy definitions, replay on every reset | Rejected: `db reset` time grows, and every dead object is a future foot-gun. |
| **B. `supabase/baseline/` (recommended)** | `baseline/0001_schema.sql` + `baseline/0002_seed_reference.sql` generated from a clean `pg_dump`, plus the unchanged `migrations/` chain for production | **Chosen.** Zero risk to production, one clean artefact for new installs, reversible (delete the directory). |
| C. `0000_baseline.sql` inside `migrations/` | A single squashed migration numbered `0000` | Rejected: `0000` sorts **before** `0001`, so `db reset` would apply the baseline *and* the whole chain on top of it. It also corrupts `supabase migration list` for every environment. |
| D. Squash in place | Replace `0001`…`0047` with one file | Rejected: rewrites applied migrations, breaks every deployed database. |
| E. Archive + prune | Move the 9 DEAD files to `supabase/migrations/archive/` | Rejected for now: the CLI globs `migrations/**`, so moved files still run or vanish unpredictably; and it removes the record `0016` needs. Archive **conceptually** (§3.3), not by moving files. |

### 6.2 Concrete sequence

1. Commit or discard `0048`/`0049`; re-run §1 against the new head.
2. `npx supabase migration list --linked` — establish what production has
   actually applied (§5.3).
3. `npx supabase db reset` → confirm the full chain is green **before** touching
   anything.
4. `pg_dump --schema-only` that database; hand-edit into B1–B6 (§3.2).
5. Write `supabase/baseline/0001_schema.sql` (B1–B5) and
   `supabase/baseline/0002_seed_reference.sql` (B6).
6. Verify the baseline on a **second, empty** database (§7 step 4), comparing a
   schema diff against step 3.
7. Document in `docs/DEPLOYMENT.md` that new installs choose one path, and add
   the archived list from §3.3 to `docs/ENVIRONMENTS.md`.
8. Only then, and only with sign-off, consider the §4.2 table removals and
   §4.3 org fixes as new forward migrations.

### 6.3 What this plan explicitly does not do

- It does not delete, rename, renumber or edit any file in
  `supabase/migrations/`.
- It does not change `supabase/seed.sql`.
- It does not touch `src/`, `src/types/database.ts`, or `tests/`.
- It does not propose dropping the 18 unused tables — that needs a product
  decision (§4.2).
- It does not fix items 1–4 of §4.3; those are a separate forward migration
  already named in `MULTI_ORG_SCHEMA.md:345`.

### 6.4 Follow-up doc drift found while auditing

Not part of the deliverable, listed so it is not lost:

| Doc | Claim | Reality |
| --- | --- | --- |
| `docs/STRUCTURE_GAP_ANALYSIS.md:4` | "migration head `0045_multi_org.sql`, unapplied draft" | Head is `0047` (plus untracked `0048`/`0049`). |
| `docs/STRUCTURE_GAP_ANALYSIS.md:157` | "`app.guard_one_live_chair` allows one chair institute-wide" | Dropped at `0047:39`. |
| `docs/STRUCTURE_GAP_ANALYSIS.md:104` | "`transfer_chair()` requires `affiliation='cqst'`" | No longer; `0047:54` reads membership. |
| `docs/MULTI_ORG_SCHEMA.md:450` | Points at `0045` as "the migration" | `0046`/`0047` also redefine org-facing behaviour. |
| `0025:6`, `0025:9` | Creates `resource_allocations`, `event_invites` | Neither table exists. |
| `0026:9` | Seeds the GPU workstation `172.18.72.31` | No such insert. |

---

## 7. Verification checklist for the cleaned chain

Run in order. Steps 1–3 must pass on the **current** chain before any baseline
work starts; steps 4–7 validate the baseline itself.

### 7.1 Prerequisites

- [ ] `supabase` CLI installed and `supabase/config.toml` present.
- [ ] No uncommitted migration under `supabase/migrations/` (§0.2).
- [ ] `npx supabase migration list --linked` recorded and archived with this
      plan.

### 7.2 Step 1 — clean apply from an empty database

```bash
npx supabase db reset
```

- [ ] Exits 0. A failure here is a **pre-existing** chain bug; fix it in the
      chain, not in the baseline.
- [ ] Log shows all 46 files applied in filename order, `0001` → `0047`
      (and `0048`/`0049` if committed).
- [ ] No `NOTICE: … does not exist, skipping` on a `drop` that the next
      statement depends on.
- [ ] `seed.sql` ran after the last migration (`config.toml:18-20`).

### 7.3 Step 2 — object census matches this document

Run against the fresh database and compare to §0.1:

```sql
-- policies
select count(*) from pg_policies where schemaname = 'public';            -- expect 253
-- functions
select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname in ('app','public') and p.prokind = 'f';                -- expect 113
-- tables with FORCE RLS
select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r'
   and c.relrowsecurity and c.relforcerowsecurity;                       -- expect all 86
-- no retired object survives
select count(*) from pg_proc where proname = 'guard_one_live_chair';     -- expect 0
select count(*) from pg_class where relname = 'one_live_chair';          -- expect 0
select count(*) from pg_policies where policyname = 'push_select_admin'; -- expect 0
select count(*) from pg_class where relname = 'my_guides';               -- expect 0 if removed
```

- [ ] Every count matches, or the delta is explained and this document is
      updated.
- [ ] `select count(*) from public.org_units where code = 'CQST';` → 1.
- [ ] `select count(*) from public.rooms;` → 2.
- [ ] `select count(*) from public.roles;` → 15 today: the 7 in `seed.sql:23`–
      `35` (`super_admin`, `chair`, `prof`, `office`, `phd`, `mtech`,
      `project_staff`), + `btech`/`msc` (`seed.sql:39`, duplicated by
      `0044:37`), + `postdoc` (`0018:27`), + `resources_manager` (`0024:11`),
      + `iphd`/`joint_phd`/`mtech_coursework`/`intern` (`0033:14`–`22`).

### 7.4 Step 3 — RLS suite (allow **and** deny)

```bash
npm run test:rls     # node tests/rls/rls-suite.mjs
```

- [ ] Green. This suite is the only allow/deny matrix in the repository
      (34 tests, `tests/rls/rls-suite.mjs:268`–`:2010`).
- [ ] **Known gap to close before declaring victory:** the suite has **no
      `org_id` coverage**. Its only multi-org assertions are the `transfer_chair`
      test at `:1971`/`:1982`. A baseline that is green here is *not* proof the
      org predicates are intact. Add at minimum:
      - [ ] a second `org_units` row and a member of it sees **zero** rows of
            org A on `leave_requests`, `claims`, `hall_bookings`,
            `announcements`, `resources`, `tickets`, `office_requests`,
            `audit_log`;
      - [ ] `app.is_org_office(orgB)` is false for org A's office seat;
      - [ ] `transfer_org_seat` into org B leaves org A's seat untouched;
      - [ ] `app.is_frozen('leave', userInB)` is false when only org A has a
            freeze window — this **will fail today** (§4.3 item 1) and should be
            recorded as a known failure, not silently skipped.

### 7.5 Step 4 — baseline applies to a second, empty database

```bash
psql "$BASELINE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0001_schema.sql
psql "$BASELINE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0002_seed_reference.sql
```

- [ ] Exits 0 with `ON_ERROR_STOP=1`.
- [ ] Schema diff against step 1 is empty except for
      `supabase_migrations.*`:
      ```bash
      pg_dump --schema-only --no-owner --no-privileges <chained>  > /tmp/chain.sql
      pg_dump --schema-only --no-owner --no-privileges <baseline> > /tmp/base.sql
      diff /tmp/chain.sql /tmp/base.sql
      ```
- [ ] The diff confirms `phone_enc` / `bank_account_enc` are `text`, not
      `bytea` (§5.2).
- [ ] The diff confirms `audit_log` `revoke update, delete` is present (§5.1).
- [ ] The diff confirms every policy name in §2.2 appears exactly once.
- [ ] The diff confirms **no** `one_live_chair` index, `user_roles_one_chair`
      trigger, `guard_one_live_chair` function, `push_select_admin` policy,
      `my_guides` view.
- [ ] `alter table public.org_role_seats` has both
      `org_role_seats_one_open_idx` and `org_role_seats_no_overlap`.

### 7.6 Step 5 — hash chain intact

```sql
-- 1. insert two rows as service role, then verify linkage
insert into public.audit_log (actor_role, action, entity_type)
values ('service_role', 'test.chain.a', 'test'), ('service_role', 'test.chain.b', 'test');

select id, prev_hash = lag(hash) over (order by id) as linked
from public.audit_log order by id;
```

- [ ] Every row after the first has `linked = true`.
- [ ] `hash` is 64 hex characters.
- [ ] Deleting a row is refused for `authenticated` (revoke `0002:1153`):
      `expectDeny` code `42501`.
- [ ] `public.verify_approval_chain(uuid)` still returns the same shape on a
      seeded leave request (`0015:674`).

### 7.7 Step 6 — application boots

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

- [ ] `typecheck` — 0 errors, no new `any`.
- [ ] `lint` — 0 errors.
- [ ] `npm test` (vitest, 24 unit files under `tests/unit/`) — all green.
- [ ] `build` — succeeds with placeholder env (`src/lib/env.ts` is lazy on
      purpose).
- [ ] `npm run dev` against the freshly reset database:
      - [ ] sign in, dashboard renders (`public.dashboard_summary` `0015:605`);
      - [ ] `/directory` renders (`public.directory`, final `0049:299` or
            `0045:2534`) and returns **no** rows for a suspended profile;
      - [ ] `/leave/new` submits and `INSERT … RETURNING` does not raise
            `new row violates row-level security` — this is the exact class of
            bug `0013` and `0028` were written for, so it is the single best
            smoke test that the policy squash preserved self-visibility;
      - [ ] `/claims/new` submits (same RETURNING concern, `0045:1256`);
      - [ ] `/bookings` lists the 2 seeded rooms (`0010:114`);
      - [ ] `/admin/users` loads.
- [ ] No `42501` in the server log during those five flows.

### 7.8 Step 7 — production path untouched

- [ ] `git diff --stat 25fe99d -- supabase/migrations/` is **empty**.
- [ ] `npx supabase migration list --linked` is identical to the log recorded in
      §7.1.
- [ ] A `--dry-run` (or a staging apply) of the chain applies **zero** new
      migrations to a database already at head.

---

## 8. Implementation: the generated-baseline path

This section is the record of the work that followed the plan. It is the only
part of this document that describes code in the tree.

### 8.1 What shipped

| Artefact | Purpose |
| --- | --- |
| `supabase/baseline/` | The snapshot path. `README.md` documents the workflow; `0001_schema.sql`, `0002_seed_reference.sql` and `MANIFEST.json` are generated into it. |
| `scripts/build-baseline.mjs` | One script, three modes: `--check` (static, no database), `--dry-run` (checks plus the exact commands), `--generate` (builds the snapshot). |
| `docs/MIGRATION_CLEANUP.md` | This section: commands, evidence, generated snapshot and the drift rules. |

No migration was touched. `supabase/migrations/` and `supabase/seed.sql` are
byte-identical to the chain the plan audited apart from other work on the same
branch.

Head moved from `0047` (the audit) to `0067` (this implementation, at the time of
writing), with `0004` and `0062` absent. Gaps are harmless — the CLI sorts by
filename — and the baseline must not fill them. `--check` prints the live head.

### 8.2 How the snapshot is produced

`--generate` does **not** run `supabase db reset`: that destroys the developer's
local database and cannot run in CI without wiping state. It instead:

1. creates a throwaway database on the same cluster (`cqst_baseline_<timestamp>`);
2. installs a minimal stand-in for the Supabase-managed `auth`/`storage` schemas
   (the migrations use only `auth.uid()`, `auth.users`, `storage.buckets`,
   `storage.objects`, `storage.foldername()`), so the script also runs against a
   plain PostgreSQL service container;
3. applies every migration in filename order, then `seed.sql`;
4. asserts the fresh-install invariants in §8.3 against the live scratch database;
5. runs `pg_dump --schema-only --schema=public --schema=app` and
   `pg_dump --data-only` for the six reference tables;
6. writes the two SQL files plus `MANIFEST.json`, and drops the scratch database.

Two adjustments are made to the dump, both load-bearing:

- **Extensions are restated.** `0001` creates `pgcrypto`, `citext`, `btree_gist`
  and `pg_trgm` in `public`; `pg_dump --schema=public` omits `CREATE EXTENSION`,
  so a baseline without them fails on the first `citext` column. The generator
  prepends the four `create extension if not exists` statements.
- **`CREATE SCHEMA public;` is removed.** A fresh Supabase database already owns
  `public`, and the re-creation would abort the apply.

The dump contains only `public` and `app`; the shim never reaches the artifact.

### 8.3 Checks (requirement: a fresh install cannot be missing a seed)

`--check` runs without a database. With the generated baseline present it
validates the snapshot against the migration directory, so head drift fails
before a snapshot can be used.

| Check | Failure mode it prevents |
| --- | --- |
| CQST `org_units` row present | `app.default_org_id()` returns NULL and `0045` raises `CQST org row is missing` |
| `Common Hall` and `Seminar Room` present | `rooms` is seeded only in `0010`; a fresh install would have zero rooms |
| Every role key from `seed.sql` **and** the migration inserts present | a missing `postdoc`/`resources_manager`/`iphd`/`joint_phd`/`mtech_coursework`/`intern`/`btech`/`msc` breaks grants and eligibility |
| `ENABLE` **and** `FORCE` RLS on every `public` table | a table without RLS is a silent breach (AGENTS.md “Database” row) |
| `app.can_access_portal`, `app.is_member`, `app.has_role`, `app.default_org_id`, `app.active_org_id`, `app.is_org_member`, `app.is_frozen`, `public.transfer_chair` exist | every policy or server action calls these |
| Retired objects absent: `guard_one_live_chair`, `one_live_chair`, `user_roles_one_chair`, `push_select_admin` | §3.2 B2 / Appendix B: the squash must not resurrect them |

`public.my_guides` is deliberately **not** in the forbidden list. §3.2 B5
proposed dropping it, but no migration drops it at `0067`, so the generated
baseline carries it; retiring it requires a forward migration and therefore a
product decision, not a baseline edit.

### 8.4 Drift guard

`MANIFEST.json` records the head, a 12-character SHA-256 fingerprint of every
migration at or below the head, and the census. `--check` fails when:

- a fingerprinted migration changed after generation — the applied-history rule
  in §5.3;
- a fingerprinted migration is missing from the tree;
- the manifest head is newer than the chain head in this checkout.

A chain that has only moved **forward** is a warning, not an error: those files
are applied after the baseline, which is the documented install path. This is
what makes a committed baseline durable while the branch keeps moving.

### 8.5 Exact commands

```bash
node scripts/build-baseline.mjs --check        # static; safe in CI
node scripts/build-baseline.mjs --dry-run      # checks + generate/install plan
node scripts/build-baseline.mjs --generate     # needs Postgres superuser + pg_dump
```

Generate against the local stack when `pg_dump` exists:

```bash
node scripts/build-baseline.mjs --generate \
  --db-url "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
```

On a Docker-only host, `supabase/baseline/README.md` gives a `PG_DUMP` wrapper
that runs `pg_dump` inside the running `supabase_db_*` container.

Fresh install — apply the baseline **or** the chain, never both:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0001_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/baseline/0002_seed_reference.sql
npx supabase migration repair --status applied 0001 ... <head> --db-url "$DATABASE_URL"
npx supabase db push --db-url "$DATABASE_URL"
```

`supabase/config.toml` still seeds only `./seed.sql`, so `db reset` cannot run
two competing schemas.

### 8.6 Applied-history warning

- The baseline is for **empty** databases. Applying it over a migrated database
  re-creates every object and policy on live data.
- Never edit, rename, delete or renumber an applied migration (§5.3). Superseded
  files stay in history; the baseline is a new artefact beside them.
- `supabase_migrations.schema_migrations` must remain a prefix of
  `supabase/migrations/`. Record it before cutting a baseline:
  `npx supabase migration list --linked`.
- `migration repair` is only for a database that has just been built from the
  baseline; it must never be used to hide a failed apply on an existing one.

### 8.7 The snapshot is generated (head `0082`)

The cut rule in §3.5 is met: `d7706e8` froze the tree at head `0082`, and
`node scripts/build-baseline.mjs --generate` produced
`supabase/baseline/0001_schema.sql`, `0002_seed_reference.sql` and
`MANIFEST.json` from a throwaway database on the same cluster. The generated
baseline was applied to a second empty database and reproduced the chain:

| Measure | Chain | Baseline |
| --- | --- | --- |
| `public` tables | 100 | 100 |
| policies | 344 | 344 |
| `app` + `public` functions | 496 | 496 |
| rooms | 2 | 2 |
| `org_units` with `code = 'CQST'` | 1 | 1 |
| roles / leave types / settings / flags | 15 / 10 / 30 / 10 | 15 / 10 / 30 / 10 |
| tables without `ENABLE`+`FORCE` RLS | 0 | 0 |
| retired objects (`guard_one_live_chair`, …) | 0 | 0 |

`--check` is now strict: it compares the recorded head to the migration
directory and fails on drift. Regenerate only after a new frozen commit; never
hand-edit the snapshot.

To finish, once the head is committed:

1. `npx supabase migration list --linked` and record the result (§5.3).
2. `node scripts/build-baseline.mjs --generate`.
3. `node scripts/build-baseline.mjs --check`.
4. Apply the two files to a second empty database and compare the census (§7.5).
5. Commit `0001_schema.sql`, `0002_seed_reference.sql` and `MANIFEST.json`
   together, in the same change as any migration they cover.

### 8.8 Chain defects found while building this

Recorded because the baseline cannot be generated from a chain that does not
apply. Both are fixed in the chain on this branch (not in the baseline), so a
snapshot cut before those fixes could not be produced at all:

| Defect | Symptom | Fix |
| --- | --- | --- |
| `0046_authority_freeze.sql` — `app.can_approve_leave` body ended with `$$;` and no `end;` | `db reset` stops at `0046`: `syntax error at end of input` | `end;` added before the closing `$$;` |
| `0045_multi_org.sql` — `app.active_org_id()` read `profiles.org_id` before the column existed | `0045` fails on a clean database | `alter table public.profiles add column if not exists org_id uuid;` before the helper |

This is the strongest argument for the §7.2 gate: run a clean apply first, then
cut a baseline.

---

## Appendix A — Final chain at a glance

```
0001 schema        ████████████████ 46 tables, 5 enums, hash chain            LIVE
0002 rls           ███░░░░░░░░░░░░░ RLS block + 9 policies (96 dead)          PARTIAL
0003 functions     ░░░░░░░░░░░░░░░░                                           DEAD
0004 (deleted)     ·················                                          DELETED
0005 push          █░░░░░░░░░░░░░░░ table only                                 PARTIAL
0006 storage       █░░░░░░░░░░░░░░░ buckets only                               PARTIAL
0007 claims        ███░░░░░░░░░░░░░ tables + 2 fns                             PARTIAL
0008 states        ██░░░░░░░░░░░░░░ 2 enum values                              LIVE
0009 on-behalf     ██░░░░░░░░░░░░░░ columns                                    PARTIAL
0010 leave/rooms   █████░░░░░░░░░░░ 5 tables + rooms SEED                      PARTIAL
0011 policy fixes  ░░░░░░░░░░░░░░░░                                           DEAD
0012 delegate fix  ░░░░░░░░░░░░░░░░                                           DEAD
0013 returning     ░░░░░░░░░░░░░░░░                                           DEAD
0014 mtech         █░░░░░░░░░░░░░░░ role + column                              SEED
0015 rbac          ████████████████ the permission layer                       LIVE
0016 chair         ░░░░░░░░░░░░░░░░ index dropped by 0047                     DEAD
0017 groups        ██░░░░░░░░░░░░░░ prof_groups                                LIVE
0018 booking       █░░░░░░░░░░░░░░░ postdoc role                               SEED
0019 claims view   █░░░░░░░░░░░░░░░ blood_group; my_guides DEAD                PARTIAL
0020 booking align ░░░░░░░░░░░░░░░░                                           DEAD
0021 chair≠prof    █░░░░░░░░░░░░░░░ trigger still binding                     LIVE
0022 routing       ██░░░░░░░░░░░░░░ claim_approvals                            PARTIAL
0023 constraints   █░░░░░░░░░░░░░░░                                           LIVE
0024 rbac fixes    █░░░░░░░░░░░░░░░ resources_manager role                     SEED
0025 tickets etc   ██████░░░░░░░░░░ 7 tables                                    LIVE
0026 calendar etc  █████░░░░░░░░░░░ 4 tables + seeds                           LIVE
0027 audit fixes   █████░░░░░░░░░░░ chat_channel_members + 7 helpers           LIVE
0028 returning     ██░░░░░░░░░░░░░░ 3 policies survive                         PARTIAL
0029 self-claim    ░░░░░░░░░░░░░░░░                                           DEAD
0030 raise-back    ░░░░░░░░░░░░░░░░                                           DEAD
0031 public events ██░░░░░░░░░░░░░░ audience + 2 final policies               LIVE
0032 entitlement   ██░░░░░░░░░░░░░░ 2 helpers                                  LIVE
0033 onboarding    ███████░░░░░░░░░ 6 tables, 4 roles                          LIVE
0034 form support  █░░░░░░░░░░░░░░░ ref fn; affiliation gate DEAD             PARTIAL
0035 committees    ██░░░░░░░░░░░░░░ 2 helpers + 2 policies                     LIVE
0036 otp           █░░░░░░░░░░░░░░░                                           LIVE
0037 leave roles   █░░░░░░░░░░░░░░░ data update                                PARTIAL
0038 claim roles   ░░░░░░░░░░░░░░░░                                           DEAD
0039 extra fields  █░░░░░░░░░░░░░░░                                           LIVE
0040 office reqs   ███░░░░░░░░░░░░░ 2 tables + ref fn                          PARTIAL
0041 bug reports   ███░░░░░░░░░░░░░ 1 table + 3 policies + ref fn             LIVE
0042 pueue         █░░░░░░░░░░░░░░░                                           LIVE
0043 hardening     ██████████████░░ 26 fixes, 8 live fns, 8 indexes            LIVE
0044 cqst features ██████████░░░░░░ 6 tables, is_frozen, 19 policies           LIVE
0045 multi-org     ███████████████░ 3 tables, 13 helpers, 61 policies          LIVE
0046 authority     ████████████████ 23 fns, 25 policies, 5 indexes             LIVE
0047 org admin     ████░░░░░░░░░░░░ retire global chair; 3-arg transfer        LIVE
```

## Appendix B — Objects to delete from a baseline (single list)

Everything below is dead in the final schema. If any of it appears in the
generated baseline, the squash is wrong.

**Functions** — the superseded earlier generations only:

- `app.roles` `0001:999` (final `0015:52`)
- `app.academic_year_for` `0001:1053` (final `0015:511`)
- `app.compute_leave_days` `0001:1086` (final `0027:19`)
- `app.sync_leave_balance` `0001:1139` (final `0015:1015`)
- `app.guard_profile_columns` in its `0001:1441` and `0015:1265` forms
  (final `0043:280`)
- `app.guard_claim_columns` `0015:1760` (final `0043:358`)
- `app.is_advisor_of` `0002:97`, `0015:138`, `0043:34` (final `0046:85`)
- `app.guard_leave_request_update` `0015:1167`, `0030:11`, `0043:78`
  (final `0046:607`)
- `app.can_approve_leave` `0002:178`, `0010:15`, `0015:222`, `0024:56`,
  `0043:213` (final `0046:512`)
- `app.can_view_leave` `0002:155`, `0015:200`, `0045:2198` (final `0046:1156`)
- `app.can_view_announcement` `0002:287`, `0015:366` (final `0045:2226`)
- `app.is_chair_delegate` `0002:134`, `0015:179` (final `0043:53`)
- `app.claim_window_open` `0044:287`; `app.review_window_open` `0044:332`
  (finals `0046:340`, `0046:386`)
- `public.leave_balance_for` `0003:18`, `0015:541`, `0032:73` (final `0046:798`)
- `public.dashboard_summary` `0003:83`; `public.verify_approval_chain`
  `0003:157` (final both `0015`)
- `public.transfer_chair(uuid, text)` `0015:820`, `0027:61`, `0043:732`
  (final `0047:54`)
- `app.guard_one_live_chair` `0043:978` — **dropped, no replacement**
- `app.current_roles` `0001:1012` and `app.academic_half_for` `0015:527` —
  defined, granted (`0015:538`–`539`) and called by **nothing** in
  `supabase/`, `src/` or `tests/`. Genuinely vestigial.

**Policies** — all 96 superseded `0002` policies (everything except the nine in
§1.1), `push_select_admin` (`0005:42`, `0015:2532`), every policy from `0011`,
`0012`, `0013`, `0020`, `0029`, `0030`, `0038`, and the earlier generation of
every §2.2 row.

**Indexes / triggers** — `public.one_live_chair` (`0016:10`), `trigger
user_roles_one_chair` (`0043:1002`), `index org_units_active_idx` (`0045:69`,
§4.4).

**Views** — `public.my_guides` (`0019:37`).

**Objects that look dead but are not** — do not remove:
`app.leave_balance_bucket` (`0001:1119`, used by `0015:1035`–`1130`),
`app.set_leave_ref` (`0001:1070`), `app.set_hall_ref` (`0010:171`),
`app.set_meeting_ref` (`0010:226`), `app.set_claim_ref` (`0007:63`),
`app.set_email_hash` (`0001:1281`), `app.guard_last_super_admin`
(`0001:1357`), `app.guard_profile_status` (`0001:1399`), `app.is_delegate_for`
(`0002:115`, called from `0045:2217`), `app.my_email` (`0002:32`),
`app.enforce_chair_prof_exclusive` (`0021:9`),
`app.guard_hall_booking_room_block` (`0015:2042`),
`app.guard_announcement_fields` (`0015:2206`),
`app.is_advisor_delegate_for` (`0015:156`).

