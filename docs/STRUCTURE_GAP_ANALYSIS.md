# Structure gap analysis — CQST portal vs the real IIT Mandi hierarchy

Status: **analysis only. No code, schema, RLS or test changes.**
Branch: `feature/cqst-standalone` (migration head `0045_multi_org.sql`, unapplied draft).
Date: 2026-12-13.

> **Scope correction (same day):** Deans, Director, Registrar, Senate and anything above
> chair are **out of platform scope**. The platform is limited to students, school/centre
> office, chair, guide/PI and the platform super-admin. Findings about dean routing are
> informational only and must not be implemented. CQST remains the only seeded org; no
> other school/centre, mailbox or account may be created.

Inputs: [`REQUIREMENTS_CQST_NEXT.md`](./REQUIREMENTS_CQST_NEXT.md),
[`USE_CASES.md`](./USE_CASES.md), [`ROLE_TEST_CHECKLIST.md`](./ROLE_TEST_CHECKLIST.md),
[`NOTIFICATIONS_AND_SCALE.md`](./NOTIFICATIONS_AND_SCALE.md),
[`MULTI_ORG_SCHEMA.md`](./MULTI_ORG_SCHEMA.md), [`ORDINANCE.md`](./ORDINANCE.md),
`src/lib/rbac.ts`, `src/lib/access.ts`, `src/lib/roles-guide.ts`,
`supabase/migrations/0043_audit_hardening.sql`, `supabase/migrations/0044_cqst_features.sql`.

Institute facts: <https://iitmandi.ac.in/institute/deans>, <https://iitmandi.ac.in/directory>,
PhD Ordinance 2026 (R.6–R.12), M.Tech (R) Ordinance (R.8, R.11), PhD/M.Tech Ordinance
(R.8–R.12), PhD brochure (HTRA: 8 h/week, paid on attendance and TA performance).

> Evidence note. `0043` contains **no** org-scoped table list. The scoped list lives in
> `docs/MULTI_ORG_SCHEMA.md` §4 and `supabase/migrations/0045_multi_org.sql`; it is treated as
> the input. `0045` is a draft: it was parsed, not applied (`MULTI_ORG_SCHEMA.md` §9), and no
> `org_*` table exists in any applied migration. No app file references a 0044/0045 table
> outside `src/types/database.ts` (grep, 2026-12-13).

Institute structure used as the reference model:

| Tier | Real units | Authority |
|---|---|---|
| Institute | Director, Registrar + Registrar Office, Academics Section (Dean Academics, Associate Deans Courses/Research, Deputy Registrar Academics), Deans (Academics, Students, Faculty, DCS, SRIC, F&A, I&S, DORA), SRIC, F&A, DORA | Senate/BoG statutory; sanction, appointment, records |
| School/centre | 9 schools (SCEE, SCS, SBB, SMSS, SPS, SMME, SCENE, SHSS, SoM) + CQST, CAIR, IKSMHA, AMRC, C4DFED, CHCi, C3DAR, BioX, CCE | Chairperson/Coordinator + school/centre office; DC/APC constitution |
| Group/project | research group under one guide; projects under a PI with JRF/SRF/RA/Co-PI | guide (academic), PI (project) |
| Person | scholar (PhD/iPhD/joint/M.Tech(R)/M.Tech-CW/B.Tech/M.Sc), postdoc, project staff, intern | role keys |

---

## 0. What the code actually has

| Layer | Present | Absent |
|---|---|---|
| Roles | 15 keys incl. `btech`, `msc` (`src/lib/rbac.ts`, `0044` §1) | dean, registrar/academic section, SRIC, school-office staff, TA incharge, committee chair, co-guide, external supervisor, Co-PI, MTP/internship supervisor |
| People model | `profiles`, `advisor_assignments` (primary flag + status), `prof_groups` (unique advisor), `project_members` (`pi/co_pi/jrf/srf/ra/staff`) | applied membership/org tables, registration events, advisor roles, external advisors |
| Academic review | `scholar_committees` (dc/apc), `scholar_committee_members` (internal + external token), `scholar_progress_reports` (submitted/approved/returned) | committee vote, outcome per member, cadence, course list, zeroth report, meeting link |
| Windows | `freeze_windows`, `claim_cycles`, `review_cycles`, `app.is_frozen`, `app.claim_window_open`, `app.review_window_open` (`0044` §3) | any policy or action that calls them; any UI |
| TA | `ta_incharge_assignments`, `ta_duties`, incharge update policy + guard (`0044` §2) | role key, action, page, allocation plan, load rule, attendance |
| Money | `claims` + `claim_items` + `claim_approvals`, `project_members.stipend` | stipend/payroll record, monthly attendance, hold/release, cycle link |
| Ops | bookings, rooms, meetings, tickets, office requests (5 categories), resources, compute, chat, tasks, calendar, announcements | seat/org admin, moderation UI, unified calendar, org-scoped export |
| Notifications | `notifications` table, best-effort inserts (`src/server/email/notify.ts`), email outbox | notification centre, preferences, policy engine, push, digests |
| Org layer | draft `0045` only | everything in production |

