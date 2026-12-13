# Student access, MTP, internships and research supervision

## 1. Purpose and scope

This domain covers the parts of the portal that exist because a student is working under a CQST
guide:

- the **course-based access boundary** for B.Tech, M.Sc and interns, where a dated MTP or
  internship is the account's whole entitlement;
- the office's **Student access** counter that creates, extends and ends those assignments;
- the student's read-only **My MTP & internship** view and the guide's **Supervision** view;
- **projects** and project membership, the ownership context for a PI and project staff;
- **tasks** (the group/project task board) that a guide or project team uses;
- **committees** (DC/APC) and **progress reports**, including the external member's token-only
  review page;
- guide assignment and research-group membership where it intersects access.

CQST only. There is no institute examination cell, no grade sheet, no thesis-submission portal and
no Dean/above academic approval in this domain.

## 2. Roles and who can do what

| Capability                             |      super_admin      | chair |           prof            |     office     |   research scholars   | btech/msc/intern |
| -------------------------------------- | :-------------------: | :---: | :-----------------------: | :------------: | :-------------------: | :--------------: |
| Create an MTP or internship assignment |          Yes          |  Yes  |            No             |      Yes       |          No           |        No        |
| Extend or end an assignment            |          Yes          |  Yes  |            No             |      Yes       |          No           |        No        |
| See the assignment that grants access  |          Yes          |  Yes  |         As guide          |      Yes       |          Own          |       Own        |
| Supervise an MTP/intern                |          Yes          |  Yes  | If named guide/supervisor |  Sees the org  |          No           |        No        |
| Create a project                       |      Action only      |  Yes  |     Yes (self as PI)      | Yes, with a PI |          No           |        No        |
| Nominate a project member              |      Action only      |  Yes  |    Own project (final)    | `pending` only |          No           |        No        |
| Approve/end project membership         |      Action only      |  Yes  |        Own project        |       No       |          No           |        No        |
| Create a group/project task            |      Action only      |  Yes  |            Yes            |      Yes       |       Self only       |    Self only     |
| Submit a progress report               |  No (not a scholar)   |  No   |            No             |       No       | Yes, in a live window |        No        |
| Decide a progress report               |      Action only      |  Yes  | If guide for that scholar |      Yes       |          No           |        No        |
| Form/manage a committee                |      Action only      |  Yes  | If guide for that scholar |      Yes       |          No           |        No        |
| Add/remove committee members           |      Action only      |  Yes  |         If guide          |      Yes       |          No           |        No        |
| Read a committee review link           | Anyone with the token |       |                           |                |                       |                  |

"Action only" means the platform `super_admin` can call the action/database path but has no
`/projects`, `/tasks`, `/progress` or `/admin/committees` page; those are member/academic-staff
surfaces in `src/lib/access.ts`.

The access boundary is exact: `btech`, `msc` and `intern` are the only role keys whose portal
access depends on an assignment. Every other key — including `mtech`, `mtech_coursework`,
`phd`, `iphd`, `joint_phd`, `postdoc` and `project_staff` — is unconditional.

## 3. End-to-end flow and states

### 3.1 The course-based access boundary

`app.has_active_student_access(user)` (`0049`) is mirrored by `resolveStudentAccess()` in
`src/lib/access.ts`:

| Role                                | Access requires                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `btech`, `msc`                      | A live `mtp_students` row **or** a live `internships` row, `status = active`, `starts_on ≤ today`, and `ends_on` null or `≥ today`. |
| `intern`                            | A live `internships` row under the same date rule.                                                                                  |
| `postdoc`, `project_staff`          | True while the grant is live, unless `profiles.tenure_end` is recorded and in the past. Another live programme/staff role outranks it. |
| Any other role                      | True.                                                                                                                               |
| No role at all                      | Left to the profile-status gate, so a newly created account awaiting its first grant is not locked out.                             |
| Course role but every grant expired | False.                                                                                                                              |

