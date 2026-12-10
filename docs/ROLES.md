# Roles and permissions

**Brand:** the CQST mark is at `/brand/cqst-logo.png` (navy wordmark, gold Q). Use it at the top of any printed role summary; do not recolour or stretch it.

This is the single reference for who can do what in the CQST Portal. The role guides in [`guides/`](./guides/README.md) are the task-level companions to this page. The design contract is [PLAN.md](./PLAN.md) §0.3, §0.5 and §3.2; the screens are the ones defined in `src/components/layout/nav-config.ts`.

## The model

The portal follows least privilege: every account holds the smallest set of roles that lets the person do their job, and every permission is checked again in the database, not only in the screen you are looking at. One person has one account and one institutional email; roles are additive, so an account holding two roles receives the union of their permissions and nothing more. Accounts are invitation-only — public signup is disabled — and sign-in is email plus password, with multi-factor authentication required for super administrators, the chair and professors. Nothing is granted by asking in person: a role change is a recorded action with an actor, a target, a before/after state and, for account restrictions, a mandatory reason.

## The six roles

| Key | Label | Rank | Typically held by |
|---|---|---:|---|
| `super_admin` | Super Administrator | 100 | One or two trusted technical owners of the portal |
| `chair` | Chairperson, CQST | 80 | The Chairperson, one person at a time |
| `prof` | Professor / Faculty Advisor | 60 | Faculty of the centre, including PIs |
| `office` | Office Staff | 40 | The centre office team |
| `phd` | PhD Scholar | 20 | Research scholars |
| `project_staff` | Project Staff (JRF/SRF/RA) | 20 | Project-funded staff |

Rank decides who may grant what: a grant may never exceed the grantor's own rank, and only an existing super administrator may create another one.

## Screens by role

The navigation shows only the screens an account can use. The labels below are exactly as they appear in the sidebar.

