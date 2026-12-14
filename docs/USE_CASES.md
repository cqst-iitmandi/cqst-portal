# Use cases by role

Status: **current matrix for the multi-org build.** It records what each role may do and which
layer enforces it. Where the code and
[`REQUIREMENTS_CQST_NEXT.md`](./REQUIREMENTS_CQST_NEXT.md) disagree, the row says so and the gap is
listed in [Known gaps](#known-gaps). Last reviewed against `fix/deep-audit-p0` at migration
`0072`, including the seat-first authority wave (0054, 0060, 0067, 0068, 0070, 0071) and the
per-org keys (0069, 0072).

This matrix does **not** replace the database. The authority order is:

1. **Postgres RLS and SQL helpers** — `supabase/migrations/0002_rls.sql` and the later
   migrations, in particular `0045`/`0046` (multi-org and authority freeze), `0054` (seat
   authority), `0060` (org completeness), `0067`/`0068` (live-suite and seat completion),
   `0069`/`0072` (per-org keys) and `0070`/`0071` (remaining policies and chair transfer).
2. **Server actions** — `src/server/actions/*.ts` after `getSession()`, plus
   `src/components/*/data.ts` where a decision needs live rows (advisor, committee).
3. **Route table** — `src/lib/access.ts`, enforced by
   `src/server/auth/guard.ts` (`requirePageAccess`).
4. **Navigation** — `src/components/layout/nav-config.ts`. Presentation only; hiding a
   link is not access control.

A cell marked `allow` means the role passes all four layers for that use case as the code
stands. `deny` means no layer grants it. `read` means read-only. `cond.` means the grant
depends on a live relationship or a window, explained in the note under the table.

## Roles

| Abbr. | Role key | Rank | Scope in this cycle |
|---|---|---:|---|
| SA | `super_admin` | 100 | Platform, account lifecycle, configuration, developer break-glass. **Not** an academic or org-data actor. |
| CH | `chair` | 80 | Head of CQST; authority signature and final approval. Also a `prof` for their own group. |
| OF | `office` | 40 | Runs the org operationally: accounts, onboarding, bookings, resources, seats, TA allocation, freeze/grace windows, records. |
| PR | `prof` | 60 | One exclusive research group, many projects; guide for advisees; PI for project staff. |
| PD | `postdoc` | 20 | Scholar-level leave, claims, bookings, compute. No committee, no stipend path. |
| PH | `phd` | 20 | Department scholar; guide recommends, chair final. |
| IP | `iphd` | 20 | Integrated M.Sc + PhD; same path as PhD. |
| JP | `joint_phd` | 20 | Joint PhD; external partner is label/observer only (open item A3). |
| MT | `mtech` | 20 | M.Tech (Research); scholar path, DC instead of APC. |
| MC | `mtech_coursework` | 20 | Coursework M.Tech / M.Sc project attached to a CQST guide. |
| BT | `btech` | 20 | Course-based; no stipend; leave/claims entered by the office (open item A1). |
| MS | `msc` | 20 | Course-based; same as B.Tech. |
| PS | `project_staff` | 20 | JRF/SRF/RA; PI is the project authority and is final for the project claim (single stage). |
| IN | `intern` | 10 | Short-term intern/visiting student; controlled by their guide. |

`resources_manager` is a **secondary** capability role in the code
(`src/lib/rbac.ts`) and is outside the CQST role set in the requirements. Where it changes
a result it is named in the notes; it is not a column.

---

## 1. Identity and access

| Use case | SA | CH | OF | PR | PD | PH | IP | JP | MT | MC | BT | MS | PS | IN | Should be enforced in |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|---|
| Sign in | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | allow¹ | `src/server/auth/guard.ts`; `profiles.status` RLS |
| Edit own profile | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `src/lib/rbac.ts` `profile.update`; `src/server/actions/profile.ts`; RLS `profiles_update_self` |
| Read the directory | read | read | read | read | read | read | read | read | read | read | read | read | read | read | `src/lib/access.ts` `/directory`; `public.directory` view (`0002_rls.sql`) |
| Onboarding (apply / approve) | cond.² | cond.³ | allow | deny⁴ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | cond.⁵ | `/join` (public), `src/server/actions/onboarding-admin.ts`, `src/lib/onboarding.ts`, RLS `onboarding_applications_*` |
| Admin console (`/admin*`) | allow⁶ | cond.⁷ | allow | cond.⁸ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `src/lib/access.ts` `/admin`; `src/components/admin/permissions.ts`; RLS on `user_roles`, `onboarding_applications` |

1. Any invited account may sign in. `blocked` and `suspended` are refused at the guard;
   `on_hold` signs in read-only; `alumni` is terminal. MFA/AAL2 is required for SA, CH, PR and
   office (`isPrivileged` in `src/lib/rbac.ts`) and for any live office/chair seat
   (`requiresMfa()` in `src/lib/authority.ts`); optional but enforced once enrolled for others.
   The platform key is not in the member-only routes (`EVERYONE` in `src/lib/access.ts`).
2. Platform account lifecycle, flags, org lifecycle, changelog and break-glass. Requirements §5 say
   SA must not work the academic/onboarding queue, but `/admin` (STAFF) still admits it to
   `/admin/onboarding`, `/admin/students`, `/admin/requests` and `/admin/bugs`. See gap G4.
3. Chair may inspect and countersign seats/accounts; requirements give the office the
   operational queue. The action guard is `['super_admin','chair','office']` in
   `onboarding-admin.ts:43`.
4. Faculty applications are not auto-approved; the office reviews and the office creates
   the account (requirements §6). Professors have no onboarding queue.
5. Public `/join` form only, before an account exists. B.Tech/M.Sc appear in
   `ONBOARDING_ROLE_OPTIONS`; interns and project staff need a guide nomination.
6. `/admin` chrome is super-admin-only in `nav-config.ts`; account screens are shared with
   office and chair. SA powers here are platform/dev, not academic decisions.
7. Chair reaches `/admin/users`, `/admin/onboarding`, `/admin/requests`, `/admin/bugs`
   (STAFF) but the nav item `Administration` is SA-only. Requirements §5 allow seat/role
   and account approvals, not academic queues.
8. Professor reaches `/admin/groups` and `/admin/committees` only; `/admin` and
   `/admin/users` are denied by the longest-prefix rule in `src/lib/access.ts`.

---

## 2. Leave and claims

The decision chains are agreed policy, not open questions:

| Claimant | Chain | Route |
|---|---|---|
| `prof`, `office` | Office decides | `office` (1 stage) |
| `project_staff` | PI/guide is final | `guide` (1 stage) |
| `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc` | Guide recommends, chair is final | `guide_chair` (2 stages) |
| `btech`, `msc` | Office/chair path; the office enters the record | `office` |
| Legacy row whose claimant lost every routing role | Office fallback | `office` |

`src/components/claims/routing.ts` must keep this shape: do not collapse the department-scholar
chain to one stage, and do not give project staff a chair stage.

| Use case | SA | CH | OF | PR | PD | PH | IP | JP | MT | MC | BT | MS | PS | IN | Should be enforced in |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|---|
| Raise own leave | deny⁹ | deny¹⁰ | allow | allow | allow | allow | allow | allow | allow | allow | cond.¹¹ | cond.¹¹ | allow | deny¹² | `src/lib/access.ts` `/leave/new`; `src/lib/rbac.ts` `leave.request`; RLS `leave_requests_insert` |
| Raise leave on behalf | cond.¹³ | deny | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `canRaiseFor()` in `src/lib/access.ts`; RLS `leave_requests_insert` (`raised_by`, `on_behalf_of`) |
| Decide leave | cond.¹³ | allow¹⁴ | cond.¹⁵ | cond.¹⁶ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `src/components/leave/data.ts`; RLS `leave_requests_update_decision`; `rbac.ts` `leave.approve.*` |
| Submit a claim / bill | cond.¹³ | deny | cond.¹³ | allow | allow | allow | cond.¹⁷ | cond.¹⁷ | allow | cond.¹⁷ | cond.¹¹ | cond.¹¹ | allow | deny | `CLAIMANT_ROLES` + `/claims/new` in `src/lib/access.ts`; `src/server/actions/claims.ts`; RLS `claims_insert` and `0029_claims_self_claim_guard.sql` |
| Decide a claim / bill | cond.¹³ | cond.¹⁸ | allow | cond.¹⁹ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `canDecideClaim()` in `src/components/claims/data.ts`; `src/components/claims/routing.ts`; RLS `claim_approvals_insert`, `0043_audit_hardening.sql` |
| Freeze / grace window state | allow²⁰ | allow | allow²¹ | read | read | read | read | read | read | read | read | read | read | read | `freeze_windows`, `claim_cycles`, `review_cycles` in `0044_cqst_features.sql`; `app.is_frozen()`, `app.claim_window_open()` |

9. `super_admin` deliberately has no `leave.request`; the requirements allow leave only
   as an audited override. `canDecideClaims(['super_admin'])` is true for override.
10. The chair's own leave has no chain in the current matrix (no `leave.request`, no
    `/leave/new`). This is an open policy item alongside A1; do not invent one in code.