`app.can_access_portal()` and `app.is_member()` both include the boundary, so RLS narrows reads
(profile, leave, claims, bookings, announcements, memberships, audit) and writes (bookings,
tickets, anything using `is_member`) at the same time. The shell redirects a signed-in student
with no live access to `/access-ended`; the account and records are kept.

`ends_on` is **inclusive**: it is the last day access is granted. An external internship always
has an end date (`internships_external_has_end`); an internal internship may be open-ended.

### 3.2 Creating an assignment

The office does this in two steps for a course student, or one step for an external intern:

1. **Create or find the account.** For `btech`/`msc`, create the account under Administration →
   New account, then record the assignment. For an **external intern** with no IIT address, the
   Student access form itself creates the identity: name, email, home institution and dates are
   required, and the action creates the auth user, profile and `intern` grant in one flow. That is
   the only path that creates an identity from a non-institute address. The public `/join` form
   does **not** offer these roles.
2. **Record the assignment** under Administration → Student access (the internal case also needs an
   existing live CQST student account with a supervisor).

`createMtpAssignment` (`src/server/actions/student-access.ts`):

- staff authority is the office/chair **seat** (or legacy role) in the resolved org, at AAL2;
- student must be an active profile; a super-admin cannot be given an MTP;
- guide must be an active profile with a live `prof` or `chair` role;
- one live MTP per student per term; dates must be ordered;
- grants the course role (no expiry for `btech`/`msc`; the assignment dates are the boundary);
- creates/updates the org membership with the assignment start/end; a live programme role is never
  narrowed by the assignment;
- inserts `mtp_students` with org, student, guide, term, title, dates and `active`;
- audits `student_access.mtp.create`.

`createInternship`:

- external: grants the `intern` role with an expiry at the day after `ends_on`, membership type
  `intern`; when no profile exists, creates the account as described above (and rolls it back if
  the assignment fails);
- internal: requires a live CQST student role (`btech`, `msc`, `mtech`, `mtech_coursework`, `phd`,
  `iphd` or `joint_phd`), does not grant `intern`, membership type `scholar`;
- supervisor must be an active professor;
- one live internship per person; external requires an end date; optional stipend and notes;
- audits `student_access.internship.create`.

### 3.3 Extend and end

- `extendAssignment` accepts an MTP or internship id and a new `ends_on` (≥ start). It updates the
  assignment and the membership end; the membership only ever extends, so a second live assignment
  is not shortened. For an external internship it also extends the `intern` role expiry. Only an
  active row can be extended. Audit `*.extend`.
- `endAssignment` takes `complete` or `cancel`. It recomputes the membership from every *remaining*
  live MTP/internship before writing the status: if one is still live the membership keeps its end
  (or stays open-ended), and only the last assignment closes it today. A membership-sync failure
  aborts the action, so the assignment and membership cannot drift apart. For an external
  internship the `intern` role expires now. The record and the account are kept.
- Nothing deletes a profile, a role, a membership or an assignment when access ends.
- The database trigger `app.sync_student_membership_end()` applies the same rule, so a direct SQL
  update cannot reproduce the old truncation.

### 3.4 Student and supervisor views

- `/assignment` reads the student's own MTP/internship rows with the user client. Rows are grouped
  into live, upcoming and past (`ended` or `closed`). The banner says when access ends, or that it
  is open-ended when any live row has no end date.
- `/supervision` is a read-only list for a professor/office/chair who is named as guide or
  supervisor. The nav item also requires at least one such row (`when: 'supervision'`).
- Neither page writes.

### 3.5 Projects

`src/server/actions/projects.ts`:

- `createProject` creates an active project with a PI (self for a professor, or a chosen active
  professor for office/chair/super-admin). Codes are unique.
- `addProjectMember`:
  - PI/co-PI/chair/super-admin on their own project → member is `active` immediately;
  - office → `pending` (nomination only, no approver);
  - a duplicate pending/active row is handled without creating a second membership.
- `approveProjectMember` turns a `pending` row active; a PI/co-PI of the project, chair or
  super-admin may approve.
