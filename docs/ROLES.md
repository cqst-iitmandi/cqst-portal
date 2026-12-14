# Roles and permissions

**Brand:** the CQST mark is at `/brand/cqst-logo.png` (navy wordmark, gold Q). Use it at the top of
any printed role summary; do not recolour or stretch it.

This is the single reference for who can do what in the CQST Portal. The role guides in
[`guides/`](./guides/README.md) are the task-level companions. The code authority is
`src/lib/rbac.ts` (keys, labels, ranks, permission keys), `src/lib/access.ts` (`ROUTE_ACCESS`),
`src/lib/authority.ts` (seat/MFA facts), `src/server/auth/session.ts` and the RLS policies and
helpers in `supabase/migrations/`.

## The authority model

1. **The live office/chair seat is the authority.** A person holding a live `org_role_seats` row for
   the active org is the office or chair for that org. A seat grants exactly the routes and actions
   its legacy role is listed on, and only in that org.
2. **A global `office`/`chair` role is a bridge, not a second authority.** It applies only while the
   person is a primary member of an org that has no live seat for the role. A transferred-out holder
   keeps the role row for the audit trail but cannot act; applying the global marker in every org
   the person joined would leak the CQST-era grant across tenants (0061, 0070, 0071).
3. **`super_admin` is the one truly global key.** It is outside the org plane, cannot be reached
   through an org seat, and reads academic decision records (leave, claims, progress) only through
   the audited, time-boxed break-glass grant (0054/0066). Account/audit administration and the
   operational request/bug queues under `/admin` are its own platform scope. It is not an academic
   approver.
4. **`resources_manager` is a secondary capability role**, not an admin-console or org authority.
5. **Relationship and personal branches are not org authority**: owner, assignee, requester,
   primary guide, committee member, TA incharge and reporter are checked against the row and the
   person.
6. One account, one institutional email. Roles are additive; the database re-checks every grant.
   Accounts are invitation-only; sign-in is email + password; TOTP MFA is required for the
   privileged portal roles and for live office/chair seats.

## Roles and ranks

| Key                    | Label                              | Rank | Typically held by                                        |
| ---------------------- | ---------------------------------- | ---: | -------------------------------------------------------- |
| `super_admin`          | Super Administrator                |  100 | One or two technical owners of the platform              |
| `chair`                | Chairperson, CQST                  |   80 | The Chairperson, one live holder per org                 |
| `prof`                 | Professor / Faculty Advisor        |   60 | CQST faculty, project PIs                                |
| `resources_manager`    | Resources Manager                  |   45 | Secondary role for resources and compute scheduling      |
| `office`               | Office Staff                       |   40 | The centre office team                                   |
| `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc` | Research scholars | 20 | Degree/project scholars                     |
| `btech`, `msc`         | Course-based students              |   20 | MTP / M.Sc project students                              |
| `project_staff`        | Project Staff (JRF/SRF/RA)         |   20 | Project-funded staff                                     |
| `intern`               | Research Intern / Visiting Student |   10 | Short-term intern                                        |

A grant may never exceed the grantor's rank; only an existing super administrator may create
another; `chair` is transferred, never granted. The last active super administrator cannot be
demoted, held, blocked or suspended.

## Screens by role

The navigation hides what an account cannot use, but the route table is the control. "Member" in
this table means the fourteen member keys; `super_admin` is the platform key and is listed
separately where it is admitted.