11. Course-based students (B.Tech/M.Sc) do not raise their own leave or claims yet: the
    office enters them on the student's behalf until open item A1 is decided. They read
    their own records (`leave.view.own`).
12. `intern` has no leave request and no `leave.view.own`; the guide controls the record.
13. Controller/override path only: `canRaiseFor(['super_admin'])` is true and `leave.override`
    exists, but SA is not in the `/leave` or `/claims` route rules, so the path is a database /
    service-role override rather than a screen. Org data access by the platform role is the
    audited, time-boxed break-glass grant (0054/0066).
14. Chair is final for department scholars after the guide recommends, and for
    faculty/office staff leave (requirements §4). Chair never decides their own request.
15. Office reads every request, returns stage-1 faculty/office requests, and supports
    time-based leave (`leave.return.office`, `leave.support.time_based`). It does not
    hold the chair signature.
16. Professor recommends for own advisees only (`leave.approve.advisor` plus a live
    accepted `advisor_assignments` row). The role alone is not enough.
17. `iphd`, `joint_phd` and `mtech_coursework` are allowed into `/claims/new` but are
    **omitted from `CLAIMANT_ROLES`** in `src/lib/access.ts`. Either add them or remove
    the route grant; see gap G1.
18. Chair decides the second stage of a department-scholar claim (`guide_chair`).
    Office-stage claims and the guide stage are outside the chair signature, and a
    project-staff claim (`guide`, single stage) never reaches the chair.
