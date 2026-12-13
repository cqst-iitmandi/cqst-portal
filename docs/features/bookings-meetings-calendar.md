# Hall bookings, meetings and calendar

## 1. Purpose and scope

This domain covers the centre's shared time and space:

- **Hall booking** — the common hall and seminar room, with hard conflict prevention, a turnaround
  buffer, recurring series, maintenance holds and outsider tickets.
- **Meetings** — an academic-staff member calls a meeting, optionally reserving a room atomically,
  invites members, and tracks RSVP; participants can write minutes and the convener approves them.
- **Events** — internal talks/seminars/defences/workshops and public events with a public page and
  QR registration.
- **Academic calendar** — office/chair-maintained holidays, exams, deadlines and notices; holidays
  feed the leave weekend/holiday exemption.
- **Unified calendar** — a month/week/agenda view over events, meetings, academic items, office
  request deadlines, task due dates, report cycles and claim cycles.

It is CQST-only: one seeded organisation and its rooms. There is no institute-wide room inventory
or central timetabling integration.

## 2. Roles and who can do what

| Capability                                      |            super_admin             |   chair    |                prof                |   office   | scholars / project staff |   btech / msc / intern   |
| ----------------------------------------------- | :--------------------------------: | :--------: | :--------------------------------: | :--------: | :----------------------: | :----------------------: |
| See the hall grid and request a slot            |            Action only             |    Yes     |                Yes                 |    Yes     |           Yes            |   Yes, while assigned    |
| Booking confirms on creation                    |            Action only             |    Yes     |               **No**               |    Yes     |            No            |            No            |
| Confirm / reject a booking                      |            Action only             |    Yes     | Only own primary advisee's request |    Yes     |            No            |            No            |
| Cancel a booking                                |            Action only             |    Yes     |          Own request only          |    Yes     | Own pending request only | Own pending request only |
| Administer rooms (add/rename/buffer/deactivate) |                Yes                 |    Yes     |                 No                 |    Yes     |            No            |            No            |
| Block a room for maintenance                    |                Yes                 |    Yes     |                 No                 |    Yes     |            No            |            No            |
| Invite an outsider with a QR ticket             | Any member who can see the booking |            |                                    |            |                          |                          |
| Call a meeting                                  |            Action only             |    Yes     |                Yes                 |    Yes     |            No            |            No            |
| Edit / reschedule a meeting                     |            Action only             |    Yes     |         Own called meeting         |    Yes     |            No            |            No            |
| RSVP to an invitation                           |             If invited             | If invited |             If invited             | If invited |        If invited        |        If invited        |
| Cancel a meeting                                |            Action only             |    Yes     |         Own called meeting         |    Yes     |            No            |            No            |
| Mark a past meeting / booking completed         |            Action only             |    Yes     |         Own record only            |    Yes     |      Own booking only     |      Own booking only     |
| Submit minutes                                  |       Participant/conductor        |            |                                    |            |                          |                          |
| Approve minutes                                 |  The convener (not the submitter)  |            |                                    |            |                          |                          |
| Correct minutes                                 |            Action only             |    Yes     |      Own called meeting's minutes   |    Yes     | Own pending minutes only | Own pending minutes only |
| Create an event                                 |            Action only             |    Yes     |       Yes, non-wide audience       |    Yes     |            No            |            No            |
| Publish `/events` publicly                      |            Action only             |    Yes     |                 No                 |    Yes     |            No            |            No            |
| Register for a public event                     |        Anyone with the link        |            |                                    |            |                          |                          |
| Manage the academic calendar                    |            Action only             |    Yes     |                 No                 |    Yes     |            No            |            No            |

"Action only" for the platform role means the action/RPC accepts `super_admin` but there is no
member page (`/bookings`, `/meetings`, `/calendar`) for that account; room administration and
maintenance blocks are available from `/admin/rooms`.

Two code facts differ from older prose:

- **A professor's hall booking is not auto-confirmed.** `AUTO_CONFIRM` in
  `src/server/actions/bookings.ts` is `chair`, `office`, `super_admin` only. A professor's request
  enters `requested` and waits for the office (or the professor's own guide authority over an
  advisee).
