# CQST next-cycle requirements — schools/centres, authority and operations

Status: **agreed requirements, not implemented.**
Scope: **CQST only** in this cycle. The multi-school/centre model is built into the
data model and switches on only when another org is seeded. **No mail account or
mailbox is created.** Existing personal addresses continue to receive mail.

This file replaces the earlier provisional design. The schema contract it relies on is
[`MULTI_ORG_SCHEMA.md`](./MULTI_ORG_SCHEMA.md); where this file conflicts with that
document, this file wins and the schema document must be corrected.

---

## 1. Non-negotiable boundaries

- CQST is the only active org. `org_id = CQST` on every existing row.
- No other school/centre is seeded, no account is created, no static mailbox is configured.
- **Deans, Director, Registrar, Senate and anything above chair are out of platform scope.**
  The platform stops at students, school/centre office, chair, guide/PI and the platform
  super-admin. No dean role, queue, actor or routing is implemented. A printed forwarding
  note may exist, but it is not an approval step.
- `super_admin` is the platform/developer/account-administration role. It is **not** a
  data superuser: it does not get academic queues or org records by default.
- Chair and office see **only their own org's people and records**.
- The system must remain deployable as a **standalone single-school/centre app** from the
  repository backup. Multi-org is a capability, not a requirement for CQST's day-to-day use.
- The current audit-fix release is separate: `release/cqst-audit-hardening`.
  Do not merge it into `main`, and do not deploy the reorg work with it.

---

## 2. Org model

- Schools and centres are **peers** at institute level.
- **CQST is an independent centre** (no parent school).
- Each org has exactly:
  - one **office** seat,
  - one **chair** seat.
- A seat has a holder and history. Changing the holder is a **seat transfer**; it does not
  create an account, change a password, or change an address.
- Static office/chair mailboxes are a **future** capability. For now the fields stay empty
  and notifications continue to the current holders' personal addresses.
- The current CQST chair and office holders become the first CQST seat holders.

### Membership

- `org_memberships`: user ↔ org, primary flag, member type, status, effective dates.
- A person has one **primary** org for CQST purposes.
- Future joint appointments may add a second org; until then CQST is the only membership.
- Joint PhD: the primary group is the home institution; the external IIT partner is a
  **label/observer** that sees research progress only, not leave/claims/accounts.

---

## 3. Roles

Existing role keys stay. Add the two course-based keys:

`super_admin`, `chair`, `office`, `prof`, `postdoc`, `phd`, `iphd`, `joint_phd`,
`mtech`, `mtech_coursework`, `btech`, `msc`, `project_staff`, `intern`.

Hierarchy for decision purposes:

1. **super_admin** — platform administration, account lifecycle, configuration, developer
   break-glass. Not an academic or org-data actor.
2. **chair** — head of the org. Authority signature and final approval where specified.
   Also holds `prof` for their own research group, students and projects.
3. **office** — runs the whole org operationally: accounts, onboarding, bookings,
   resources, seats/roles, TA duty allocation, freeze windows, grace periods, records.
4. **prof** — owns exactly **one research group** and may hold **multiple projects**.
   Group ownership is exclusive to the professor.
5. **postdoc / phd / iphd / joint_phd / mtech / mtech_coursework / btech / msc /
   project_staff / intern** — the people served by the system.

---

## 4. Authority matrix

### Department scholars

PhD, iPhD, joint PhD, M.Tech, M.Tech (R), postdoc:

- **Guide recommends first. Chair is final.** This is the current two-stage behaviour.
- Office handles payroll/stipend context (HTRA, TA, project funding) and the operational
  record; the chair is the final signature.
- The guide is responsible for the scholar's academic programme; the **thesis guide is the
  main guide**.
- **Deans are out of scope.** For leave types the ordinance formally routes to the Dean
  (Academics) — medical, maternity, paternity — the platform records the chair's
  endorsement and prints the external sanctioning authority on the record. It does not
  create a dean account, queue or approval step. The record must not claim the chair is
  the institute sanction when the ordinance says otherwise.