---

## 1. Missing roles and entities

| ID | Missing actor | Real-world who | Should see / do | Where it belongs |
|---|---|---|---|---|
| E1 | **Dean (Academics)** | Institute sanction authority; appoints guide/co-guide/caretaker; receives conversion and DC/APC recommendations | Sanction medical, maternity, paternity, special, duty, research leave (Chair endorses, Dean sanctions — already labelled in `src/components/leave/leave-chair-review.tsx:53`); approve guide/co-guide change and M.Tech→PhD conversion; no research content beyond the record | New institute-scope actor (see C5). `leave_requests.sanctioning_authority` already allows `dean_academics` (`0015:1011`) but has no stage, queue or role. Add `roles` key + `rbac.ts` + leave stage; `src/app/(app)/approvals` |
| E2 | **Registrar / Academics Section** | Registrar, Deputy Registrar (Academics), Superintendent, academic office staff | Registration and enrolment status, scholarship sanction letters, thesis/degree record, leave-forwarding receipt; read-only projection, no supervisor notes | Institute-scope role; `profiles` registration fields or a `student_registrations` table; `/admin/records` |
| E3 | **School/centre office team** | e.g. C3DAR office assistant, CHCi junior assistant, C4DFED junior technical superintendent — several people, one office | Day-to-day operations split by function (accounts, records, TA, bookings) without each holding full org authority | Today one `office` grant carries every power (`ROLE_PERMISSIONS.office`); `0045` draft reduces it to one seat (`is_org_office`). Needs `org_office_staff` (many users) + `office` seat = signatory only |
| E4 | **TA incharge** | Professor nominated for the semester | Approve/return TA duties, see load per scholar, sign attendance; academic sign-off separate from office allocation | Table exists (`ta_incharge_assignments`), policy exists (`0044:556`), but no role key, action, page or nav item. Add `ta_incharge` capability (secondary, like `resources_manager`) |
| E5 | **DC/APC chair (nominee)** | Chairperson or nominee; **must not be the guide** | Convene the committee, record majority decision, record dissent, set 3–6 month remediation, recommend cancellation | `scholar_committee_members.member_role='chair'` exists but carries no authority and no "chair ≠ guide" constraint (`0033:152`) |
| E6 | **Co-guide** | Second supervisor: retirement, external registration, interdisciplinary | Same read access as guide; **does not** decide leave/claims alone; votes in DC/APC | `advisor_assignments` has only `is_primary`; add `advisor_role ('guide','co_guide','caretaker')`; `app.is_advisor_of` must filter primary |
| E7 | **External joint-PhD supervisor / observer** | Off-portal faculty at the partner institute | Research progress only; no leave, claims, accounts, directory, chat | `scholar_committee_members.external_*` + token exists; needs a scoped observer entity, default expiry and a "progress-only" projection |
| E8 | **Project Co-PI** | Co-investigator on a funded project | Approve project member claims/leave when delegated by the PI; see project roster | `project_members.member_role='co_pi'` exists; `projects.pi_id` is the only authority and `src/server/actions/projects.ts:163` checks only `pi_id` |
| E9 | **Course-based supervisor (MTP / internship)** | Professor running B.Tech/M.Sc MTP or an intern | Allocate, supervise, evaluate, approve the intern's record; no stipend path for MTP | No entity. `intern` is a role with no supervisor link; `btech`/`msc` have no project record |
| E10 | **SRIC / F&A office** | Society for Research and Industrial Consultancy; finance | Project-staff appointment, stipend release, claim settlement; receives project-staff leave after the PI (`ORDINANCE.md` §2: "project staff → PI → SRIC/office") | Institute/office-scope actor; not in any role list. Needed for C6 |
| E11 | **Medical officer / warden** | Institute medical centre, hostel | Medical leave verification, hostel absence record | `leave_requests.medical_officer_verified` is a boolean with **no actor** (`0043:120`). Either add the actor or drop the field (C-list) |
| E12 | **Alumni / suspended member** | Graduated or suspended person | Read-only history or no access | Exists as `profiles.status`; `org_memberships.status` only in draft; no lifecycle workflow |

---

## 2. Missing relationships