- `endProjectMember` sets `inactive` and a leaving date; the person is not deleted.
- A project lead (PI, or the sole Co-PI of a PI-less project) is the leave/claim approver for a
  `project_staff` member (`app.project_lead_for`, `is_project_lead_of`).

### 3.6 Tasks

`src/server/actions/tasks.ts`:

- categories `task|deadline|submission|reading|assignment`, priorities `low|normal|high|urgent`,
  optional due date and group/project scope;
- statuses `todo|in_progress|review|done`; optional submission note and URL;
- a scholar may create only a task for themselves and cannot post to a group/project; staff may
  create for a group/project and assign. The insert policy is the rule, not only the action:
  `created_by = auth.uid()` and either a group the caller belongs to or advises, a project the
  caller belongs to or leads, or a personal task with `assigned_to` null/self (0026/0043);
- a **shared** task (a group or project) is visible on the board; a **personal** task is visible
  only to its creator or assignee. That narrowing lives in `src/lib/task-visibility.ts` and the
  board query, and is applied again as a render predicate. RLS itself still lets office, chair and
  super-admin select every task in the org (0045), so the board rule is a screen-level privacy
  decision, not a new authority — a hand-written query is still possible for those roles;
- the calendar shows non-done tasks with a due date, using the same shared-or-owned rule.

### 3.7 Committees

- `createCommitteeAction` creates a `dc` or `apc` committee for an active scholar. The kind is
  inferred from the scholar's live roles by `kindForScholarRoles`: `phd`/`iphd`/`joint_phd` → DC
  (the doctoral body), `mtech`/`mtech_coursework` → APC, everything else → no committee. A centre
  actor (office/chair) may override the kind; a guide may not.
- Members are internal (`user_id`) or external (`external_name`, `external_email`, affiliation,
  title). An external member never gets an account. Each member gets a 24-byte (48-hex)
  `access_token` valid 180 days.
- `addCommitteeMemberAction` emails the member the review link; if mail fails, the action returns
  the link to copy. `rotateCommitteeTokenAction` issues a new 180-day link and invalidates the old
  one. `removeCommitteeMemberAction` removes a member. `closeCommitteeAction` sets the committee
  `closed` and expires every member token.
- The public `/committee/[token]` page shows only: the scholar's name, programme, academic guide,
  the viewer's own committee role, and **approved** progress reports with a signed file link. It
  exposes no email, roll number, other member identity, leave or financial data. An expired token
  or closed committee is a 404.

`0055` rewrote `app.review_kind_for()` to the same DC/APC mapping, and
`tests/unit/review-kind.test.ts` pins both sides.

### 3.8 Progress reports

```
submitted ──guide/office decision──> approved  (committee emailed)
     │
     └──returned (with a note)
```

- A scholar with a progress-report role submits a period label, optional period dates, a summary
  (≥10 characters) and an optional PDF (≤10 MB in the action, PDF magic bytes; the framework's
  Server Action body limit is 1 MB by default, so the practical ceiling is ~1 MB). The row starts
  `submitted`, linked to the current primary guide.
- `app.report_cycle_open(scholar)` must be true. The cycle is the scholar's DC/APC `review_cycles`
  row for the current year, and `frozen_at` closes it even inside the dates. A missing row means
  open (the SQL `coalesce(..., true)`).
- The guide (or office/chair/super-admin) approves or returns. A return needs a short note. A
  guide's own report cannot be approved: the actor must manage the org or be the guide, and
  self-approval is not the route.
- On approval, every active committee member with an unexpired token is emailed a link to
  `/committee/<token>`; external members are BCC in the policy table but currently receive a
  normal `To` message (see the notifications doc).

## 4. UI routes and server actions

