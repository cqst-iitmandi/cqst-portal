# Role test checklist — next RLS cases

The live suite (`tests/rls/rls-suite.mjs`) still covers seven roles. This is the queue of
allow **and** deny cases the next pass must add. It mirrors
[`USE_CASES.md`](./USE_CASES.md) and the tables added by
`supabase/migrations/0044_cqst_features.sql`.

Rule for every case: assert the **deny** path as carefully as the allow path, and run it
inside the existing `BEGIN … ROLLBACK` with a per-check savepoint. A case that only proves
an allow leaves the escalation untested.

Fixtures needed: one user per role (`btech`, `msc`, `intern` at minimum) plus an unrelated
professor, an accepted advisor pair, a project with a PI and a project member, the live TA
incharge, and a frozen window. No new tables — use the existing seed roles.

## 1. Course-based roles (`btech`, `msc`) — new keys

| Table / action | Allow | Deny (must fail or return zero rows) |
|---|---|---|
| `profiles` select | own row; the `directory` view returns active members | edit another profile; read another's phone/roll/status |
| `directory` view | select | anon select; selecting absent columns (phone, status) |
| `leave_requests` insert | office inserts with `on_behalf_of = <btech>` + `raised_by = office` | btech inserts their own row; msc inserts; intern inserts |
| `leave_requests` select | own rows | another scholar's rows; org-wide read |
| `leave_requests` update | office return inside the edit window | btech changes status, stage or approver |
| `claims` insert | office proxy entry for the student | btech/msc self-insert; chair self-insert |
| `claims` / `claim_approvals` select | own rows | another claimant's rows and approvals |
| `scholar_progress_reports` insert | — (no committee path) | btech/msc insert; postdoc insert |
| `bookings` insert | any active member requests a slot | a request that overlaps (`hall_no_overlap`) |
| `bookings` update | office/chair confirm and cancel | btech/msc self-confirm or approve |
| `tickets` insert | btech/msc raise a ticket | btech/msc triage or resolve |
| `compute_jobs` insert | btech/msc submit within the fair-use caps | over 96 cores / 22 GB / 1 GPU; another user's `requested_by` |
| `chat_messages` insert | in a channel they can view | in a channel they cannot view (`can_view_chat_channel`) |
| `announcements` insert | — | btech/msc publish, target or pin |
| `user_roles` / `roles` | read own grants | read or write the grant table; self-grant `office`/`chair` |
| `onboarding_applications` update | office approves their own org's applicant | btech/msc approve, reject or read the queue |
| `audit_log` select | — | btech/msc read another user's audit rows |

## 2. Office, chair and professor boundary

| Table / action | Allow | Deny |
|---|---|---|
| `leave_requests` update decision | chair decides stage 2; prof recommends an advisee | chair on their own request; prof on a non-advisee; office on the chair stage |
| `leave_requests` insert on behalf | office | prof, chair, scholars, course students |
| `claims` insert | office proxy (including B.Tech/M.Sc); department scholar, project staff and prof own | office as claimant for self; chair self-claim; B.Tech/M.Sc self-insert |
| `claim_approvals` insert | the accepted guide at stage 1 and the chair at stage 2 of a department-scholar claim; the PI/guide at the single stage of a project-staff claim; office at an office-stage claim | chair at a scholar claim's stage 1; guide at stage 2; chair on a project-staff claim; office at stage 2; anyone deciding their own claim |
| `claim_approvals` select | claimant, raiser, guide, office/chair/SA | another professor's advisee's approvals |
| `scholar_progress_reports` update | guide of the scholar; committee record per policy (see gap G3) | a professor who is not the guide; a committee member approving their own report |
| `ta_duties` insert / update | office; chair | prof, scholar, incharge-at-approval (gap G2) |
| `ta_incharge_assignments` insert / update | office; chair | prof, scholar, SA without break-glass |
| `resources` / `resource_requests` write | resources_manager; chair | office (gap G5), prof, scholar |
| `compute_jobs` update status | compute manager | requester editing scheduler fields |
| `office_requests` decide | office; chair | prof, scholar, requester |
| `bug_reports` triage | office; chair | prof (staff view), reporter changing status |
| `onboarding_applications` decision | office | chair or SA without a recorded reason; prof auto-approving a faculty application |

## 3. Freeze, windows and cycles (`0044`)

| Table / action | Allow | Deny |
|---|---|---|
| `freeze_windows` select | every member reads the active window | anon |
| `freeze_windows` insert / update | office; chair | prof, scholar |
| `claim_cycles` / `review_cycles` select | every member | anon |
| `claim_cycles` / `review_cycles` insert / update | office; chair | prof, scholar, SA without break-glass |
| frozen claim insert | — | a claimant covered by an active freeze, even inside the grace period |
| `app.claim_window_open()` | returns true with no configured cycle | returns false for a frozen user; false after `closes_on` without grace |
| `app.is_frozen('leave', uid)` | office reads state | an outsider calling it for another user without `office`/`chair` |

## 4. Chat safety (`0044`)

| Table / action | Allow | Deny |
|---|---|---|
| `chat_reports` insert | a reporter on a message they can view | reporting a message in a hidden channel; forging `reporter_id`; insert with `status != 'open'` |
| `chat_reports` select | reporter reads own report | another reporter's report; SA (not a moderator) |
| `chat_reports` update | office/chair action it with `actioned_by`/`actioned_at` | reporter editing the decision; deleting a report (no DELETE grant) |
| `chat_messages` delete | office/chair under the moderation policy | author deleting another author's message; `super_admin` outside break-glass |

## 5. Org scoping (two-org readiness, PLAN §7)

Even though only CQST is seeded, the suite must already prove the boundary so a school can
be seeded without a policy rewrite.

| Case | Allow | Deny |
|---|---|---|
| `app.is_org_member(uid, org)` | a CQST member for `CQST` | a CQST member for a second org; an anon caller |
| `app.is_org_office` / `is_org_chair` | the seat holder of that org | the other org's seat holder; a role without the seat |
| org-scoped table read | rows with `org_id = active_org_id` | rows from the other org, even for `super_admin` |
| seat transfer | the old holder loses the seat, the new holder gains it | the mailbox field changes; an account is created |

## 6. `super_admin` break-glass

| Case | Allow | Deny |
|---|---|---|
| Academic queue read (`leave`, `claims`, `progress`) | only with a recorded break-glass reason | a normal read with no reason; a write without an audited reason |
| `policy.manage`, `settings.manage`, `email.templates.manage` | SA | office, chair, prof |
| `records.override` / `leave.override` | SA with a written justification | a silent override; a second override in the same record without a new reason |

## Definition of done for this checklist

- [ ] Every "deny" row fails with `42501` / zero rows, not with a client-side check.
- [ ] The allow rows assert the row is actually returned (not just "no error").
- [ ] Course-based roles have a fixture account in the seed, not a hand-inserted row.
- [ ] The new cases run in the same `BEGIN … ROLLBACK` and leave no residue.
- [ ] `npm run test:rls` is green against a freshly reset local database
      (`npx supabase db reset`).

Do not add Playwright or `tests/e2e/` for any of this: the repository has no E2E harness,
and role enforcement is a database property.