| ID | Relationship | Current state | Needed |
|---|---|---|---|
| R1 | **Joint appointment** (faculty in two schools/centres) | `profiles.affiliation` is a single hard-coded enum (`0033:71`, values `cqst/sps/scee/smss/other`); `prof_groups` has `unique (advisor_id)` (`0017:11`) | `org_memberships` (many orgs, one primary) + membership-scoped group ownership; drop the affiliation enum from authority decisions |
| R2 | **Guide vs co-guide vs caretaker** | `advisor_assignments.is_primary` exists, but `app.is_advisor_of()` (`0043:34`) ignores it: a co-guide is treated as the guide for leave and claims | `advisor_role`; primary-only decision authority; co-guide read + committee vote |
| R3 | **External observer scope** | Token holder sees every approved progress report of the scholar; `token_expires_at` is nullable and `notifyCommittee` treats `null` as never-expiring (`src/server/actions/progress.ts:487`) | Explicit observer scope (progress only), default expiry, revocation, deny test for leave/claims |
| R4 | **Project membership ≠ group membership** | Separate tables, but `/projects` is `ACADEMIC_STAFF` only (`src/lib/access.ts:78`), so JRF/RA cannot open the project they belong to; `projects` has no `org_id` (deferred) | Member route + project-scoped tasks/chat; org predicate |
| R5 | **JRF → PhD conversion** | No record; a `user_roles` swap changes the claim route (`guide` → `guide_chair`), leave entitlement (20 → 30), TA eligibility; the `project_members` row survives with no end date | `registration_events` (kind, effective date, authority, reason) + a conversion action that closes project membership and re-issues balances |
| R6 | **One group, many projects** | Supported (`pi_id` + `project_members`), but Co-PI has no authority and project pages are staff-only | `is_project_authority(project)` helper covering PI + Co-PI delegation |
| R7 | **Student ↔ guide ↔ committee** | `scholar_committees` has no link to `advisor_assignments`; `member_role='guide'` is never populated; a guide change leaves the old guide on the committee | Link committee to the live guide assignment; propagate guide change |
| R8 | **Seat ↔ role grant** | `user_roles` and `org_role_seats` are parallel authorities with no FK; `app.is_org_chair/office` use a one-way "seat-wins" bridge; `transfer_chair()` edits `user_roles` only | One authority (seat), roles as capability only; seat transfer re-routes queues |
| R9 | **TA guide sources** | Three: `profiles.ta_guide_id`, `ta_guide_history` (`0043:1121`), `ta_duties.guide_id` — not linked; `assign_ta_guide` does not touch duties | One source (`ta_duties.guide_id` resolved from the live assignment) |
| R10 | **Student ↔ funded seat ↔ stipend ↔ TA** | `project_members.stipend` is the only money field; no link between admission, funding source, monthly stipend and TA duty | `funding_assignments` (source, amount, period, status) linked to registration and TA |

---

## 3. Missing workflows

| ID | Workflow | Today | Missing steps |
|---|---|---|---|
| W1 | **TA allocation + incharge approval** | Tables + policies only; no action or page | Semester plan, per-scholar load, propose → incharge approve/return → complete, attendance, event duties, min/max load check |
| W2 | **DC/APC annual review + course recommendations** | Scholar uploads a PDF; guide (or office/chair/SA) approves; committee is emailed a link | Zeroth meeting + course list (12/15 credits), annual report forwarded by guide, committee vote per member, outcome, 3–6 month remediation, biannual after year 5/6, cancellation recommendation |
| W3 | **Stipend / payroll inputs** | Nothing | Monthly attendance, TA performance flag, hold/release, no-arrears rule, probation flag, export to F&A/SRIC |
| W4 | **Course-based leave/claims** | Office proxy entry only (A1) | Decision: self-service or office-only; internship stipend; claim eligibility |
| W5 | **Internship / MTP supervision** | Nothing | Supervisor allocation, milestones, evaluation, certificate, internship stipend |
| W6 | **Project PI / Co-PI change** | No function, no audit | Transfer authority, delegate Co-PI, re-route pending approvals, notify members |
| W7 | **Guide change / co-guide addition / caretaker** | Rows can be inserted in `advisor_assignments`; no function, no audit | DC recommendation → Chair → Dean (Academics) appointment; propagate to committees, TA, claims, progress, chat |
| W8 | **Seat holder change (office, chair)** | Only `transfer_chair()` (`0043:732`), role-based, requires `affiliation='cqst'`; no office-seat equivalent, no UI | `transfer_org_seat()` from 0045 + UI + queue re-routing + audit; retire `transfer_chair` |
| W9 | **Student seat / registration change** | None | Funded-seat change, registration freeze/grace, conversion, alumni, suspension |
| W10 | **Freeze / grace setup and enforcement** | Tables and helpers exist; **no policy or action calls them**; no UI | Office window editor; insert/update denial when frozen; read-only after freeze; correction window (A4) with audit |
| W11 | **Yearly claim submission** | `claim_cycles` exists; `claims` has no `claim_cycle_id` or `academic_year`; unlimited claims any time | One batch per year, group batch reference (A5), cycle link, freeze, read-only after all stages |
| W12 | **School data export** | Only leave, claims, onboarding, users (`src/app/api/export/*`, `src/app/(app)/admin/users/export`) | Student register, TA load, claims by cycle, committee outcomes, freeze state; org column; audit the export |
| W13 | **Onboarding of institute-level and external actors** | Public form only for 11 org role keys; faculty branch creates a `prof` account | Dean/registrar/SRIC accounts, external committee/observer invitation, no account for external supervisor |
| W14 | **Committee meeting** | `meetings` exists, not linked to `scholar_committees` | Committee meeting, quorum, minutes, vote record, action items |

---

## 4. Missing rules