| Route                                                | Purpose                                      | Actions / reads                                                                                                                                                                   |
| ---------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/assignment`                                        | Student's own live/upcoming/past assignment  | `getMyAssignments` (`src/server/queries/student-access.ts`)                                                                                                                       |
| `/supervision`                                       | Guide's read-only assignment list            | `getSupervisedAssignments`, `hasSupervisedAssignments`                                                                                                                            |
| `/admin/students`                                    | Office MTP/intern counter                    | `createMtpAssignment`, `createInternship`, `extendAssignment`, `endAssignment` (`student-access.ts`)                                                                              |
| `/projects`, `/projects/new`, `/projects/[code]`     | Project list, creation, roster               | `createProject`, `addProjectMember`, `approveProjectMember`, `endProjectMember` (`projects.ts`)                                                                                   |
| `/tasks`                                             | Kanban task board                            | `createWorkspaceTaskAction`, `updateWorkspaceTaskAction` (`tasks.ts`)                                                                                                             |
| `/admin/committees`, `/admin/committees/[scholarId]` | Committee list and member management         | `createCommitteeAction`, `addCommitteeMemberAction`, `removeCommitteeMemberAction`, `rotateCommitteeTokenAction`, `closeCommitteeAction`, `assignTaGuideAction` (`committees.ts`) |
| `/committee/[token]`                                 | Public external review page                  | token reads + signed report URLs                                                                                                                                                  |
| `/progress`                                          | Scholar submission and guide/office decision | `submitProgressReportAction`, `decideProgressReportAction`, `setReviewCycleAction`, `freezeReviewCycleAction`, `setReportFreezeAction` (`progress.ts`)                            |
| `/admin/groups`, `/admin/groups/[id]`                | Research groups, guide requests              | `groups.ts`                                                                                                                                                                       |
| `/admin/advisees`                                    | Guide assignment                             | `assignAdvisor` (`accounts.ts`)                                                                                                                                                   |
| `/calendar`                                          | Task/report-cycle deadlines appear here      | `src/server/queries/calendar.ts`                                                                                                                                                  |

`setReportFreezeAction` (`progress.ts`) is a server action with **no current UI**; the Operations
screen manages review cycles and leave/claim freezes, not a separate reports freeze. It is kept
for a future control and for server-side use.

## 5. Data tables and RLS helpers

| Object                                                   | Role                                                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mtp_students`                                           | Student, guide, project, term, title, inclusive start/end, status; unique live row per (student, term).                                             |
| `internships`                                            | Person, `external`/`internal`, supervisor, project, title, start/end, status, stipend, notes; unique live row per person; external requires an end. |
| `org_memberships`                                        | Dated membership; an assignment only extends it, and a close recomputes it from every live assignment.                                            |
| `user_roles`                                             | Course role grant; `intern` carries an expiry, `btech`/`msc` do not.                                                                                |
| `projects`, `project_members`                            | Project, PI, member role (`pi`/`co_pi`/`member`), status, joined/left.                                                                              |
| `prof_groups`, `advisor_assignments`, `ta_guide_history` | Group, primary/co-guide history, TA-guide history.                                                                                                  |
| `workspace_tasks`                                        | Task, category, priority, status, assignee, group/project, due, submission.                                                                         |
| `scholar_committees`, `scholar_committee_members`        | Committee kind/status, internal/external member, token and expiry.                                                                                  |
| `scholar_progress_reports`                               | Scholar, period, summary, file, status, guide, note, approval.                                                                                      |
| `review_cycles`                                          | DC/APC report window with `frozen_at`.                                                                                                              |
| `audit_log`                                              | Assignment, committee, progress and TA-guide actions.                                                                                               |

RLS helpers and policies:

- `app.has_active_student_access`, `app.can_access_portal`, `app.is_member`.
- `mtp_students_select/insert/update/delete`, `internships_select/insert/update/delete` (student,
  guide/supervisor, org office/chair, super-admin; writes office/chair/super-admin).
- `app.is_advisor_of`, `app.is_advisor_viewer_of`, `app.is_primary_guide_of`.
- `app.can_view_project`, `app.is_project_lead_of`, `app.project_lead_for`.
- `app.can_view_committee`, `app.is_committee_member`, `app.review_kind_for`,
  `app.report_cycle_open`, `app.review_window_open`.
- `app.sync_student_membership_end` closes the matching membership when an assignment ends.
- Committee and progress-report policies from `0033`, `0046` and `0052`; a live office/chair seat
  is accepted, not only the legacy global role.