- The official leave rules apply: **10 days' advance notice** where required, and the
  scholar must not leave campus before sanction. The platform enforces the date and
  notice rules it can enforce; the physical departure is an institute matter.
- **TA Supervisor is a recommender, not a decision stage.** If a TA supervisor/incharge
  is named, they are notified and their approval is recorded, but they do not replace the
  guide/chair authority for the leave.

### Course-based students

B.Tech, M.Sc:

- Course-based; **no monthly stipend**.
- **No general portal access.** A B.Tech/M.Sc account exists only while the person
  has an active **MTP** or **internship**. Without one, they are not onboarded.
- During the internship/MTP phase they may receive a stipend; MTP runs under a
  professor.
- Access ends automatically on the MTP/internship end date; the account is not
  deleted, but the portal is closed until the office extends the assignment.
- External interns get a temporary `intern` role, an org membership end date and
  an `internships` row; no mailbox and no permanent account.

### Dean sanction (print-only, no actor)

- The platform stops at the chair. For leave types the ordinance formally routes
  to the Dean (Academics), the PDF includes a **Dean label and blank signature
  space**, plus a note that the chair endorsement is recorded and the institute
  sanction is pending/attached.
- The chair forwards; the office prints and attaches the approval mail.
- There is **no dean role, queue, account or approval action** in the platform.

### APC / DC

- The **guide is the decision maker** for research progress.
- APC/DC reviews and records: annual review, course recommendations, progress tracking.
- The committee does **not** replace the guide's academic decision; it is the review and
  tracking body. "Final after the guide" means the committee records/closes the review.
- One professor may chair multiple DCs.
- DC/APC reports are submitted to the office on the office's schedule.

### Faculty and office staff

- Leave and claims are under the **chair's authority** (administrative).

### Project members

- `project_members` row with a **PI**.
- PI / Co-PI hierarchy is the **project** hierarchy, not the guide hierarchy.
- JRF and project staff sit under their PI for project work.
- If the project is under a CQST guide, the project members are part of CQST.
- A JRF converted to a PhD with project funding becomes a pure PhD and falls under the
  school/centre chair path; that conversion is not part of this cycle.

### TA duties

- HTRA/funding rules may require TA duties.
- If a TA incharge is active, their approval is required.
- Office allocates TA duties for the semester and for specific periods/events, monitors
  them, and records the load. TA is not always mandatory, but minimum load rules exist
  in the ordinance.
- Office has the management control; the guide/incharge has the academic sign-off.

---

## 5. Office vs chair

**Office — entire operational control of the org:**

- accounts and onboarding (public form or office-generated accounts),
- bookings, rooms, resources, compute allocations,
- seats/roles, holder history, org settings,
- TA duty allocation and monitoring,
- submission windows, freeze and grace periods,
- records, exports, correction windows.

**Chair — authority and signature:**

- final approval for department scholars' leave/claims (after guide recommendation),
- faculty/office staff leave and claims,
- org-wide read of records,
- seat/role and account approvals as required,
- no academic decision for project members; their PI decides.

**Super admin — platform only:**

- account lifecycle, platform configuration, integrations, break-glass,
- not a member of academic or org queues,
- every super-admin data access is an explicit, audited break-glass action.

---

## 6. Onboarding

- Existing route: public form with ID card.
- New/upcoming route: office generates the account.
- Applicant chooses the org (CQST only selectable now) and the role.
- The **org office** reviews and approves; super admin does not run the academic queue.
- Faculty applications are not auto-approved.
- Static mailboxes are not created.

---

## 7. Claims, leave and freeze windows

### Contingency claims

- Submitted **yearly once**, as an entire list, to the office with guide and chair.
- The scholar sees a money/tracking summary, but there is one submission window.
- Office sets the window and a grace period before freezing the year.
- Group or individual submissions are both allowed.
- After the office freezes an individual/group: read-only.
- Once all stages are accepted: read-only.
- Office may correct records inside its edit window.

### DC / APC reports

- Same window/grace/freeze model as contingency claims.
- Office controls the calendar; the guide/committee records the review.