| ID | Rule | Evidence of absence | Required rule |
|---|---|---|---|
| U1 | Leave/claim eligibility per role | `CLAIMANT_ROLES` omits `iphd`, `joint_phd`, `mtech_coursework` while `/claims/new` admits them (`src/lib/access.ts:52` vs `:122`, gap G1); `btech`/`msc` have no `leave.request`; `intern` has none; no chair-own chain (G7); postdoc without a guide is undocumented (A2) | One table: role × module × allowed/denied/proxy, cross-checked by a unit test |
| U2 | Sanction authority per leave type | `sanctioning_authority ∈ ('chair','dean_academics')` (`0015:1011`) but no dean stage/actor; chair decides all | Type → authority matrix, enforced as a stage |
| U3 | TA minimum/maximum load | `ta_duties.hours` has no aggregate rule; HTRA requires 8 h/week; probation (CGPA < 6.5) means no TA | Per-semester min/max, probation block, over-allocation block |
| U4 | Stipend/funding-driven leave and hold | No stipend table; no link between fellowship hold and leave/progress | Scholarship hold on late/unsatisfactory report, no arrears, release on clearance |
| U5 | Progress cadence and consequence | `review_cycles` is a window, not a cadence; no per-scholar counter; no strike model | Annual for years 1–5 (6 for UG entry), biannual after; two unsatisfactory → cancellation |
| U6 | Approval authority per office request | One `DECIDER_ROLES` for all 5 categories (`src/server/actions/office-requests.ts`) | Per-category routing (office, chair, finance, IT, lab incharge) |
| U7 | Freeze / read-only / correction window | Helpers unused; no `is_frozen` check in `src/server/actions/leave.ts` or `claims.ts` | DB denial + action message; office correction audited with reason |
| U8 | Seat vs team authority | One office seat per org; no distinction between operational staff and signatory | Team members act; only the seat signs |
| U9 | Co-guide decision limit | `is_advisor_of` returns true for any non-primary accepted advisor | Only the primary guide decides; co-guide reads/votes |
| U10 | Confidentiality per record | Committee sees approved reports only; medical leave forwarded to Dean but stored with the same access as personal leave | Field-level masking per record type; dean-only medical detail |

---

## 5. Missing UI, notifications, calendar, export

| ID | Surface | State | What the office/chair/guide/student cannot do today |
|---|---|---|---|
| I1 | **Notification centre** | `notifications` table + inserts; no route, no preferences, no unread badge (`src/components/layout/nav-config.ts` has no item) | See, filter or mark notifications; choose channels |
| I2 | **Email policy engine** | `NOTIFICATIONS_AND_SCALE.md` contract only; no `notification_preferences` table, no caps/quiet hours/dedupe/digest job | Rely on mail without caps or a digest; no per-category opt-out |
| I3 | **Seat/org admin** | No `/admin/org`, no seat UI; `0045` unapplied | View or transfer the office/chair seat, see holder history |
| I4 | **TA** | No route, no action | Allocate a semester, approve as incharge, see load |
| I5 | **Windows** | No route | Set a claim/review window, freeze a person or group, reopen with grace |
| I6 | **Committee** | `/admin/committees` composes the committee only (`src/app/(app)/admin/committees`) | Convene, vote, record outcome or dissent, see the annual cycle |
| I7 | **Stipend/payroll** | Nothing | Record attendance, hold or release a stipend |
| I8 | **Office counter** | 5 categories: arrangement, procurement, maintenance, IT, other (`0040:16`) | Request a bonafide certificate, stipend letter, TA record, internship letter, MTP allocation |
| I9 | **Calendar** | `/calendar`, `/calendar/academic`, meetings, events, task due dates are separate; `academic_calendar_items` has holiday/deadline/exam/notice only, no personal items (`0026:26`) | See one agenda; add a private task; see office deadlines next to holidays |
| I10 | **Export** | Leave, claims, onboarding, users only; no org filter | Export the student register, TA load, committee outcomes, claims by cycle |
| I11 | **Project page for members** | `/projects` is `ACADEMIC_STAFF` (`src/lib/access.ts:78`) | A JRF or scholar cannot open their own project |
| I12 | **Chat moderation** | `chat_reports` appears only in `src/types/database.ts` | Report a message, action a report, see the moderation ledger |
| I13 | **Role reference** | `ROLE_GUIDES` omits `iphd`, `joint_phd`, `mtech_coursework`, `btech`, `msc`, `intern`; `CAPABILITIES` lists no `btech`/`msc`; `AFFILIATIONS` is a 5-value enum with SCEE labelled "School of Chemical Engineering" (`src/lib/onboarding.ts`) | Trust `/guide` for the roles that exist |
| I14 | **Approvals queue** | One `/approvals` for leave + claims; no TA, DC, seat or onboarding tab | Work a mixed queue by type; see scope |

---

## 6. Missing security and enforcement