- Storage: `documents` for progress PDFs and application files; `avatars` for profile photos.
  Report/committee links are short-lived signed URLs (300–900 seconds).

## 6. Notifications and emails

| Event                                     | Template                                            | Recipient                                                       |
| ----------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| MTP/internship created, extended or ended | **No mail is sent by `student-access.ts`**          | —                                                               |
| Progress report submitted                 | `progress.submit`                                   | Current primary guide                                           |
| Progress report decided                   | `progress.decision`                                 | Scholar; on approval, active committee members with live tokens |
| Committee invitation                      | `committee.invite`                                  | Internal or external member, with the token link                |
| TA guide assigned                         | `ta.guide.assign.scholar` / `ta.guide.assign.guide` | Scholar and professor                                           |
| Task assigned                             | `task` policy (digest/in-app)                       | Assignee/group/project, creator excluded                        |

The student-access actions themselves produce no email or in-app notice; the office is expected to
tell the student. This is a real gap rather than an omission in this document. Committee and
progress mail carry a reference or link and no sensitive personal data; a send above five
recipients is BCC-only. See [notifications-and-email.md](./notifications-and-email.md) for the
channel/cap rules and the remaining CC limitation.

## 7. Errors, freeze/window rules and edge cases

| Situation                                            | Behaviour                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| No active account for the student email              | Refused: create the account first under New account.                                       |
| Guide/supervisor is not an active professor          | Refused.                                                                                   |
| Student already has a live MTP in that term          | Refused; extend or end it first.                                                           |
| Student already has a live internship                | Refused; extend or end it first.                                                           |
| External internship without an end date              | Refused by the table constraint.                                                           |
| Internal internship without a live CQST student role | Refused; choose External.                                                                  |
| Super-admin as student/intern                        | Refused.                                                                                   |
| End date before start                                | Refused.                                                                                   |
| Membership could not be updated                      | Refused before the assignment status changes; nothing drifts.                              |
| Internal internship on a scholar                     | Allowed; it does not change the programme membership or the programme role.                |
| Postdoc/project staff tenure recorded and past       | Access ends; another live programme/staff role still keeps it.                             |
| Extend a closed assignment                           | Refused.                                                                                   |
| End an already closed assignment                     | Refused.                                                                                   |
| Student has no live assignment                       | Shell redirect to `/access-ended`; every app route redirects there.                        |
| Access ends today                                    | Still live today (`ends_on` inclusive); the next day it ends.                              |
| Open-ended internal internship                       | Live until the office sets an end; the self-view says access is not date-bounded.          |
| Progress report outside the cycle                    | Refused with the DC/APC window message.                                                    |
| Progress report frozen                               | Refused; office must reopen.                                                               |
| Guide absent / no primary guide                      | Report can be submitted without a guide; the message says the office will route it.        |
| Committee token expired / committee closed           | Public page 404; rotate or reopen.                                                         |
| External member duplicated                           | Refused (“already on this committee”).                                                     |
| External and internal fields mixed                   | Refused (“either a directory member or an external reviewer”).                             |
| Committee kind mismatch                              | Resolved: `kindForScholarRoles` and `app.review_kind_for` (0055) share the DC/APC mapping. |
| Task assigned to another person by a scholar         | Refused.                                                                                   |

There is no access freeze beyond the assignment dates. `review_cycles.frozen_at` is the report
window's freeze; the office clears it through the Operations screen or `setReportFreezeAction`.

## 8. Known limitations and out of scope

- **No assignment email.** Creating/extending/ending an MTP or internship sends no notification.
- **Course-student accounts are still two-step.** Only an external intern can be created from the
  Student access screen; a `btech`/`msc` identity must exist under New account first.
- **No bulk assignment import UI.** `scripts/bulk-create-students.mjs` is a scholar roster import,
  not an MTP/intern bulk loader.