19. Professor decides the guide stage when an accepted advisor assignment exists, or the
    PI stage for project staff. For a department-scholar claim the chair then decides
    stage 2; for project staff the guide/PI decision closes the claim. The DB is the
    authority (`is_advisor_of` / `project_members`).
20. SA holds `leave.override`/`leave.view.all`; treat this as break-glass, not a queue.
21. Office sets the window, grace period and freeze (requirements §7). It may correct a
    record inside its edit window; every correction should be audited (open item A4).

---

## 3. Academic progress, DC/APC and TA

| Use case | SA | CH | OF | PR | PD | PH | IP | JP | MT | MC | BT | MS | PS | IN | Should be enforced in |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|---|
| Submit a progress report | deny | deny | deny | deny | deny²² | allow | allow | allow | allow | allow | deny | deny | deny²² | deny | `submitProgressReportAction()` in `src/server/actions/progress.ts`; `PROGRESS_SCHOLAR_ROLES` in `src/components/committees/format.ts` |
| Guide decision / committee record | cond.²⁴ | cond.²³ | cond.²⁴ | allow²⁵ | deny | read | read | read | read | read | deny | deny | deny | deny | `progress.ts`; RLS `scholar_progress_reports` select/update; APC/DC tables (`0033`, `0035`) |
| TA duty (allocated, monitored) | cond.²⁶ | allow | allow | cond.²⁷ | deny | cond.²⁸ | cond.²⁸ | cond.²⁸ | cond.²⁸ | deny | deny | deny | deny | deny | `ta_duties`, `ta_incharge_assignments`, `can_manage_ta()`, `is_ta_incharge()` in `0044_cqst_features.sql` |