- **The Chair is in the booking decider set** in code (`DECIDERS` includes `chair`) even though
  the permission narrative says the office alone confirms. The database policy
  `hall_bookings_update_office` accepts a chair seat as well.

## 3. End-to-end flow and states

### 3.1 Hall booking

```
requested ──confirm──> confirmed ──(window passes)──close──> completed
    │                       │
    ├──reject──> rejected   └──cancel──> cancelled
    └──cancel──> cancelled
```

- `createBooking` validates a future start (5-minute grace), an end after the start, a maximum
  12-hour duration, a known active room, and recurrence `none|daily|weekly|monthly` with
  1–26 occurrences. A repeat count >1 requires a pattern.
- The whole series is expanded and checked before any write. Every occurrence is compared with
  live bookings and room blocks **and** the earlier occurrences; one clash rejects the series and
  nothing is written.
- The UI/action check mirrors the database exclusion constraint `hall_no_overlap`
  (`room_id`, `tstzrange(starts_at, ends_at)`) and the `guard_room_block_overlap` trigger. A race
  still ends at SQLSTATE `23P01` and is reported as a clash.
- Staff (`chair`, `office`, `super_admin`) create a `confirmed` row directly; everyone else creates
  `requested`.
- A recurring series is one intent: a decision or cancellation on any occurrence updates the
  parent and all children.
- `decideBooking` accepts `confirmed|rejected`, requires a note for rejection, and only the office,
  chair, super-admin or the requester's primary accepted guide may decide.
- `cancelBooking` allows the requester to cancel a pending request, or a confirmed booking up to
  two hours before it starts (`requesterCancelVerdict`); staff cancel requested or confirmed rows.
  A hold that backs a scheduled meeting cannot be cancelled on its own (0059) — cancel the
  meeting, which releases the hold. Cancelling any occurrence releases the whole series.

Conflict rules (`src/server/services/booking-policy.ts`):

| Rule               | Value                                                           |
| ------------------ | --------------------------------------------------------------- |
| Room hours         | 08:00–21:00 IST                                                 |
| Turnaround buffer  | The room's `buffer_minutes` (default 15), applied symmetrically |
| Occupying statuses | `requested`, `confirmed` (a `completed` window has passed and is excluded) |
| Maximum duration   | 12 hours per occurrence                                         |
| Suggestions        | 30-minute steps on the same day, up to 8 free windows           |
| Maintenance holds  | `room_blocks` rows are treated as confirmed occupancy           |

### 3.2 Outsider tickets

`inviteOutsiderToBookingAction` creates a `booking_invites` row with a 32-hex QR token and emails
the guest a ticket. `GET /api/checkin?type=booking&token=…` shows status; `POST` by staff marks
`checked_in_at`. A duplicate invite is reported as an existing ticket, not a raw constraint error.

### 3.3 Meetings

```
scheduled ──cancel──> cancelled
    │
    └──(end passes)──edit──> scheduled (moved time / room / guest list)
    │
    └──close──> completed (0063)
```

- `createMeeting` requires academic staff (`prof`, `chair`, `office`, `super_admin`), a title
  ≥3 characters, a future start, end > start, ≤12 hours, an optional `http(s)` join URL, and at
  most 200 invitees. Invitees must be visible in `directory` (active members).
- If a room is chosen, one security-definer RPC (`app.create_meeting`, 0059) writes the meeting,
  its linked `hall_bookings` hold and the invitee array in a single transaction. A crash cannot
  leak a hold.
- The hold follows real authority: office/chair/super-admin get `confirmed`; a professor gets
  `requested` and the meeting page says "room requested" until the office confirms it.
- Rejecting a hold clears the meeting's room (it stays scheduled, venue to be confirmed).
  Cancelling the meeting releases the hold in the same transaction (`app.cancel_meeting`).
