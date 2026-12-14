# Email coverage matrix

Which user-facing workflow sends which email, and where it is triggered. Every
message goes through `queueAndSendEmail` (persisted in `email_outbox`, retried by
`/api/cron/dispatch`) and is composed with `brandedEmail` via
`src/server/email/notify.ts`.

Rules applied to every added message:

- recipients are **active profiles only**, loaded with the service-role client
  because RLS hides other members' addresses, deduplicated and capped at **200**
  (batched 40 per provider call);
- the plain-text and HTML alternatives carry the same words, every interpolated
  value is escaped, and the body always names a **reference** and the **portal
  URL**;
- subjects use `[CQST/<reference>]` when the record has a reference
  (`CQST/LV/…`, `CQST/CLM/…`, `CQST/HBK/…`, `CQST/MTG/…`, ticket `TKT-…`,
  compute `JOB-…`, event/announcement slug, resource code);
- no balance, diagnosis, bank data, receipt/attachment content or password is
  ever placed in a body — only references, dates, titles, statuses and notes the
  decision-maker wrote for that record.

## Matrix

| Workflow | Trigger | Recipients | Status |
| --- | --- | --- | --- |
| Leave — submit | `submitLeaveRequest` | Applicant confirmation; stage-1 approver (primary advisor, or office when there is no advisor) | Existing applicant mail kept; **approver added** |
| Leave — resubmit after return | `resubmitLeave` | Applicant confirmation; stage-1 approver | Existing applicant mail kept; **approver added** |
| Leave — stage-1 decision | `decideLeave` (approve/return/reject) | Applicant; on approval, the Chairperson for the final stage | Existing applicant mail kept (HTML now escaped); **chair advance added** |
| Leave — withdraw | `cancelLeave` | Stage-1 approver when the request was with them | **Added** |
| Leave — weekend/holiday exemption | `grantBridgeExemptionAction` | Applicant | **Added** |
| Claims — submit | `createClaimAction` | Claimant confirmation; stage-1 approver (office / guide / chair per route) | **Added** |
| Claims — decision | `decideClaim` | Claimant on every decision; next approver when a stage advances | **Added** |
| Claims — resubmit after return | — | — | Not applicable: no resubmission action exists yet (routes reset is outside migration 0022) |
| Hall booking — request | `createBooking` (member, pending) | Office + requester's guide | **Added** |
| Hall booking — auto-confirm | `createBooking` (staff, confirmed on creation) | Requester | **Added** |
| Hall booking — decision | `decideBooking` | Requester, with the decision note | **Added** (template existed, unused) |
| Hall booking — cancel/withdraw | `cancelBooking` | Office when the requester withdrew; requester when the office cancelled | **Added** |
| Hall booking — guest invite | `inviteOutsiderToBookingAction` | External guest, with QR ticket | Existing; reference and portal link added |
| Meeting — create/invite | `createMeeting` | Every invitee (caller excluded) | **Added** (template existed, unused) |
| Meeting — update | — | — | Not applicable: no update action exists |
| Meeting — cancel | `cancelMeeting` | Invitees (+ caller when someone else cancelled) | **Added** |
| Meeting — RSVP | `respondToMeeting` | — | Not emailed: a reply is in-app state, and mailing the organiser per answer is noise |
| Event — publish | `createEvent`/`updateEvent` (draft→published)/`publishEvent` | Targeted internal audience (`all`, `phd`, `prof`, `office`, `project`); public events are not mailed | **Added**; a role-targeted event published later from the detail page cannot resolve its role and sends nothing rather than mailing everyone |
| Event — register / invite | `publicEventOptInAction`, `inviteExternalToEventAction` | External guest, with QR ticket | Existing |
| Event — cancel | `cancelEvent` | Internal registrants and external registrants | **Added** |
| Announcement — publish | `createAnnouncement` (published), `updateAnnouncement` (draft→published), `publishAnnouncement` | The announcement's audience: all active members, one role, or the author's advisees; author excluded; capped at 200 | **Added** |
| Ticket — create | `createTicketAction` | Office + resources manager (existing); requester acknowledgement | Existing staff mail kept; **requester ack added** |
| Ticket — assign / status / resolution | `updateTicketStatusAction` | Creator on status change; new assignee on assignment | **Added** |
| Ticket — comment | `addTicketCommentAction` | Staff reply → creator; creator reply → assignee. Internal notes never leave the staff side | **Added** |
| Task — create/assign | `createWorkspaceTaskAction` | Assignee, group members or project members (creator excluded) | Existing; **project members + due date added** |
| Task — status / submission | `updateWorkspaceTaskAction` | Task creator | **Added** |
| Resource — create catalogue entry | `createResourceAction` | — | Not applicable: an inventory change is not an event anyone must act on |
| Resource — request | `requestResourceAction` | Resource managers when approval is required; requester when auto-approved | **Added** |
| Resource — decision | `decideResourceRequestAction` | Requester | **Added** |
| Compute — submit | `submitComputeJobAction` | Compute managers | **Added** |
| Compute — schedule / status | `updateComputeJobAction` | Submitter | **Added** |
| Compute — cancel | `cancelComputeJobAction` | Submitter when a manager cancelled it | **Added** |
| Minutes — submit | `submitMinutesAction` | Meeting/event conductor | **Added** |
| Minutes — decision | `decideMinutesAction` | Submitter | **Added** |
| Academic calendar — publish | `createAcademicCalendarItem` | Target roles, or all active members | Existing |
| Onboarding / committees / progress | see `onboarding*.ts`, `committees.ts`, `progress.ts` | Applicant, guide, committee | Existing |
| Office requests / bug reports | `office-requests.ts`, `bug-reports.ts` | Owners of those modules | Existing (other agents) |
| Accounts / auth | `accounts.ts`, `auth.ts`, onboarding invite | Invitee, account holder | Existing |
| Chat — mention / DM / reply | `sendChatMessageAction` | The mentioned member, the DM participants, the root author | **Not applicable by design**: chat is email-free; recipients get a best-effort web push (`notifyUsersPush`) and the in-app row. A plain channel post notifies nobody. |
| Chat — channel post | `sendChatMessageAction` | — | None: no mail and no push when nobody is mentioned and it is not a DM or a reply to your post |

## Deliberate exceptions

- **Chat** never sends email. A mention, a direct message and a reply to your own post get a
  best-effort push and an in-app row; any other channel post notifies nobody. No message body,
  file name or attachment is placed in a push payload or a mail body.
- **Meeting RSVP** and **meeting update** are not emitted: there is no update
  action, and an RSVP is answered in the portal rather than by mail.
- **Public events** on publish are not mailed; reach comes from the public event
  page plus the opt-in and invite flows. Cancelling a public event does mail its
  registrants, because they already hold a ticket.
- **Unresolvable audiences** send nothing. `events.audience` and some legacy
  announcement rows keep only the coarse column (`role`); guessing would mail
  everyone.

## Verification

```bash
npx tsc --noEmit
npx eslint src/server/actions src/server/email
```