- **No stipend payment, invoice or disbursement.** `stipend_amount` is recorded for information.
- **No MTP grading, rubric, thesis submission or viva workflow.**
- **No internship completion certificate or NOC.**
- **Tenure expiry is predicate-based, not a role edit.** A past `profiles.tenure_end` closes the
  portal boundary; the `postdoc`/`project_staff` grant row itself is not deleted.
- **`btech`/`msc` roles have no expiry.** Access is bounded by the assignment dates, not the role;
  the role row remains after the assignment ends.
- **No automatic role cleanup.** An expired `intern` role remains with a past `expires_at`; RLS
  ignores it because of the expiry, but it is still visible in the account screen.
- **No committee replacement workflow.** A unique `(scholar_id, kind)` committee exists; changing
  its kind means closing/creating through the office, not editing.
- **`setReportFreezeAction` has no UI.** The Operations screen exposes leave freezes, claim cycles
  and review cycles; a separate reports-freeze action exists only as a server action.
- **No guided project-member bulk add.** Members are added one at a time.
- **No project budget, expenditure or utilisation tracking.**
- **No task dependencies, recurring tasks or attachments.**
- **No external committee member login.** The token page is read-only and cannot comment or
  upload.
- **No public progress-report verification.** The token page is the only external surface.

## 9. Manual acceptance checks

1. **Boundary opens and closes.** Create a `btech` account and an MTP starting today, ending in
   seven days. The student can sign in and use the portal. Change `ends_on` to yesterday as office:
   the next navigation must land on `/access-ended`, and the account must still exist on
   `/admin/users`.
2. **Inclusive last day.** With `ends_on = today`, access must still work today; with `ends_on =
yesterday`, it must not.
3. **Guide must be a professor.** Attempt to create an MTP with a guide who is a scholar or a
   blocked professor; both must be refused.
4. **One live MTP.** Create a second active MTP for the same student and term; refused with the
   “already has an active MTP” message. End the first and confirm a corrected row can be created.
5. **External vs internal internship.** Create an external internship with no end date; refused.
   Create an external internship for a new non-IIT address with a name and institution; the account
   and assignment must be created in one action. Create an internal internship for a `btech` student
   with a live MTP; allowed and no `intern` role is granted. An external role must carry an expiry
   at the next day.
6. **End an assignment.** End an external internship as cancelled. The row reads Cancelled, the
   membership end is today, the intern role expires immediately, and the account still signs in to
   `/access-ended` rather than a generic denial.
7. **Student self-view.** As the student open `/assignment`: live/upcoming/past sections, the access
   end message, and no edit controls. As an unrelated student, the page must not show the row.
8. **Supervision.** As the guide open `/supervision`: the student appears with the assignment. As a
   professor with no MTP/intern, the nav item is absent; opening `/supervision` directly shows an
   empty state (the page is role-gated, not assignment-gated). As a scholar, the same route must
   redirect.
9. **Project membership.** As office nominate a member: status `pending`. As PI approve: `active`.
   As office attempt to approve: refused. End the member; the row becomes inactive with a leaving
   date.
10. **Tasks and the personal-task rule.** As a scholar create a task assigned to another person;
    refused. As a professor create a group task; members see it and the assignee gets the
    in-app/digest notice. Move it `todo → in_progress → review → done` and confirm the calendar
    drops done tasks. As office, open `/tasks`: a scholar's personal task must not appear, while
    a group/project task must.
11. **Committee.** Create a DC for a PhD and an APC for an M.Tech (per the shared mapping). Add one
    internal and one external member; both must receive an invite. Remove one and rotate the other
    token: the old link must 404 and the new one must show only approved reports.
12. **Progress report.** With an open cycle, submit a report with a PDF. The guide gets the mail.
    Return it with a note; the scholar sees Returned. Resubmit/approve; active committee members
    must receive the review link. Freeze the cycle and confirm submission and decision are refused.
13. **Committee privacy.** Open the external review link in a private window. It must show the
    scholar's name/programme/guide, the viewer's own role and approved reports only — no email,
    roll number, other members, leave or claims.
14. **Closed committee.** Close the committee as office. Every member token must 404; the committee
    row must remain for the record.