- `updateMeeting` / `/meetings/[id]/edit` (0063) changes a `scheduled` meeting in place: title,
  agenda, time, room, join link and the whole guest list. The convener or office/chair/super-admin
  may do it. One security-definer RPC (`app.update_meeting`) moves the linked hold, re-checks the
  room against live bookings and blocks (the exclusion constraint still refuses a clash with
  `23P01`, and nothing is written), swaps the invitee diff and returns `added`/`removed`. A
  professor's hold stays `requested` on a move; unchanged guests keep their RSVP.
- A moved meeting mails the unchanged guest list once with the changed lines, mails each newly
  added person a fresh invitation, and tells each removed person they are off the list. An
  agenda-only edit mails nobody.
- `respondToMeeting` accepts `accepted|declined|tentative` only from the invitee, only while the
  meeting is `scheduled`. RSVP is not emailed; it is in-app state.
- `cancelMeeting` is allowed for the caller or office/chair/super-admin, only while `scheduled`,
  and cancels the linked room booking so the room is released.
- `completeMeeting` (0063) closes a `scheduled` meeting whose end has passed, setting the meeting
  and its hold to `completed` in one transaction. A future meeting is refused. Completion is
  shown on the detail page and moves the meeting into "Past and closed".

### 3.4 Minutes

- Minutes may only be filed once the session has happened: a `scheduled` **or `completed`**
  meeting whose end has passed, or a `published` event whose end has passed (0059, 0063). A
  cancelled or future session has no minutes.
- A participant (meeting invitee or event registrant), the convener or staff can submit; the row
  starts `pending_approval` with the next `version` (one row per session and version).
- The convener (the meeting caller / event creator), the chair or the office approves or rejects;
  the submitter cannot approve their own minutes. When the convener submitted them, the chair and
  the office are notified instead. A rejection requires a note, which is mailed and shown on the
  minutes. The submitter is emailed the outcome.
- `reviseMinutesAction` (0063) corrects minutes without deleting anything. The author may fix
  their own `pending_approval` draft in place (it stays one pending version). Any other correction
  — an approved or rejected row, or a convener/staff edit of someone else's minutes — is written
  as the next `version` with `revises_id` pointing at the row it replaces, and the approvers are
  mailed. The panel labels which of the two will happen before it is saved.

### 3.5 Events

```
draft ──publish──> published ──cancel──> cancelled
```

- Event creators are `prof`, `chair`, `office`, `super_admin`. The audience presets are `all`,
  `public`, `phd`, `prof`, `office`, `project_staff`; `all` and `public` are “wide” and only
  chair/office/super-admin may publish them.
- The public page (`/events/[slug]`) filters `status = published` **and** `audience = public`.
  Internal events never appear there.
- `starts`/`ends` are interpreted in IST (`+05:30`); an all-day event without an end lasts until
  23:59 IST on its day.
- A public visitor can opt in with name/email and receive a QR ticket; an authorised member can
  invite an external viewer/speaker/DC guest. QR codes are issued to viewer/public roles, not to
  speakers or DC members.
- Creating or publishing a role-targeted event stores the exact role in `events.audience_role`
  (0059), so publishing it later from the detail page still reaches that role.
- `/calendar/[slug]/edit` edits and reschedules an event; changing the time, end, venue or join
  link of a published event mails every internal and external registrant.
- Cancelling an event mails internal and external registrants.

### 3.6 Academic calendar

- `createAcademicCalendarItemAction` is office/chair/super-admin only. Item types are `holiday`,
  `deadline`, `exam`, `notice`; dates are inclusive; optional target group and roles; optional
  email notification.
- A targeted notice resolves recipients through the shared recipient module: group members plus the
  group's guide, or the selected role grants plus the live office/chair seats, or every active
  member when nothing is targeted. A seat transfer therefore changes who receives future calendar
  mail; a notice above five recipients is sent BCC-only.
- A holiday row feeds `computeBridgeExemption` when the office grants a weekend/holiday exemption
  on leave.
- There is a create action only: no edit, delete or cancel action for an academic item.

### 3.7 Unified calendar