| ID | Issue | Evidence | Consequence |
|---|---|---|---|
| S1 | **Org isolation not in force** | `0045` unapplied; no `org_id` in the applied schema; `audit_log`, `projects`, `scholar_committees`, `advisor_assignments`, `notifications`, `meetings`, `chat`, calendar are deferred (`MULTI_ORG_SCHEMA.md` §8) | A second org cannot be seeded safely; "org-first RLS" is a claim, not a property |
| S2 | **Seat binding missing** | `transfer_chair()` edits global `user_roles`; `app.guard_one_live_chair` (`0043:978`) allows **one chair institute-wide**; seats are a separate draft table | A second org cannot have a chair; seat transfer cannot be audited as a seat event |
| S3 | **Super-admin break-glass not enforced** | `super_admin` is in `EVERYONE` (`src/lib/access.ts:21`), `canRaiseFor`, `canDecideClaims`, `CENTRE_ROLES` in `progress.ts:39`; `audit_log` has **no** reason/duration/scope columns (`0001:909`) | SA reaches academic queues silently, contrary to requirements §1/§5 |
| S4 | **Office cannot read the audit log** | `audit_log_select` is chair/super_admin or own row (`0002_rls.sql`) | The role required to audit corrections (A4) cannot verify them |
| S5 | **Freeze unenforced** | `app.is_frozen` is defined (`0044:251`) and called by **no policy**; no action checks it | Office freeze is cosmetic; late claims/leave still insert |
| S6 | **PI authority missing** | `claim_approvals_insert` stage 1 requires `app.is_advisor_of(claimant)` or office/chair/SA (`0043:349`); `can_approve_leave` likewise (`0043:213`); `canDecideClaim` uses advisor only (`src/components/claims/data.ts:98`) | A PI who is not the advisor cannot approve their JRF's claim or leave; it falls to office/chair |
| S7 | **Co-guide over-authority** | `is_advisor_of` has no `is_primary` filter | Any co-guide can approve leave/claims at stage 1 |
| S8 | **External tokens never expire** | `scholar_committee_members.token_expires_at` nullable (`0033:163`); `progress.ts:487` treats null as live | A former external examiner keeps a working link to the scholar's reports |
| S9 | **RLS coverage thin** | `tests/rls/rls-suite.mjs` covers 7 roles; checklist asks for btech/msc/intern, TA incharge, frozen window, two-org (`ROLE_TEST_CHECKLIST.md`) | New surface ships untested for deny |
| S10 | **PII exposure in staff reads** | `profiles_select` gives chair/office/SA the full row including `*_enc` (`0002_rls.sql`); directory masks, table policies do not | Office needs bank data for settlement, but there is no field-level policy or read audit |
| S11 | **Chat safety incomplete** | No report UI, no retention policy implementation, no moderator reason field beyond `action` text (`0044:456`) | Ragging/harassment reporting is a table, not a capability |
| S12 | **Alumni/suspended reads** | `profiles.status` gates sign-in; no membership status; draft counts alumni as members for reads | A graduated person may keep org-wide reads once membership lands |

---

## 7. Prioritised correction backlog

Acceptance tests are named where they must live. E2E is **not** available in this repo
(`AGENTS.md`); do not claim it.

### 7.1 CQST standalone (this cycle)

#### P0 — authority and correctness

| ID | Gap | Change | Target files / tables | Acceptance test | Depends on |
|---|---|---|---|---|---|
| B1 | E1, U2, C3 | Add the **Dean (Academics) sanction stage** for medical/maternity/paternity/special/duty/research leave; chair endorses, dean sanctions; record both signatures | new `supabase/migrations/0046_authority.sql` (leave stage enum/approval row), `src/server/actions/leave.ts`, `src/components/leave/leave-chair-review.tsx`, `src/lib/rbac.ts`, `roles` seed, `src/app/(app)/approvals` | `tests/rls/rls-suite.mjs`: chair cannot finalise a `dean_academics` leave (42501); dean can; record shows both stages. `tests/unit/leave-routing.test.ts`: type → authority matrix | C5 decision (institute tier) |
| B2 | E8, S6, C6 | **PI/Co-PI project authority** for project-staff leave and claims; reason `project_members`, not advisor | `app.is_project_authority()` in `0046`, `claim_approvals_insert`, `app.can_approve_leave`, `src/components/claims/routing.ts` (`'pi'` route), `src/components/claims/data.ts`, `src/server/actions/leave.ts` | RLS: PI (not advisor) approves JRF claim and leave; another PI denied; chair denied at stage 1; office can still settle | B1 pattern |
| B3 | E5, E6, E7, R2, R3, S7, S8 | **Guide / co-guide / external observer** split: `advisor_role`, primary-only decisions, default token expiry, progress-only scope | `0046` (`advisor_assignments.advisor_role`, `app.is_advisor_of` primary filter), `src/server/queries/advisor.ts` or equivalent, `progress.ts`, `src/app/(app)/admin/advisees`, `scholar_committee_members` | RLS: co-guide reads, cannot decide; expired token returns zero rows; observer cannot read leave/claims | none |
| B4 | W2, U5, E5, C1, C2 | **Committee decision model**: kind mapping fixed (DC = PhD/iPhD/joint, APC = M.Tech(R)/M.Sc), vote per member, outcome, dissent, cadence, 3–6 month remediation | `0046` (`committee_reviews`, `committee_votes`, fix `scholar_committees.kind`), `src/server/actions/committees.ts`, `progress.ts`, `src/app/(app)/admin/committees`, `src/components/committees/*` | Unit: guide cannot approve alone when a committee exists; majority recorded; two unsatisfactory flags cancellation. RLS: non-member cannot vote | C1 decision |
| B5 | W10, U7, S5, A4 | **Freeze/grace enforcement + audited correction window** | `0046` policies on `leave_requests`, `claims`, `scholar_progress_reports` calling `app.is_frozen`; `src/server/actions/leave.ts`, `claims.ts`, `progress.ts`; `audit_log` reason | RLS: frozen insert denied; inside grace allowed; after office freeze read-only; office correction writes an audit row with reason | none |
| B6 | W11, C14 | **Yearly claim cycle**: `claims.claim_cycle_id`, `academic_year`, one batch per cycle, group batch ref (A5), read-only after all stages | `0046` (`claims` columns + FK `claim_cycles`, `claim_batches`), `src/server/actions/claims.ts`, `src/app/(app)/claims` | RLS: second batch in the same cycle denied; claim outside the window denied; frozen cycle read-only | B5 |