| Screen | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Dashboard (`/dashboard`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Leave (`/leave`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Approvals (`/approvals`) | Yes | Yes | Yes | No | Yes | No |
| Calendar (`/calendar`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Hall booking (`/bookings`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Meetings (`/meetings`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Bills (`/claims`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Announcements (`/announcements`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Directory (`/directory`) | Yes | Yes | Yes | Yes | Yes | Yes |
| Projects (`/projects`) | Yes | Yes | Yes | No | Yes | No |
| Administration (`/admin`) | Yes | Yes | No | No | Yes | No |

A screen appearing in the sidebar means you can open it, not that you can act on everything inside it. Read the capability matrix below before assuming an action is available.

## Capability matrix

`Yes` means the role can do it. `No` means the control is absent, not merely hidden. The notes in a cell narrow the grant.

### Identity and accounts

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Sign in; edit own profile; read Directory | Yes | Yes | Yes | Yes | Yes | Yes |
| Mandatory MFA at sign-in | Required | Required | Required | Optional | Optional | Optional |
| Invite PhD, professor or office account | Yes | Yes | No | No | Yes | No |
| Invite a chair account | Yes | No | No | No | Yes | No |
| Invite project staff | Yes | Yes | Own projects | No | Yes | No |
| Reset another person's password | Yes | Yes | Project staff | No | Yes | No |
| Hold, block or reactivate an account | Yes, anyone | Yes, non-admin | No | No | Yes, below super_admin | No |
| Transfer the chair role | Yes | No | No | No | Yes | No |
| Grant or revoke a role | Yes, any | Below chair | No | No | No | No |
| Grant `super_admin` | Yes | No | No | No | No | No |

### Leave

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Raise or cancel own leave | Override only | No | Own | Yes | No | Yes |
| Read own leave record | Yes | Yes | Yes | Yes | Centre view | Yes |
| Recommend leave (advisor stage) | Override only | Yes | Own advisees | No | No | No |
| Decide leave (chair stage) | Override only | Yes, every request | No | No | No | No |
| Decide from a signed email link | Yes | Yes | Own advisees | No | No | No |
| Act for an absent advisor after 48 h | Yes | Yes | No | No | No | No |
| View all leave (centre view) | Yes | Yes | Advisees only | No | Read-only | No |
| Force a decision outside the chain | Yes, written justification | No | No | No | No | No |
| Print or export a signed record | Yes | Yes | Own advisees | Own | Yes | Own |
| Certify a printed record | Yes | Yes | No | No | Yes | No |
| Verify a record hash or QR | Yes | Yes | Yes | Yes | Yes | Yes |

### Bills, hall and meetings

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Submit bills with receipts | No | No | Yes | Yes | No | Yes |
| Review, approve or settle bills | View only | View only | No | No | Yes | No |
| Book the common hall | Yes | Yes | Yes | Yes | Yes | Yes |
| Booking confirms automatically | Yes | Yes | Yes | No, office confirms | Yes | No, office confirms |
| Confirm or decline a booking | Yes | No | No | No | Yes | No |
| Block a room for maintenance | Yes | No | No | No | Yes | No |
| Call a meeting | Yes | Yes | Yes | No | Yes | No |
| RSVP by signed email link | Yes | Yes | Yes | Yes | Yes | Yes |

### Announcements and events

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Publish an announcement | Yes | Yes | To advisees | No | Notices | No |
| Broadcast to the whole centre | Yes | Yes | No | No | No | No |
| Target an announcement to a cohort | Yes | Yes | Own advisees | No | Yes | No |
| Create or publish an event | Yes | Yes | Own events | Register only | Yes | Register only |

### Projects and administration

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Create a project | Yes | No | Yes | No | No | No |
| Manage own project and its staff | Yes | No | Yes | No | No | No |
| Approve project membership (final) | Yes | Yes | Own projects | No | No | No |
| View every project | Yes | Yes | Own | No | Read-only | No |
| View the audit log | All | CQST scope | Own actions | No | Own actions | No |
| Export reports | Yes | Yes | Advisees | Own | Yes | Own |
| Recover the unparsed-email triage queue | Yes | Yes | Own records | No | Yes | No |
| Manage leave policy and thresholds | Yes | No | No | No | No | No |
| Manage email templates and senders | Yes | No | No | No | No | No |
| Manage settings and integrations | Yes | No | No | No | No | No |

## Super Administrator

**Purpose.** The portal controller and technical owner: settings, integrations, the role model, the audit trail and the last word on access. It is an operations role, not a student-facing one.

**What you can do.** Everything in the matrix: grant and revoke any role including `super_admin`; transfer the chair role; manage leave policy, email templates, senders and system settings; recover the triage queue; read the whole audit log and export reports; act in place of the chair only as a recorded override with a written justification; investigate or erase personal data on request.

**What you cannot do.** You cannot be the centre's day-to-day approver — do not sit in the chair's queue, and do not use this account to raise leave or submit bills as if it were a student account. You cannot silently edit an approval: decisions are append-only and a correction is a new, recorded attempt. You cannot demote or suspend the last active super administrator, and you cannot view or set another person's password — you may only send a reset link. You cannot make an approval anonymously: a public event approval is stamped with your account, not the chair's.

**Where you land.** Dashboard, with all eleven screens in the sidebar. Day to day you will live in Administration; the rest is for diagnosis.

## Chairperson

**Purpose.** The single accountable academic authority of the centre. Every leave request ends with your decision.

**What you can do.** Decide every leave request after the advisor's recommendation; act in place of an absent advisor after 48 hours, with the substitution recorded on the record; decide from a signed email link; read every leave record and every project; broadcast to the whole centre and publish announcements and events; invite PhD, professor and office accounts; hold or block non-admin accounts with a mandatory reason; reset passwords; certify and print decision records; view bills and the CQST-scoped audit log; export reports.

**What you cannot do.** You cannot approve hall bookings — the office confirms them, and the chair is deliberately out of that loop. You cannot create a chair account or transfer the chair role; the office or a super administrator does that. You cannot grant `super_admin`, and you cannot grant a role at or above your own rank. You cannot submit bills or raise leave through the portal. You cannot edit policy, templates or settings.

**Where you land.** Dashboard, with all eleven screens. Your working queue is Approvals.

## Professor / Faculty Advisor

**Purpose.** The first, mandatory stage of every leave request for your advisees, and the owner of your projects and project staff.

**What you can do.** Recommend, return or reject leave for your own advisees (your recommendation is not the decision); decide from a signed email link; read your advisees' leave records; raise and cancel your own leave; submit bills with receipts; create and manage your projects; add project staff and give the final approval for your own projects; call meetings and track RSVPs; publish announcements to your advisees; book the hall, which confirms automatically; reset passwords for your project staff.

**What you cannot do.** You cannot give the final leave decision — that is the chair, always, for every type and duration. You cannot see leave records outside your advisee group. You cannot certify a printed record or download raw `.eml` evidence. You cannot create chair, professor or office accounts, cannot block an account, cannot broadcast to the whole centre, and cannot change policy or settings.

**Where you land.** Dashboard, with every screen except Administration. Your working queue is Approvals, section "Awaiting your recommendation".

## PhD Scholar

**Purpose.** Raise leave and conference requests, keep your own record accurate, and take part in the centre's calendar and meetings.

**What you can do.** Raise a leave request and cancel your own; see your 30-day balance as used, pending and available; read your own leave record and its correspondence; book the common hall (the office confirms); RSVP to meetings by signed link; submit bills with receipts; register for events; read announcements and the Directory; print or verify your own decision record.

**What you cannot do.** You cannot see anyone else's leave, approve anything, or skip the advisor stage. You cannot call a meeting, publish an announcement, create a project or open Projects, and you cannot open Approvals or Administration. You cannot edit an approved request — dates are frozen, so you cancel and raise a new one. You cannot approve your own bill.

**Where you land.** Dashboard, with eight screens: Leave, Calendar, Hall booking, Meetings, Bills, Announcements, Directory and Dashboard itself.

## Office Staff

**Purpose.** Run the centre's administration: accounts, records, rooms, notices and reimbursements.

**What you can do.** Invite and edit accounts for PhD scholars, professors and the chair; invite project staff; hold, block or reactivate anyone below super administrator with a mandatory reason; transfer the chair role in one atomic action; send password reset links and revoke sessions; confirm, decline or block hall bookings; review, approve and settle bills; print, certify and export records; recover the unparsed-email triage queue; publish notices and events; read every leave record (read-only); read the audit log for your own actions.

**What you cannot do.** You cannot decide leave, force a decision, or recommend leave. You cannot submit bills. You cannot touch a `super_admin` account, grant `super_admin`, or edit your own role. You cannot change leave policy, email templates or system settings. You cannot see a password, only send a reset link.

**Where you land.** Dashboard, with all eleven screens. Your working queues are Administration, Hall booking and Bills.

## Project Staff (JRF / SRF / RA)

**Purpose.** Project-funded members of the centre who need leave, reimbursements and a place in the calendar.

**What you can do.** Raise and cancel your own leave under the same advisor → chair chain; see your balance; submit bills with receipts; book the common hall (the office confirms); RSVP to meetings; register for events; read announcements and the Directory; print or verify your own record.

**What you cannot do.** You cannot see Projects or manage your own membership — your PI does that. You cannot call meetings, publish announcements, approve anything, or open Approvals and Administration. You cannot see other people's leave, and you cannot bypass your advisor.

**Where you land.** Dashboard, with the same eight screens as a PhD scholar.

## Escalation paths

| Situation | First contact | Then |
|---|---|---|
| Leave stuck at the advisor stage for more than 48 hours | Your advisor | The chair, who may act in place of the advisor |
| Leave stuck at the chair stage for more than 48 hours | The chair | A super administrator, for a recorded override |
| A leave decision looks wrong or a correction was ignored | Your advisor | The chair, then a super administrator |
| Cannot sign in, forgot password, MFA lost, account on hold or blocked | The office | A super administrator if the account is a super administrator |
| Email not arriving, signed link rejected, or a reply not recorded | A super administrator | Institute IT, if mail is rejected before it reaches the portal |
| Hall booking conflict or a room needed for maintenance | The office | A super administrator only if the room record itself is wrong |
| Bill rejected without a clear reason | The office | The chair, for a policy question |
| Suspected impersonation, leaked link or unauthorised access | A super administrator immediately | Institute IT security, in parallel |

When you escalate, send the reference (for example `CQST/LV/2026/0041`), the dates involved, the email receipt if you have one (for example `EML-2026-000482`), and a screenshot of what you saw. A message without a reference costs a day.

## Account and sign-in facts

- Public signup is disabled. Accounts exist only by invitation from the office, the chair or a super administrator.
- Invitations are accepted only on `iitmandi.ac.in` and `students.iitmandi.ac.in`, unless a super administrator has explicitly flagged the account as external.
- An invitation link is single use and expires after 72 hours. A password must be at least 12 characters and is checked against known-breached lists.
- MFA is mandatory for `super_admin`, `chair` and `prof`; everyone else may enrol and is encouraged to.
- Account states are `active`, `on_hold` (can sign in and read, cannot submit or approve), `blocked` (cannot sign in, sessions revoked) and `alumni` (read-only historical access, per policy).
- Every account action — invite, edit, reset, hold, block, transfer — is audited with actor, target, before/after and reason. The log is append-only.

## A note on the two source documents

This page follows the shipped permission set in `src/lib/rbac.ts` and the task rules in the brief, and differs from PLAN.md §3.2 in three places: the plan lets office staff raise their own leave, the plan and the shipped set disagree on whether professors raise leave, and the plan lets office staff submit reimbursements. Where a screen and this page disagree, treat the screen as a bug and report it; do not work around it.

## Related documents

- [Environment and sign-in setup](./ENVIRONMENTS.md)
- [Operations runbook](./RUNBOOK.md)
- [Security model](./SECURITY.md)
- [Role guides](./guides/README.md)

---

## Access, MFA and environment (current)

- The portal is served at `http://172.18.72.31:3000` on the IIT Mandi network.
- Accounts are invitation-only; public sign-up is disabled in GoTrue.
- Invitations are limited to `iitmandi.ac.in` and `students.iitmandi.ac.in`.
- GoTrue has TOTP enabled. Policy requires MFA for **super_admin**, **chair** and **prof**.
- **Enforcement status:** the application does not yet require an AAL2 session. A privileged
  user can currently sign in with a password alone. This is a known gap, recorded in
  [AS-BUILT.md](./AS-BUILT.md).
- The first account, `cqst.internal@gmail.com`, is the super administrator and should have
  its password rotated at first sign-in.