22. `PROGRESS_SCHOLAR_ROLES` deliberately excludes postdoc and project staff; their
    progress is tracked by the guide/PI outside the committee. M.Tech (coursework) is
    included because a project guide owns the review.
23. Chair is a centre viewer and records the review; the guide remains the academic
    decision maker (requirements §4). Chair does not replace the guide's decision.
24. `CENTRE_ROLES` (chair, office) read and may approve or return any report; the office also owns
    the report calendar and window. The platform role is outside `/progress` (but the action
    itself would accept `super_admin`); requirements §4 make the guide the decision maker and the
    committee the recorder, so the centre override is broader than the target. See gap G3.
25. Professor approves or returns own advisees' reports (`hasAnyRole` + advisor row in
    `progress.ts`). A committee chair may chair several DCs but still decides only as the
    guide for their own students.
26. SA is not in `can_manage_ta()`; TA administration is office/chair. Treat SA access as
    break-glass.
27. Guide/incharge see their advisees' duties (`ta_duties_read`). The **TA incharge
    approval is not yet an RLS right**: `ta_duties_update` is limited to
    `app.can_manage_ta()`, so the incharge can read but not sign off. See gap G2.
28. Scholar reads their own duties; allocation, edits and closure are office/chair
    (`ta_duties_insert` forces `status = 'proposed'` and `created_by = auth.uid()`).

---

## 4. Operations: bookings, resources, compute, tickets, requests, bugs