| Screen / route                                                       | Platform (`super_admin`) | Chair seat or `chair` | Prof | Scholars / project staff | Office seat or `office` | btech / msc / intern |
| -------------------------------------------------------------------- | :----------------------: | :-------------------: | :--: | :-----------------------: | :---------------------: | :------------------: |
| `/dashboard`, `/profile`, `/settings`, `/directory`, `/announcements` |           Yes            |          Yes          | Yes  |            Yes            |           Yes           |   Yes, while assigned |
| `/leave`, `/claims`, `/bookings`, `/meetings`, `/calendar`, `/guide`  |            No            |          Yes          | Yes  |            Yes            |           Yes           |   Yes, while assigned |
| `/approvals`                                                        |            No            |          Yes          | Yes  |            No             |           Yes           |          No          |
| `/projects`                                                         |            No            |          Yes          | Yes  |            No             |           Yes           |          No          |
| `/admin`, `/admin/users`, `/admin/onboarding`, `/admin/students`, `/admin/operations`, `/admin/audit`, `/admin/org`, `/admin/requests`, `/admin/bugs`, `/admin/rooms` | Yes | Yes | No | No | Yes | No |
| `/admin/groups`                                                      |            No            |          Yes          | Yes  |            No             |           Yes           |          No          |
| `/admin/advisees`                                                    |           Yes            |          Yes          | No   |            No             |           Yes           |          No          |
| `/admin/committees`                                                  |            No            |          Yes          | Yes  |            No             |           Yes           |          No          |
| `/admin/settings`, `/admin/platform`                                 |           Yes            |          No           | No   |            No             |           No            |          No          |
| `/tasks`, `/tickets`, `/resources`, `/compute`, `/chat`, `/requests`, `/bugs`, `/progress` | No | Yes | Yes | Yes | Yes | Yes, while assigned |
| `/supervision`                                                       |           Yes            |          Yes          | Yes  |            No             |           Yes           |          No          |
| `/assignment`, `/access-ended`                                       |            No            |          No           | No   |            No             |           No            |   Yes, while assigned |

`/leave/new` and `/claims/new` deliberately exclude the chair: the chair does not raise their own
leave or bills. Course-based students do not raise their own leave or claims; the office enters
them.

## Capability matrix

`Yes` means the role can do it; `No` means the control is absent, not merely hidden. The notes
narrow the grant.

### Identity, accounts and platform

| Capability                                   | super_admin | chair | prof | office | scholars / project staff |
| -------------------------------------------- | :---------: | :---: | :--: | :----: | :----------------------: |
| Sign in, edit own profile, read directory    |     Yes     |  Yes  | Yes  |  Yes   |           Yes            |
| Mandatory MFA (AAL2)                         |   Required  | Required | Required | Required (also for a seat) | Only if enrolled |
| Create an account                            | Any below 100; a second super-admin with confirmation | Below chair | No | Below office | No |
| Reset another person's password / resend link |     Yes     |  Yes  |  No  | Yes, below super-admin | No |
| Set hold / block / suspend / alumni          | Any, including chair and super-admin | Non-admin, hold/release only | No | Below super-admin; never the chair | No |
| Grant or revoke a role                       | Any except `chair` | Below chair, non-admin target | No | No | No |
| Transfer the chair seat                      |     Yes     | Yes, own org (0071) | No | No (office moves only the office seat) | No |
| Transfer the office seat                     |     Yes     | Yes, own org | No | Yes, own org | No |
| Read the audit log                           |     All     | CQST scope | Own actions | Own actions | No |
| Feature flags, org lifecycle, changelog, break-glass | Yes | No | No | No | No |

### Leave

| Capability                                | super_admin | chair | prof | office | scholars / project staff | course students |
| ----------------------------------------- | :---------: | :---: | :--: | :----: | :----------------------: | :-------------: |
| Raise own leave                           | Override only | No | Yes | Yes | Yes | No — office enters |
| Raise on another's behalf (with reason)   | Override only |  No   |  No  |  Yes   | No | No |
| Stage 1 recommendation                    | Override only | Any request | Own primary advisees | Faculty/office requests | No | No |
| Stage 2 final decision                    | Override only | Yes, except the project-PI single stage | No | No | No | No |
| Project-staff single-stage decision       | Override only | No | Own project lead | No | No | No |
| Withdraw own request                      |      —      |  —   | Draft/returned/advisor stage | Draft/returned/advisor stage | Draft/returned/advisor stage | No |
| Print / export / certify a record         | Override only | Yes | Own advisees | Yes | Own | Own |
| Grant weekend/holiday exemption           | Override only | Yes |  No  |  Yes   | No | No |
| Set or clear a leave freeze               |     Yes     |  Yes  |  No  |  Yes   | No | No |

Only the **primary** guide decides stage 1; a co-guide reads. The project PI closes a
`project_staff` request in one stage with no chair stage. Medical, Maternity, Paternity, Special,
Duty and Research leave are endorsed and forwarded by the Chair for Dean (Academics) sanction; the
Dean has no account or action. The signed-email decision endpoint exists but no call site mints a
link, so a decision is made in the portal.

### Bills, hall, meetings and events