### Leave

- Office can freeze leave submission per individual or group for a period.
- After freeze: read-only until the office reopens or grants grace.
- Once all approval stages are complete: read-only; office keeps an explicit correction
  window.

---

## 8. Calendar

One calendar for everything:

- academic calendar and public holidays,
- org events,
- office-generated deadlines,
- personal tasks and deadlines,
- submissions/deadlines created by a professor or DC.

No second competing calendar. Personal items are private by default; org/office items are
visible to the org; public holidays are visible to everyone in the org.

---

## 9. Privacy, mail and chat safety

- Mail content is displayed **on demand only**, never in list views.
- Personal information is masked unless the viewer has a role-based need.
- Chat and mail must not become a ragging/harassment channel:
  - report message/user,
  - moderation/removal,
  - retention policy,
  - audit of moderator actions,
  - no anonymous broadcast to a whole org.
- Every staff view of another person's sensitive data is access-controlled and audited.

---

## 10. Multi-org readiness (not active this cycle)

- `org_units`, `org_memberships`, `org_role_seats`, `org_id` columns and org-aware helpers
  exist in the schema.
- Only CQST is seeded.
- Static office/chair mailbox fields exist but remain empty.
- RLS is written org-first from day one, so adding a school later does not require a
  policy rewrite.
- A standalone school/centre build can be produced from the repository zip by seeding one
  org.

---

## 11. Implementation phases

### Phase 0 — release hygiene (done)

- Full repository zip backup.
- Audit fixes committed to `release/cqst-audit-hardening`, pushed, `main` untouched.
- Deployable tarball produced for the server.

### Phase 1 — DB foundation, CQST only

- `org_units` (one CQST row), `org_memberships`, `org_role_seats`.
- `org_id` on the scoped tables, backfilled to CQST.
- Org-aware helpers: `active_org_id`, `is_org_member`, `is_org_office`, `is_org_chair`,
  `has_org_role`, `org_seat_holder`.
- RLS scoped org-first; existing CQST behaviour preserved.
- Seat transfer keeps the mailbox unchanged (empty for now).

### Phase 2 — roles and session

- Add `btech`, `msc`.
- Session carries active org, org roles and seat flags.
- Admin account creation and role grants are org-scoped.
- Super admin separated from org data routes.

### Phase 3 — authority and academic flows

- Department scholars: guide recommends → chair final.
- Project members: PI final.
- APC/DC review and progress tracking.
- TA incharge approval and office duty allocation.
- Faculty/office leave/claims under the chair.

### Phase 4 — onboarding and operations

- Office-generated accounts.
- Org selection on the public form (CQST only).
- Office approval queue per org.
- Booking/resource/seat administration per org.

### Phase 5 — windows, freeze and calendar

- Contingency claim yearly window; DC/APC report window.
- Freeze/grace per individual/group; read-only transitions; office correction window.
- Unified calendar with academic, events, office deadlines and personal tasks.

### Phase 6 — privacy and safety

- On-demand mail display, masking, moderation/reporting, retention.

### Phase 7 — verification

- Two-org RLS suite (allow + deny) even though only CQST is seeded.
- E2E: scholar leave, project member decision, APC/DC review, TA duty, freeze window,
  unified calendar.
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:rls`.

---

## 12. Open items to confirm before coding

- **A1** B.Tech/M.Sc leave and claim eligibility: office/chair only, or guide for
  internship/MTP?
- **A2** Postdoc with no accepted guide: chair final, or office → chair?
- **A3** Joint PhD external observer: exactly which screens/data are visible?
- **A4** Office correction window: can the office edit after all stages are accepted, and
  for how long? Is every edit audited?
- **A5** Contingency claim group submission: one claimant per group, or one row per member
  with a group batch reference?
- **A6** TA minimum load and the TA incharge role: is the incharge a professor, an office
  nominee, or both?
- **A7** APC/DC "final after guide": does the committee close the review, or can it reject
  the guide's decision?
- **A8** Static mailbox addresses: confirm in a later cycle; none are created now.