#### P1 — operations and the office's real work

| ID | Gap | Change | Target files / tables | Acceptance test | Depends on |
|---|---|---|---|---|---|
| B7 | W1, E4, U3 | **TA end-to-end**: semester plan, allocate, incharge approve/return, complete, load aggregate, probation block, 8 h/week rule | `src/server/actions/ta.ts` (new), `src/app/(app)/admin/ta` (new), `src/components/ta/*` (new), `ta_duties` (`0044` already supports approve) | Unit: over-allocation blocked; probation scholar blocked. RLS: incharge approves only own duty; office edits load; scholar reads own | none |
| B8 | W3, R10, U4 | **Stipend/payroll inputs**: monthly attendance, TA performance, hold/release, no arrears; export | new `funding_assignments`, `stipend_months` in `0046`/`0047`; `src/server/actions/stipend.ts`; `src/app/(app)/admin/stipend` | RLS: PI/office write, scholar reads own; finance export contains no bank data. Unit: held month cannot be paid twice | B7 |
| B9 | I1, I2, S4 | **Notification centre + preferences + policy engine**: `/notifications`, `notification_preferences`, caps, quiet hours, dedupe, digest | `src/app/(app)/notifications`, `src/components/notifications/*`, `src/server/email/notify.ts`, new `notification_preferences`, `email_policy` tables | Unit: cap honoured, duplicate suppressed, quiet hours queued. RLS: own rows only | none |
| B10 | E3, U8, W8 | **Office team + seat**: many operational staff, one signatory seat; keep CQST-only | `0046`/`0047` `org_office_staff` (or office membership), seat checks in `src/lib/access.ts`; `transfer_chair` → `transfer_org_seat` | RLS: team member can act but cannot sign; seat holder change moves the queue; old holder loses it | C4 decision |
| B11 | W4, W5, E9, A1 | **Course-based students + internship/MTP**: decide A1, add supervisor, internship stipend, claim eligibility | `0046` (`internships`, `mtp_projects`), `src/lib/access.ts` (`CLAIMANT_ROLES`), `src/server/actions/leave.ts`, `claims.ts`, onboarding | RLS: B.Tech raises own leave once A1 allows it (or office proxy stays); MTP supervisor approves own student only | A1 decision |
| B12 | W12, I10 | **Export suite** with audit: register, TA load, claims by cycle, committee outcomes | `src/app/api/export/{students,ta,committees}`, `src/server/actions/exports.ts`, `records.print`/`reports.export` checks | Unit: export row count matches the query; RLS: scholar cannot call the route; audit row written | B5, B7 |
| B13 | U6, I8 | **Per-category office request routing** and the missing counter types (bonafide, stipend letter, TA record, internship, MTP) | `0040` enum extension, `src/server/actions/office-requests.ts`, `src/app/(app)/requests` | RLS: IT category decides with IT incharge; scholar cannot decide | none |
| B14 | S3, S4 | **Break-glass record + office audit read**: reason/duration/scope columns, SA removed from academic routes, office read for its own org | `audit_log` columns, `src/lib/access.ts`, `src/server/actions/claims.ts`, `leave.ts`, `progress.ts`, `audit_log_select` | RLS: SA read without reason denied; with reason allowed and audited; office reads CQST rows only | none |

#### P2 — polish and completeness