`loadCalendarItems` (`src/server/queries/calendar.ts`) reads the viewer's RLS-visible rows and maps:

- events (`status = published`, plus the viewer's own drafts), meetings (`scheduled`), academic items
  (group/role-targeted), office requests with a `needed_by`, non-done tasks with a due date,
  review-cycle close dates, claim-cycle close dates, **hall bookings** (`requested`/`confirmed`)
  and **room blocks**. The viewer's own drafts appear as a dashed "Draft" source, never as live
  events.
- A hall booking is read through `hall_booking_directory`, so it carries another member's masked
  title only. The calendar renders "Hall booked · Common Hall" for a booking the viewer may not
  open and links to `/bookings`; the viewer's own booking, or the office/chair view, names it and
  links to `/bookings/[id]`. The masked title is never shown verbatim.
- A `room_blocks` row is a distinct "Hall blocked" source with the reason as its secondary line,
  so maintenance is never mistaken for a member's booking.

The month/week/agenda views are hand-built (no FullCalendar); `groupItemsByDay` and
`sortCalendarItems` control ordering.

## 4. UI routes and server actions

| Route                                           | Purpose                                               | Actions / reads                                                                   |
| ----------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `/bookings` — `src/app/(app)/bookings/page.tsx` | Day grid, room blocks, pending queue                  | `loadCalendarItems` not used; direct reads; `cancelBooking`                       |
| `/bookings/new`                                 | Slot, recurrence, live conflict check                 | `createBooking`                                                                   |
| `/bookings/[id]`                                | Detail, decision panel, outsider invite, cancel       | `decideBooking`, `cancelBooking`, `inviteOutsiderToBookingAction`                 |
| `/meetings`                                     | List of meetings the viewer can see                   | direct reads                                                                      |
| `/meetings/new`                                 | Title, agenda, time, room, invitees, join URL         | `createMeeting`                                                                   |
| `/meetings/[id]`                                | Detail, RSVP, edit link, cancel, complete, minutes    | `respondToMeeting`, `cancelMeeting`, `completeMeeting`, `submitMinutesAction`, `decideMinutesAction`, `reviseMinutesAction` |
| `/meetings/[id]/edit`                           | Edit time, room, agenda, guest list                   | `updateMeeting`                                                                   |
| `/calendar`                                     | Month/week/agenda over all sources                    | `loadCalendarItems`                                                               |
| `/calendar/[slug]`                              | Event detail and actions                              | `publishEvent`, `cancelEvent`, `updateEvent`                                      |
| `/calendar/new`                                 | Choose event or academic item                         | —                                                                                 |
| `/calendar/new/event`                           | Event form                                            | `createEvent`                                                                     |
| `/calendar/academic`                            | Academic calendar list                                | `createAcademicCalendarItemAction`                                                |
| `/events/[slug]`                                | Public event page                                     | `publicEventOptInAction`                                                          |
| `/api/checkin`                                  | QR ticket display and staff check-in                  | `src/app/api/checkin/route.ts`                                                    |

`/calendar/new` is academic-staff only (`src/lib/access.ts`); `/bookings` and `/meetings` are open
to every member role (not the platform role), with `/meetings/new` restricted to academic staff.

## 5. Data tables and RLS helpers

| Object                                                                                                                        | Role                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `rooms`                                                                                                                       | Room name, capacity, buffer, active flag.                                                                               |
| `hall_bookings`                                                                                                               | Booking reference `CQST/HBK/YYYY/NNNN`, requester, room, window, status, decision fields, recurrence parent/rule/count. |
| `room_blocks`                                                                                                                 | Maintenance/institute holds with a reason and window.                                                                   |
| `booking_invites`                                                                                                             | External guest, role, QR token, check-in timestamp.                                                                     |
| `hall_booking_directory`                                                                                                      | Definer view used for safe booking reads.                                                                               |
| `meetings`                                                                                                                    | Meeting reference `CQST/MTG/YYYY/NNNN`, title, agenda, room/join URL, status, caller, `room_booking_id`.                |
| `rooms` (org plane)                                                                                                           | `rooms.org_id` (0059) scopes the inventory and its blocks to the org; that org's office/chair administer it.            |
| `meeting_invitees`                                                                                                            | Invitee, response, responded timestamp.                                                                                 |
| `meeting_minutes`                                                                                                             | Meeting or event, summary, decisions, action items, status, approver, `version` (unique per session).                   |
| `events` (`audience_role` for a role target), `event_occurrences`, `event_speakers`, `event_registrations`, `event_reminders` | Event, recurrence, speakers, registrations/QR, reminders.                                                               |
| `academic_calendar_items`                                                                                                     | Type, title, dates, target group/roles, notify flag.                                                                    |
| `audit_log`                                                                                                                   | Booking decisions and other actions where the action writes it.                                                         |

RLS and guards:

- `rooms_read` / `rooms_write`; `room_blocks_read` / `room_blocks_write`; `hall_bookings_read`,
  `hall_bookings_insert`, `hall_bookings_update_own`, `hall_bookings_update_office`,
  `hall_bookings_update_advisor`, `hall_bookings_update_meeting`.
- `hall_no_overlap` exclusion constraint; `guard_hall_booking_room_block`,
  `guard_room_block_overlap`.
- `meetings_read` / `meetings_insert` / `meetings_update`; `meeting_invitees_read` / insert /
  respond; `meeting_minutes_select` / insert / update.
- `events_select` (public published-public rows plus internal audience), `events_insert`,
  `events_update`, `event_registrations_*`.
- `academic_calendar_items` read for members, write for office/chair/super-admin.
- Helpers: `app.can_access_portal`, `app.is_member`, `app.has_role`, `app.is_org_member`,
  `app.is_advisor_of`, `app.can_manage_event`, `app.can_view_event`, `app.can_view_meeting`,
  `app.can_manage_meeting`, `app.meeting_is_scheduled`.
- Transactional definer functions: `app.create_meeting`, `app.cancel_meeting`, `app.update_meeting`,
  `app.complete_meeting`, `app.complete_booking`. Each repeats the caller's authority because a
  definer function bypasses RLS, and each commits or rolls back its whole change.

The booking read policy is deliberately narrow: requester, their accepted advisor, office/chair in
the org, or super-admin. `hall_booking_directory` is the definer view used where a wider but safe
projection is needed.

## 6. Notifications and emails

| Event                           | Template                                  | Recipient                                                |
| ------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| Booking requested               | `booking-requested`                       | Office; requester (some paths); guide where configured   |
| Booking confirmed/rejected      | `booking-decision`                        | Requester, with the decision note                        |
| Booking cancelled/withdrawn     | `booking-cancelled` / `booking-withdrawn` | The other party                                          |
| Outsider invite                 | `booking-invite`                          | External guest, with QR ticket                           |
| Meeting invitation              | `meeting-invitation`                      | Every invitee (caller excluded)                          |
| Meeting updated                 | `meeting-updated`                         | Guests who stay, plus the caller; changed lines only     |
| Invitee added to a meeting      | `meeting-invitation`                      | The added person                                         |
| Invitee removed from a meeting  | `meeting-updated`                         | The removed person                                       |
| Meeting cancelled               | `meeting-cancelled`                       | Invitees; caller if someone else cancelled               |
| Minutes submitted / decided     | `minutes-submitted` / `minutes-decision`  | Convener / submitter                                     |
| Minutes corrected               | `minutes-submitted`                       | Convener, or chair and office when the convener wrote it |
| Event published                 | `event-published`                         | Targeted internal audience; public events are not mailed |
| Event cancelled                 | `event-cancelled`                         | Internal and external registrants                        |
| Academic item                   | `academic-calendar`                       | Target group/roles or all active members                 |
| Public opt-in / external invite | `event-invite`                            | Guest, with QR ticket                                    |

RSVP is not emailed. Hall bookings and meetings are in-app/push plus the mail above; the policy
classes treat booking requests/decisions as workflow/decision, confirmations and withdrawn notices
as in-app-only, and announcements/events as digest with opt-in. Recipients are resolved through
`src/server/email/recipients.ts` (office/chair seats, the requester's guide, project/committee
members), so a seat transfer moves booking and calendar mail. A send above five recipients is
BCC-only; the plan's office/chair seat slot is resolved into CC by `src/server/email/cc.ts`,
deduplicated against `To` — see [notifications-and-email.md](./notifications-and-email.md) §6. The
meeting hold and its invitees are written by one RPC (`app.create_meeting`), so a meeting never
exists without its room row.

## 7. Errors, freeze/window rules and edge cases

| Situation                                    | Behaviour                                                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Overlap                                      | Refused before insert with the conflicting booking's title/time; a race returns the DB clash message.    |
| Buffer clash                                 | Refused with the required turnaround minutes.                                                            |
| Outside 08:00–21:00                          | Refused; suggestions only offer in-hours slots.                                                          |
| Start in the past                            | Refused (5-minute grace for clock skew).                                                                 |
| More than 12 hours                           | Refused.                                                                                                 |
| Recurrence >26 or bad rule                   | Refused by the schema.                                                                                   |
| One occurrence clashes                       | The entire series is refused; nothing is written.                                                        |
| Decision race                                | The update is guarded on `status = requested`; the loser gets “already decided”.                         |
| Professor self-confirm                       | Not offered; the request goes to the office/guide.                                                       |
| Requester cancels a confirmed booking        | Allowed up to two hours before it starts; closer than that the office cancels.                           |
| Cancel a hold that backs a scheduled meeting | Refused; cancel the meeting, which releases the hold.                                                    |
| Reject a hold that backs a scheduled meeting | The meeting loses its room and stays scheduled, venue to be confirmed.                                   |
| Cancel a confirmed booking as the requester  | Refused; the office must cancel.                                                                         |
| Room block                                   | Created from `/admin/rooms`; the overlap trigger still refuses a block over a live booking or block.     |
| Meeting room clash                           | Refused by the same policy; no meeting row is created.                                                   |
| Invitee no longer active                     | Refused before insert.                                                                                   |
| Join URL not http(s)                         | Refused.                                                                                                 |
| RSVP after cancellation/completion           | Refused.                                                                                                 |
| Meeting cancel by a non-caller non-manager   | Refused.                                                                                                 |
| Edit a cancelled or completed meeting        | Refused; only a scheduled meeting can be changed.                                                        |
| Edit a meeting by a non-caller non-manager   | Refused.                                                                                                 |
| Reschedule a meeting onto a taken slot       | Refused by the exclusion constraint; the whole edit rolls back.                                           |
| Complete a meeting that has not ended        | Refused.                                                                                                 |
| Complete a booking that backs a live meeting | Refused; complete the meeting, which closes the hold.                                                     |
| Minutes self-approval                        | Refused. A conductor who wrote the minutes has the chair/office approve.                                 |
| Minutes for a future or cancelled session    | Refused; the session must have taken place.                                                              |
| Minutes reject with no note                  | Refused; a short reason is required.                                                                     |
| Correct minutes you did not write            | Only the convener, chair or office; a correction is a new version.                                       |
| Public event with an internal audience       | Never appears on `/events`; the public opt-in filters `audience = public`.                               |
| Academic calendar edit/delete                | No action; create a correcting item instead.                                                             |
| Calendar read failure                        | The whole calendar throws a readable “could not be loaded” error; a missing optional table is tolerated. |

There is no freeze window on bookings, meetings or the calendar. Room maintenance is the intended
hold mechanism, but see the limitation below.

## 8. Known limitations and out of scope

- **Completion is manual.** `completeMeeting` and `completeBooking` close a past session, and the
  UI offers the button to the convener/requester and staff; there is no nightly job, so an
  untouched record stays `scheduled`/`confirmed` until someone closes it.
- **No waitlist or auto-release.** A rejected/cancelled booking simply frees the slot.
- **No booking approval by the Chair alone.** The code lets the Chair decide, but the product
  narrative says the office owns hall confirmation; treat the code as current.
- **Invitee removal is final for that person.** A removed guest's RSVP row is deleted with the
  invitation; re-adding them asks again.
- **No RSVP mail or calendar invite attachment.** Invitations are portal links; RSVP is in-app.
- **No recurring meetings or events from the UI.** Meetings are one-off; events have an `rrule`
  column but the event form creates a single occurrence.
- **No room utilisation or attendance analytics.** QR check-in records attendance, but there is no
  report.
- **No calendar feed.** There is no ICS route handler, despite the proxy matcher naming
  `api/ics`; event and meeting mail carries a Google Calendar "add" link built by
  `src/lib/calendar-links.ts`, and the in-app calendar is the only subscription view.
- **No academic-calendar edit/delete.** Only create.
- **Public events are not mailed on publish.** Reach is the public page plus opt-in/invite; only
  cancellation mails registrants.

## 9. Manual acceptance checks

1. **Double booking refused.** As a scholar request the same room/time as an existing confirmed
   booking. The form must name the conflict; the insert must not happen. Try two requests in
   parallel and confirm only one is stored.
2. **Buffer.** Book 10:00–11:00, then attempt 11:05–12:00 in the same room. It must be refused
   with the 15-minute turnaround message. 11:15 must be allowed.
3. **Hours and duration.** Attempt 07:30–09:00 and 20:00–22:00; both refused. Attempt a 13-hour
   booking; refused.
4. **Auto-confirm vs request.** As office create a booking: status Confirmed immediately. As a
   professor create one: status Requested, and the office sees it in the queue. As office confirm
   it; the professor receives the decision mail.
5. **Recurring series.** Create a weekly series of four. One conflicting occurrence must reject
   the whole series (no rows). Confirm the series; cancel one occurrence and confirm all four are
   cancelled.
6. **Outsider ticket.** Invite an external guest from a confirmed booking. The guest mail must
   contain a QR; opening it shows the ticket, and staff POST/check-in marks attendance once.
7. **Meeting reserves the room.** Call a meeting with a room at a free time. A hall booking row
   must appear and a second booking for that slot must fail. Cancel the meeting and confirm the
   hall slot is free again.
8. **Reschedule a meeting.** As the convener edit a scheduled meeting: move it an hour and add an
   invitee. The same hall hold moves, the old window frees, the added person gets an invitation and
   is prompted to reply, and the existing invitee's reply is unchanged. Moving it onto a booked
   slot must fail with a conflict and change nothing.
9. **Complete.** Let a meeting end, then Mark completed: the meeting and its hold read Completed,
   the meeting moves to "Past and closed", and minutes can still be filed. A future meeting must
   refuse completion. Do the same for a past confirmed booking.
10. **RSVP.** As an invitee accept, then decline/tentative. The response must persist. As a
    non-invitee, attempting the action must say you are not on the list. A cancelled meeting must
    refuse RSVP.
11. **Minutes.** Submit minutes as an invitee; the convener gets the mail. As the submitter, the
    approve control must be unavailable. As the convener approve, then repeat with rejection. Fix
    a pending draft as its author (in place) and correct the approved row as the convener (a new
    version naming the old one).
12. **Event visibility.** Create an internal `all` event as a professor: it must be refused for
    centre-wide publishing. As office publish it; it appears in the calendar but not on the public
    `/events/<slug>`. Create a `public` event as office; it must open anonymously and accept an
    opt-in with a QR ticket.
13. **Academic holiday reaches leave.** As office add a holiday covering a Saturday/Sunday
    adjacent to a short Personal leave. Grant the weekend/holiday exemption on that leave and
    confirm the holiday day is excluded from the charge.
14. **Calendar sources.** Open `/calendar` as a scholar with an advisee task due date and an office
    request deadline. Both must appear alongside events and meetings. A colleague's hall booking
    must appear as "Hall booked" with its room and must not show its title; your own booking shows
    its title. An office maintenance block appears as "Hall blocked" with its reason.