| Capability                                | super_admin | chair | prof | office | scholars / project staff | course students |
| ----------------------------------------- | :---------: | :---: | :--: | :----: | :----------------------: | :-------------: |
| Submit own bill / contingency             |     No      |  No   | Yes | No | Yes (contingency not for M.Tech) | No |
| Raise a bill/claim for another (reason)   | Action only |  No   |  No  |  Yes   | No | No |
| Decide a bill                             | Action only |  No   |  No  |  Yes   | No | No |
| Decide a contingency                      | Override only | Guide → chair stage 2 only | Own guide/PI stage | Office-routed only | No | No |
| Book a hall room                          | Action only |  Yes  | Yes | Yes | Yes | Yes, while assigned |
| Auto-confirm own booking                  | Action only |  Yes  |  No  |  Yes   | No | No |
| Confirm / reject a booking                | Action only |  Yes  | Own advisee's request | Yes | No | No |
| Block a room for maintenance              |     Yes     |  Yes  |  No  |  Yes   | No | No |
| Call a meeting                            | Action only |  Yes  | Yes | Yes | No | No |
| Edit / reschedule a meeting               | Action only |  Yes  | Own called meeting | Yes | No | No |
| Mark a past meeting or booking completed  | Action only |  Yes  | Own record | Yes | Own booking | Own booking |
| Submit minutes                            | Participant / convener | — | — | — | — | — |
| Approve minutes                           | Convener, chair or office (not the submitter) | | | | | |
| Create an event                           | Action only |  Yes  | Own, non-wide audience | Yes | No | No |
| Publish a wide / public event             | Action only |  Yes  |  No  |  Yes   | No | No |
| Manage the academic calendar              | Action only |  Yes  |  No  |  Yes   | No | No |

### Communications and operations

| Capability                                | super_admin | chair | prof | office | scholars / project staff |
| ----------------------------------------- | :---------: | :---: | :--: | :----: | :----------------------: |
| Publish an announcement                   | Changelog only | Yes | Own advisees | Yes | No |
| Broadcast to the whole org                | Changelog only | Yes | No | Yes | No |
| Pin an announcement                       | Action only |  Yes  |  No  |  No    | No |
| Create / manage a project                 | Action only |  Yes  | Yes (self as PI) | Yes, with a PI | No |
| Nominate a project member                 | Action only |  Yes  | Own project | `pending` only | No |
| Approve / end project membership          | Action only |  Yes  | Own project | No | No |
| Form a committee / supervise MTP          | Action only |  Yes  | Own scholars/assignments | Yes | No |
| Submit a progress report                  |     No      |  No   |  No  |  No    | Yes, in a live window |
| Decide a progress report                  | Action only |  Yes  | Own advisees | Yes | No |
| Raise / support an office request         | Action only |  Yes  | Yes  | Yes    | Yes |
| Decide an office request                  |     Yes     |  Yes  |  No  |  Yes   | No |
| Report a bug                              | Action only |  Yes  | Yes  | Yes    | Yes |
| Triage a bug                              |     Yes     |  Yes  |  No  |  Yes   | No |
| Create a ticket                           | Action only |  Yes  | Yes  | Yes    | Yes |
| Triage / resolve a ticket                 | Action only |  Yes  |  No  |  Yes   | No |
| Manage resources                          | Action only | Permission matrix | No | No | No |
| Submit a compute job                      | Action only |  Yes  | Yes  | Yes    | Yes |
| Schedule compute                          | Action only | — | — | — | — |
| Create a team or channel                  | Action only |  Yes  | Yes  | Yes    | Yes |
| Chat in a visible conversation            | Action only |  Yes  | Yes  | Yes    | Yes |
| Open a private team, private channel or DM | Only as a member | Only as a member | Only as a member | Only as a member | Only as a member |

"Action only" means the server action or database accepts the role but there is no member screen
for the platform account on that surface; the platform role is outside the member-only routes in
`src/lib/access.ts`. Where a console screen exists (`/admin/requests`, `/admin/bugs`,
`/admin/rooms`, the account and seat screens), the cell says Yes.

A live office or chair seat is not a chat moderator. Private teams, private channels and direct
messages are readable only by their members; `app.can_manage_chat_channel()` adds channel/team
owners and the platform `super_admin`, never a seat. Chat never emails, and a message body or
attachment never appears in a push payload.

`resources_manager` can manage/approve resources and schedule compute, but it is not a staff-console
role and does not open `/admin`.