| Use case | SA | CH | OF | PR | PD | PH | IP | JP | MT | MC | BT | MS | PS | IN | Should be enforced in |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|---|
| Request a hall booking | deny³⁶ | allow | allow | cond.²⁹ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | cond.³⁰ | `src/server/actions/bookings.ts`; `booking-policy.ts`; RLS `bookings_*`, `hall_no_overlap` |
| Confirm / reject a booking | deny³⁶ | allow | allow | cond.³¹ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `DECIDERS`/`ADVISORY` in `bookings.ts`; RLS `bookings_update_*` |
| Read resources / request access | deny³⁶ | allow | read | read | read | read | read | read | read | read | read | read | read | read | `/resources` in `access.ts`; RLS `resources`, `resource_requests` (`0025`) |
| Manage resources / grants | action only | allow³² | deny³² | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `RESOURCE_MANAGERS` in `src/server/actions/resources.ts`; `rbac.ts` `resources.manage` |
| Submit a compute job | deny³⁶ | allow | cond.³³ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `src/server/actions/compute.ts`; `/compute`; fair-use caps in `submitJobSchema` |
| Schedule / manage compute jobs | action only | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `COMPUTE_MANAGERS` in `compute.ts`; `compute.schedule` |
| Raise a ticket | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/tickets`; RLS `tickets_insert` (`0025`) |
| Triage / resolve tickets | allow | allow | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `MANAGERS` in `src/server/actions/tickets.ts`; `tickets.manage` |
| Raise an office request | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/requests`; `src/server/actions/office-requests.ts`; RLS `office_requests_*` (`0040`) |
| Decide an office request | allow | allow | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `DECIDER_ROLES` in `office-requests.ts` |
| Report a bug | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/bugs`; RLS `bug_reports_*` (`0041`) |
| Triage a bug report | allow | allow | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `STAFF` in `src/server/actions/bug-reports.ts`; `/admin/bugs` |

29. A professor books like any member; the office confirms, or the professor confirms an
    advisee's request (`ADVISORY`). A professor cannot self-confirm to skip approval.
30. Any member may request a slot; a scholar's request needs the office or their guide to confirm
    (`bookings.ts`). The platform role has no `/bookings` page. The exclusion constraint is the
    final authority.
31. The guide (or chair/SA) may confirm an advisee's booking; office/chair/SA decide all
    others.
32. Requirements §5 give the office resources and compute allocation, but
    `RESOURCE_MANAGERS` is `resources_manager`, `chair`, `super_admin`;
    `ROLE_PERMISSIONS` grants `resources.manage`/`resources.approve` only to
    `super_admin` and `resources_manager` (so the chair's action grant is not in the
    permission matrix either), and `office` has neither. See gap G5.
33. The compute action checks only an active session, and `ROLE_PERMISSIONS.office` lacks
    `compute.submit`; the route is open to every member. UI and action disagree; see gap G5.
36. The platform `super_admin` is outside `EVERYONE` in `src/lib/access.ts`, so it cannot open the
    member-only pages (`/bookings`, `/resources`, `/compute`, `/tickets`, `/requests`, `/bugs`,
    `/chat`, `/progress`). "Action only" means the server action or database would accept the
    role, but there is no screen for it; the platform account administers these queues from
    `/admin` where a staff route exists.

---

## 5. Communication and announcements

| Use case | SA | CH | OF | PR | PD | PH | IP | JP | MT | MC | BT | MS | PS | IN | Should be enforced in |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|---|
| Create a team or channel | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/chat`; `createTeamAction`/`createChannelAction`; `chat_teams`/`chat_channels` insert policies (`0078`) |
| Chat in a visible conversation | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/chat`; `app.can_view_chat_channel()`/`can_post_chat_channel()` (`0078`) |
| Open a private team, private channel or DM the caller is not in | deny³⁶ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `app.can_view_chat_channel()`; channel-member policies (`0078`) |
| Report a chat message | deny³⁶ | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `chat_reports_insert` in `0044_cqst_features.sql` |
| Moderate a report / remove content | deny³⁶ | allow | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `chat_reports_read/update`; `chat_messages` moderation policy (`0026`, `0044`) |
| Read announcements | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | allow | `/announcements`; RLS `announcements_select` |
| Publish / target an announcement | changelog only | allow | allow | cond.³⁵ | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `/announcements/new` (ACADEMIC_STAFF); `PUBLISHERS` in `src/server/actions/announcements.ts` |
| Broadcast to the whole org | deny³⁶ | allow | allow | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | deny | `BROADCASTERS` in `announcements.ts`; RLS `announcements_insert` |

34. Chat moderation is office/chair in RLS (`chat_reports_*`). The platform role is outside the
    `/chat` route, so it cannot moderate there; requirements §9 also require moderation actions
    to be audited. Conversation membership is the read rule, not seniority: a chair or office seat
    sees a private team, a private channel or a DM only when it is an invited member, and a live
    seat grants no blanket access. Attachments live in the private `chat` bucket under the same
    channel rule (`0078`/`0079`).
35. Professors publish to own advisees / a single role, never broadcast; `pinned` is
    dropped for professors (`PINNERS` is chair/SA). Office is a `BROADCASTER` in the
    action although `ROLE_PERMISSIONS.office` omits `announcements.broadcast`; see gap G6.

---

## 6. What each role can never do

This is the deny side of the same matrix; the RLS checklist
([`ROLE_TEST_CHECKLIST.md`](./ROLE_TEST_CHECKLIST.md)) turns it into database tests.

| Role | Must always be denied |
|---|---|
| SA | Academic decisions and leave/claims/progress records without an audited break-glass reason. No silent access to those queues. |
| CH | Deciding their own request; entering their own leave/claim without a defined chain. |
| OF | The chair signature; deciding their own request; granting roles. |
| PR | Access to `/admin`, `/admin/users`, `/admin/onboarding`; deciding the chair stage; broadcasting; another professor's advisees. |
| PD, PH, IP, JP, MT, MC | Any decision stage; `/admin`; role grants; org-wide reads of another person's records. |
| BT, MS | Raising their own leave/claims until A1 lands; any admin or decision power; org-wide reads. |
| PS | The chair stage; `/admin`; another PI's project data. |
| IN | Leave and claims; decisions; directory writes; any admin surface. |

---

## Known gaps

Found while writing this matrix. These are **target/implementation mismatches**, not new
decisions; each needs a source change or an explicit sign-off.

- **G1 — Claim route vs claimant roles.** `/claims/new` allows `iphd`, `joint_phd` and
  `mtech_coursework` (`src/lib/access.ts:52`), but `CLAIMANT_ROLES`
  (`src/lib/access.ts:122`) omits all three, so `canSubmitClaims()` denies them while the
  page opens. Pick one and align the other.
- **G2 — TA incharge cannot approve.** `0044_cqst_features.sql` gives the incharge read
  access to `ta_duties` but the update policy is `app.can_manage_ta()` (office/chair)
  only. Requirements §4 make the incharge approval mandatory when one is active.
- **G3 — Progress approval by centre.** `progress.ts` lets office/chair/SA approve or
  return a report ("Only the guide (or the office, chair or administrator)"), while
  requirements §4 make the guide the decision maker and the committee the recorder.
  Narrow the action or document the delegation policy.
- **G4 — SA still in the staff console.** `EVERYONE` in `src/lib/access.ts` correctly excludes
  `super_admin`, so the platform account no longer reaches `/leave`, `/claims`, `/approvals`,
  `/bookings` or `/progress`. But `/admin` is `STAFF` (`super_admin`, `chair`, `office`), so SA
  still opens `/admin/onboarding`, `/admin/students`, `/admin/requests` and `/admin/bugs` without a
  break-glass step. Either narrow those paths or declare them platform administration.
- **G5 — Office resource/compute powers.** Requirements §5 assign the office bookings,
  resources and compute allocation. `RESOURCE_MANAGERS` excludes `office`,
  `ROLE_PERMISSIONS.office` lacks `resources.*` and `compute.submit`,
  `ROLE_PERMISSIONS.chair` lacks `resources.manage` even though the resource action
  allows the chair, and `compute.ts` gates on "active session" only. Decide whether
  office manages these and make the three layers agree.
- **G6 — Announcement broadcast matrix drift.** `announcements.ts` lets office broadcast;
  `ROLE_PERMISSIONS.office` has no `announcements.broadcast`. Professor publish is
  narrower than the route (`/announcements/new` would let a professor publish anything).
- **G7 — Resolved as a policy decision, not a missing chain.** The chair does not raise their own
  leave or bills (`/leave/new` and `/claims/new` omit `chair`); course-based students have the
  office enter leave and have no claim path; interns have neither. There is no hidden chair or
  intern chain to build, and the routes now say so.
- **G8 — `resources_manager` is a deliberate secondary role.** It is outside the requirements role
  list and grants resources/compute only; it is not a staff-console or org authority and should not
  be folded into `office` or `chair`.

## Verification

The expectations above are pinned by:

- `tests/unit/access-roles.test.ts` — route access for every role, with B.Tech/M.Sc
  explicitly checked for the absence of admin/office/chair powers.
- `tests/unit/claim-routing.test.ts` — the claim chain (`office`, single-stage `guide` for
  project staff, two-stage `guide_chair` for department scholars) and the stage helpers.
- `tests/unit/branding.test.ts` — CQST default mark, unknown-code fallback, institute
  constants.
- `tests/rls/rls-suite.mjs` — live allow **and** deny checks, including the seat-only and two-org
  fixtures; the next cases to add are listed in
  [`ROLE_TEST_CHECKLIST.md`](./ROLE_TEST_CHECKLIST.md).
- `tests/e2e/` — Playwright covers the eight critical flows (auth, leave, projects, claims,
  bookings, meetings, onboarding, platform). It is a seeded-local-stack gate, not a production
  check; see [E2E.md](./E2E.md).

Run in this order on a disposable local stack:

```bash
npx supabase db reset
npm run test:rls
npm run test:e2e
npm test
npm run typecheck
npm run lint
npm run build
```

`npm run test:e2e:list` proves the specs load with no server or database. The RLS and E2E runs must
use a database nobody else is using: E2E seeds `E2E ` rows, and the RLS fixture assumes a fresh
reset.