| ID | Gap | Change | Target | Acceptance |
|---|---|---|---|---|
| B15 | I9, W14 | Unified calendar (academic + office deadlines + personal + committee meetings) | `academic_calendar_items`, new `calendar_items` or extend; `src/app/(app)/calendar` | One agenda query returns all four sources; private item invisible to others |
| B16 | I12, S11, S12 | Chat moderation UI, retention, alumni read rule | `src/app/(app)/admin/chat`, `chat_reports` action, retention job | Report → action → audit; alumnus loses org-wide read |
| B17 | I13, C10, C11 | Role guide + capability table + affiliation enum corrected | `src/lib/roles-guide.ts`, `src/lib/onboarding.ts`, `0033` check | Unit: every `RoleKey` has a guide; every affiliation value is a real IIT Mandi unit |
| B18 | I6, W14 | Committee meeting + minutes link, dissent display on the record | `meetings`, `meeting_minutes`, `scholar_committees` | Meeting references the committee; minutes visible to members only |
| B19 | E12, S12 | Alumni/suspension lifecycle | `org_memberships.status`, `profiles.status`, session guard | Alumni signs in read-only; org reads narrowed |
| B20 | R4, I11 | Project page for members, project chat/tasks | `src/lib/access.ts` `/projects`, `chat_channels`, `workspace_tasks` | JRF opens own project; cannot open another |

### 7.2 Multi-org (deferred; do not start before 7.1 P0)

| ID | Gap | Change | Target | Acceptance | Depends on |
|---|---|---|---|---|---|
| M1 | S1 | Apply the org foundation: `org_units`, `org_memberships`, `org_role_seats`, `org_id` + backfill + helpers | `0045_multi_org.sql` (review, then apply), `src/types/database.ts` | Two-org RLS: CQST row invisible to org B; backfill leaves no profile without a primary | 7.1 P0 |
| M2 | S2, R8, C12 | Seats are the only authority; retire the global chair trigger and `transfer_chair` | `0043:978` trigger, `0043:732`, `0045` `transfer_org_seat` | Chair in each org; transfer is audited as `org.seat.transfer`; old holder denied same request | M1 |
| M3 | S1 | Close the deferred policies: projects, project_members, committees, advisor_assignments, notifications, meetings/rooms/events, chat, calendar | `0046`/`0047` policies | Each table has an org predicate and a deny test | M1 |
| M4 | W12, I1, I9 | Org-scope exports, notifications, calendar, TA, cycles | as B7–B12 + `org_id` | Org B export contains zero CQST rows | M3 |
| M5 | S9 | Two-org RLS suite, allow **and** deny, per role | `tests/rls/rls-suite.mjs` | Green on a fresh `npx supabase db reset` | M1–M4 |
| M6 | — | Session active-org switch (server-set GUC), not primary-membership default only | `src/server/auth/session.ts`, `src/lib/access.ts` | A two-org user writes into the selected org only | M1 |
| M7 | E1, E2, E10, C5 | Institute tier: dean/registrar/SRIC as `org_units.kind='institute'` seats (or a separate authority plane) | `0045`, `rbac.ts`, `leave` stages | Dean acts across schools but sees only forwarded records | C5 decision |
| M8 | R1 | Joint appointment: second membership, primary flag, group ownership scoped | `org_memberships`, `prof_groups` | A joint professor appears in both schools; decisions use the primary org | M1 |
| M9 | C9 | Org mail identities, sender resolver, inbound opt-in | `org_mail_identities`, `src/server/email/*` | CQST mail from the platform identity; a school uses its own | M1 |
| M10 | I2 | Per-org caps, quiet hours, suppression isolation | notification/email policy tables | No cross-org suppression leak | M9 |

---

## 8. Contradictions and assumptions to resolve before coding