## What each role can never do

| Role | Must always be denied |
|---|---|
| `super_admin` | Academic decisions and org records without a break-glass reason; the member-only routes (`/leave`, `/claims`, `/bookings`, `/meetings`, `/calendar`, `/tasks`, ...); a second super-admin without explicit confirmation. |
| `chair` | Raising their own leave or bills; deciding their own request; installing a chair (only a live chair or super-admin may); granting at or above their own rank; settings, flags or platform console. |
| `prof` | `/admin`, `/admin/users`, `/admin/onboarding`; the chair stage; broadcasting; another professor's advisees. |
| `office` | The chair signature; acting on the chair or a super-admin; granting roles; deciding their own request; transferring the chair seat (0071). |
| Scholars / project staff | Any decision stage; `/admin`; role grants; org-wide reads of another person's records; a task assigned to someone else. |
| `btech` / `msc` / `intern` | Raising their own leave/claims; any admin or decision power; the portal after the assignment ends. |

## Account and sign-in facts

- Public signup is disabled. Accounts are created by the office/chair/super-admin or by an
  approved onboarding application.
- Institute domains are `iitmandi.ac.in` and `students.iitmandi.ac.in`. The external-intern path in
  Student access is the only non-institute account creation, and it creates the dated assignment
  with the identity.
- There is no 72-hour invitation token; an account receives a single-use recovery link. A guide
  invitation from `/join` is a 30-day token (0065) and is cleared on decision.
- Password minimum is 12 characters. There is no breached-password lookup in this build.
- MFA is mandatory for `super_admin`, `chair`, `prof`, `office` and live office/chair seats.
- States are `active`, `on_hold` (sign in and read, writes denied), `blocked` and `suspended`
  (sign-in refused, session revoked), and `alumni` (terminal; ends live memberships and requires
  the seats to be transferred first).
- Every account action — create, reset, hold, block, suspend, alumni, role grant/revoke, seat
  transfer — is audited with actor, target, before/after and a reason.

## Escalation paths

| Situation | First contact | Then |
|---|---|---|
| Leave stuck at the guide stage | Your guide | The chair may use the existing stage-1 authority; there is no 48-hour auto-timer |
| Leave stuck at the chair stage | The chair | A super administrator, for a recorded override |
| A decision looks wrong | Your guide | The chair, then a super administrator |
| Cannot sign in, forgot password, MFA lost, account on hold | The office | A super administrator for a super-admin account |
| Mail not arriving, unsubscribe link rejected | The office or platform owner | Institute IT if mail is rejected before the portal |
| Hall conflict or maintenance | The office | A super administrator only if the room record is wrong |
| Suspected impersonation, leaked link or unauthorised access | A super administrator immediately | Institute IT security, in parallel |

Send the reference (for example `CQST/LV/2026/0041`), the dates and a screenshot. A message without
a reference costs a day.

## IIT Mandi leave ordinance alignment

Policy follows IIT Mandi Academics notification `IITMandi/Acad/Notf./2022/4706-13`:

- **Academic year:** 1 August – 31 July, split into First Half (1 Aug – 31 Jan) and Second Half
  (1 Feb – 31 Jul). Unavailed first-half Personal Leave carries into the second half and lapses on
  31 July.
- **Advance notice:** Personal, Duty, Research, Vacation, Maternity and Paternity need 10 days,
  unless an emergency exception with a written reason is recorded. A start date before today is
  never allowed.
- **Pools:** Personal 30 days/AY with a 21-day continuous stretch cap; a separate 30-day Medical
  pool; Maternity 180 days once per tenure; Paternity 15 days once per tenure; Duty 15; Research 30;
  Special 10. Project staff default to a 20-day entitlement.
- **No clubbing:** two different leave types cannot sit on strictly adjacent calendar days;
  weekends and closed holidays may prefix or suffix.
- **Sanction:** Personal, Casual and Vacation by the Chairperson, CQST. Medical, Maternity,
  Paternity, Special, Duty and Research are endorsed and forwarded by the Chair for Dean
  (Academics) sanction; the Dean decision is outside the portal.

## Related documents

- [Environment and sign-in setup](./ENVIRONMENTS.md)
- [Operations runbook](./RUNBOOK.md)
- [Security model](./SECURITY.md)
- [Role guides](./guides/README.md)
- [Feature guides](./FEATURES.md)