| ID | Conflict | Sources | Resolution needed |
|---|---|---|---|
| C1 | **Who decides progress: guide or committee?** Requirements say "guide is the decision maker; APC/DC records/closes". The IIT Mandi ordinance says the DC/APC reviews and decides by **majority**, and fellowship continuation is based on its recommendation; two unsatisfactory reports cancel registration | `REQUIREMENTS_CQST_NEXT.md` §4; `USE_CASES.md` §3 note 23; PhD Ordinance R.12, M.Tech(R) R.11 | Pick one. Recommended: guide forwards, committee decides progress/fellowship, chair signs the record. Otherwise the portal contradicts the ordinance it is meant to serve |
| C2 | **DC/APC assignment is inverted** | `0033_onboarding_and_committees.sql:140` ("DC for M.Tech (R), APC for PhD / iPhD"); `USE_CASES.md` role table ("MT … DC instead of APC"); ordinance: PhD/iPhD → DC, M.Tech(R)/M.Sc → APC | Swap the mapping; migrate existing rows; add a check constraint by role |
| C3 | **Dean (Academics) is labelled but absent** | `0015:1011` allows `dean_academics`; `leave-chair-review.tsx:53` prints "Dean (Academics) sanction"; no dean role, stage or queue; requirements never mention a dean | Add the actor and stage (B1), or remove the label and accept chair-only sanction (contradicts the institute) |
| C4 | **"Each org has exactly one office seat"** | `REQUIREMENTS_CQST_NEXT.md` §2; real schools/centres have an office with several staff (Superintendent, Junior Assistant, office assistant) | Distinguish **office team** (many users) from **office seat** (signatory). Otherwise one person holds all operational power |
| C5 | **"CQST is an independent centre, no parent"** vs dean/registrar authority above it | `REQUIREMENTS_CQST_NEXT.md` §2, `MULTI_ORG_SCHEMA.md` §1 | Model an institute tier for **authority** (dean, registrar) without making it a membership parent, or add `parent_id` and accept a hierarchy |
| C6 | **Project-staff chain** | `USE_CASES.md` §2: "PI/guide is final, single stage"; `ORDINANCE.md` §2: "project staff → PI → SRIC/office"; code: advisor only, no PI, no SRIC | Decide PI → SRIC (recommended, matches the form) and implement B2 + E10 |
| C7 | **TA incharge approval** | `USE_CASES.md` gap G2 says the incharge cannot approve; `0044:556-581` adds `ta_duties_incharge_update` and `guard_ta_duty_update` | G2 is stale. The SQL exists; the **app layer** is missing. Update the doc and build B7 |
| C8 | **Freeze is described as enforced** | Requirements §7 ("after freeze: read-only"); `0044` header ("deliberately not enforced from application code yet"); no policy calls `is_frozen` | Treat freeze as **not implemented**, not "partially". B5 is the whole feature |
| C9 | **"Static mailboxes stay empty"** | `REQUIREMENTS_CQST_NEXT.md` §2/§6; IIT Mandi already publishes functional addresses (`chaircqst@iitmandi.ac.in`, `chairscee@…`, `deansric@…`) | The portal must not **create** a mailbox, but "empty forever" is false. Resolve the sender/reply-to resolver to use existing institute addresses when authorised |
| C10 | **Affiliation is a hard-coded 5-value enum** | `0033:71`, `src/lib/onboarding.ts` `AFFILIATIONS` — SCEE labelled "School of Chemical Engineering"; SCS/SBB/SMME/SCENE/SHSS/SoM and every centre missing | Replace with `org_units` (or a complete unit list). This directly contradicts "org_units, not a hard-coded enum" |
| C11 | **Role set drift** | `resources_manager` is in `rbac.ts` but outside the requirements list (G8); `roles-guide.ts` says the chair "creates PhD, faculty and office accounts" while `REQUIREMENTS` §5/§6 give the office the queue; `USE_CASES` §1 note 2 says SA still reaches `/admin/onboarding` | One role list, one account-creation owner. Fold `resources_manager` into office/chair or document it as a capability |
| C12 | **Two chair-transfer mechanisms** | `0043:732` `transfer_chair()` (global `user_roles`, requires `affiliation='cqst'`); `0045` `transfer_org_seat()` (seat table, any org) | One mechanism. `affiliation='cqst'` also makes a joint-appointed SPS professor ineligible to chair CQST |
| C13 | **SA is "platform only" but still a data actor** | Requirements §1/§5; `src/lib/access.ts:21` `EVERYONE`; `canRaiseFor`/`canDecideClaims` include SA; `progress.ts` `CENTRE_ROLES` includes SA; `audit_log` has no break-glass reason | Remove SA from data routes except an explicit, audited override (B14) |
| C14 | **"One yearly claim submission"** vs no year on `claims` | Requirements §7; `claims` has no `academic_year`/`claim_cycle_id`; `claim_cycles` is unreferenced | Add the link (B6). Until then "yearly once" is unenforceable |
| C15 | **Committee replacement has no history** | `0043:1007` drops the unique key and adds a partial unique index on `active`; `status` is only `active/closed` with no reason, date or authority | Add `closed_on`, `closed_by`, `reason`; keep the old committee visible to the record |
| C16 | **Joint-PhD observer scope is undefined** | Requirements A3; token sees **all approved reports**; no screen list, no expiry | Decide A3 (recommended: reports + committee outcomes, nothing else), then encode it in a view and a deny test |
| C17 | **TA incharge identity undecided** | Requirements A6 asks "professor, office nominee, or both"; `0044` enforces **one live incharge** (`ta_incharge_one_live_idx`) | If both, the single-live index is wrong. Decide before B7 |
| C18 | **"Chair is final" has exceptions in code** | `app.can_approve_leave` lets SA decide both stages and lets office/chair decide stage 1 for prof/office applicants; the chair's own leave has no chain | Document the delegation matrix (or remove SA), and add the chair-own rule |
| C19 | **Institute facts are not in the repo** | No unit list, no dean/registrar/SRIC, no DC composition, no TA hours; `ORDINANCE.md` covers only three forms | Add an `INSTITUTE_UNITS.md` (or extend `ORDINANCE.md`) with the 9 schools, centres, deans and committee rules so migrations cite a source |

---

## 9. Suggested reading order for the implementer

1. C1–C6 (policy), C10/C11 (role and unit lists) — these change schema, not just code.
2. B1–B6 (P0). Each is a migration + action + RLS test; do not start B7 before B5.
3. B7–B14, then the P2 polish.
4. M1–M6 only after the P0 set is green and the two-org suite exists.
