# 05 — Bookings, rooms, meetings, minutes, events, tasks, calendar

- **Repo:** `D:\M.Tech\CQST_Portal`
- **Branch:** `feature/cqst-standalone`
- **Frozen commit:** `8eff7b9` (`feat: notifications, platform console, MTP access, seat-aware admin and docs cleanup`)
- **Mode:** read-only adversarial audit. No files other than this report were changed.
- **Scope:** `src/server/actions/{bookings,meetings,minutes,events,tasks}.ts`,
  `src/components/{bookings,meetings,calendar,tasks}/**`,
  `src/server/queries/calendar.ts`,
  `src/app/(app)/{bookings,meetings,calendar,tasks}/**`,
  migrations `0001, 0010, 0015, 0018, 0020, 0025, 0026, 0027, 0043, 0045`,
  `docs/REQUIREMENTS_CQST_NEXT.md`, `docs/USE_CASES.md`,
  `tests/rls/rls-suite.mjs`, `graphify-out/GRAPH_REPORT.md`.

Line numbers are as of `8eff7b9`.

---

## 0. Verdict

The *safety* half of this domain is genuinely good: the hall has a real
exclusion constraint, every mutation re-checks the session and the role, the
decision and cancellation paths are status-guarded against double-decision,
series writes are a single atomic `INSERT`, IST arithmetic is consistent, and
RLS allow/deny cases exist for bookings, meetings, invitees, minutes, tasks and
public events.

The *lifecycle and operations* half is thin, two user-facing statements in the
code are false, and one silent conversion is wrong. In priority order:

1. A professor is told "Confirm booking / your role books the hall directly"
   but the action and the database create a *request*. (`P1-2`)
2. A professor's meeting room is *always* only a `requested` hold, which the
   office can reject while the meeting keeps claiming the room. (`P1-3`)
3. Task due dates are parsed in the server's timezone, not IST, so a
   `datetime-local` value lands on the wrong instant and can land on the wrong
   calendar day. (`P1-1`)

There is also a whole missing operational layer: the office cannot create a
room, change a turnaround buffer, or block the hall for maintenance through the
UI, even though the policies for all three exist (`§2.1`). Meetings and events
cannot be edited or rescheduled at all; `updateEvent` is unreachable dead code.

Overall domain completeness: **≈62%** (table in `§5`). Implemented paths are
~85% correct; the missing half is reschedule/edit/close, room administration,
and minutes governance.

---

## 1. Bugs by severity

### P1 — wrong data, broken authority, or a false promise to the user

#### P1-1 · Task due dates are interpreted in the server timezone, not IST
`src/server/actions/tasks.ts:72`

```ts
const dueIso = parsed.data.dueAt ? new Date(parsed.data.dueAt).toISOString() : null
```

The form sends a bare `datetime-local` value (`kanban-board.tsx:102`), e.g.
`2026-12-18T20:00`. `Date.parse` resolves a zone-less string against the
*process* timezone. On the deployed container that is UTC, so 20:00 becomes
`2026-12-18T20:00:00Z` = **01:30 IST on 19 Dec**.

**Failure path:** scholar enters "due 20:00 on 18 Dec" → row stores 19 Dec
01:30 IST → `queries/calendar.ts:124-133` buckets the task by `due_at` in IST,
so the task appears on **19 Dec** in the month grid, and `/tasks` renders
"19/12/2026" (`kanban-board.tsx:204`). Every other surface in this domain
converts explicitly with `+05:30` (`bookings/format.ts:112-120`,
`events.ts:115-129`). Tasks are the only exception.

**Fix:** reuse `isoFromLocalInput` from `@/components/bookings/format` (or a
shared `lib/ist.ts`) in `createTaskSchema`/`createWorkspaceTaskAction`, and
reject a `dueAt` whose offset is not `+05:30`. Add a unit test asserting
`20:00` → `14:30Z`.

#### P1-2 · The booking form promises professors an auto-confirmation that does not exist
`src/app/(app)/bookings/new/page.tsx:14`, `:86`, `:405`; `src/components/bookings/copy.ts:10`; `src/server/actions/bookings.ts:42`

```ts
// bookings/new/page.tsx
const AUTO_CONFIRM = ['prof', 'chair', 'office', 'super_admin'] as const
...
const autoConfirm = hasAnyRole(session.roles, AUTO_CONFIRM)
```

```ts
// bookings.ts
const AUTO_CONFIRM: readonly RoleKey[] = ['chair', 'office', 'super_admin']
```

`docs/USE_CASES.md:187-188` is explicit: *"A professor books like any member …
A professor cannot self-confirm to skip approval."* The DB agrees —
`0045_multi_org.sql:1384-1391` only admits `status = 'confirmed'` for
`chair/office/super_admin`.

**Failure path:** a professor opens Book the hall, sees the button
**"Confirm booking"** and the text *"Your role books the hall directly. The room
is held as soon as you submit."* (`booking-form.tsx:405-410`), submits, and gets
a *request* plus an "awaiting a decision" mail. The page also tells them
`BOOKING_COPY.description` (line 10) "Staff book directly". The professor's own
booking then sits in the office queue they were told they would skip.

**Fix:** delete `'prof'` from `bookings/new/page.tsx:14` (single source of truth:
see `§3.1`), and make `copy.ts:10` say "the office and the chair book directly".

#### P1-3 · A professor's meeting room is only a *request*, and the meeting keeps claiming it after rejection
`src/server/actions/meetings.ts:245-281`, `:304-318`; `0045_multi_org.sql:1384-1391`; `src/app/(app)/meetings/[id]/page.tsx:58-66`

`createMeeting` inserts the room hold first with `status: 'confirmed'`
(`meetings.ts:247-259`). The insert policy requires
`app.has_any(['chair','office','super_admin'])` for a confirmed row, and
`prof` is not in that set. So for the most common caller the insert returns
`42501` and the fallback at `:265-281` silently re-inserts the hold as
`status: 'requested'`. The comment at `:245-246` ("staff bookings are confirmed
on creation") is therefore untrue for `prof`.

Two consequences:

1. **Silent approval cycle.** Every professor-called meeting with a room appears
   in the office's "Waiting on you" queue as an ordinary booking request
   (`bookings/page.tsx:69-86`). The meeting itself already shows the room name,
   seats and a scheduled stamp.
2. **Room can be re-sold under a live meeting.** If the office *rejects* that
   hold — or if the requester cancels it via `cancelBooking` — the booking drops
   out of `hall_no_overlap` (`0010:161-166`, partial index on
   `requested, confirmed`). The room is now free, a second booking can be
   confirmed for the same window, and `meetings/[id]/page.tsx:58-66` plus
   `mapping.ts:70-87` still render "Common Hall" for the meeting. Nothing reads
   `meetings.room_booking_id` on the read path.

Also, the pre-flight conflict read at `meetings.ts:194-201` queries
`hall_bookings` through the user client, but the read policy
(`0045:1357-1375`) only lets a caller see their own, their advisees' and
staff-visible bookings. A professor therefore cannot see a student's booking in
the pre-check, gets "free", and then fails at insert with the generic
`23P01` message.

**Fix (three parts):**
1. Add `prof` to the confirmed-insert branch of `hall_bookings_insert` *for the
   meeting path only* is not possible in one policy — instead add
   `app.can_hold_room_for_meeting()` or simply let `createMeeting` write the
   hold as `requested` and make the meeting's room display conditional on the
   linked booking being `confirmed`.
2. Gate the UI: render the room only when the linked hold is confirmed; show
   "Room requested" otherwise.
3. Add a DB trigger on `hall_bookings` that refuses a status change to
   `rejected`/`cancelled` while a `scheduled` meeting references it (see
   `P1-4`), and read conflicts through `hall_booking_directory` like
   `createBooking` does.

#### P1-4 · The office can cancel a booking that a live meeting depends on
`src/server/actions/bookings.ts:592-597`; `meetings.ts:511-520`

`cancelBooking` updates the series without ever looking at
`meetings.room_booking_id`. `hall_bookings_update_meeting`
(`0043:1029-1041`, `0045:1451-1467`) lets the convener cancel the same row.
`cancelMeeting` releases the hold, but nothing reverses the direction.

**Failure path:** office sees "Open quantum systems reading group — Common Hall"
in the booking queue, decides it is a duplicate and cancels it. The meeting
stays `scheduled`, its detail page and the calendar still say Common Hall, and
`respondToMeeting` still accepts RSVPs. The room is now available to anyone.

**Fix:** in `cancelBooking`, after loading the row, select
`id from meetings where room_booking_id = $1 and status = 'scheduled'`; if a row
exists, refuse with "This hold backs a meeting — cancel the meeting instead"
(or cancel both in a single RPC). Enforce the same in a `BEFORE UPDATE` trigger
so the direct-API path cannot bypass it.

---

### P2 — incorrect behaviour on a reachable path

#### P2-1 · Most links on the hall grid lead to `notFound()`
`src/components/bookings/room-day-grid.tsx:180-182`; `src/app/(app)/bookings/[id]/page.tsx:32-40`; `0045_multi_org.sql:1357-1375`

The grid renders **every** booking as a link to `/bookings/<id>`, including
other members' bookings taken from the definer view. The detail page reads
`hall_bookings` through the user client, whose policy only admits
`requested_by`, an advisor, or office/chair. For a scholar opening the hall
calendar, almost every block is a dead link (404).

**Fix:** in the grid, render a block as a link only when
`viewer may read the record`; otherwise render a plain `div` (title + time). Pass a
`canOpen: boolean` per row from `bookings/page.tsx`, computed from a narrow
`select id from hall_bookings where id in (...)` read — the rows the caller is
allowed to read come back, the rest do not.

#### P2-2 · `hall_booking_directory` re-exposes every booking title, including rejected and cancelled records
`0045_multi_org.sql:2557-2571` (originally `0043:605-620`)

The view is `security_invoker = false`, granted to `authenticated`, and filters
only on org membership. It returns `title`, `requested_by`, `status` and the
window for **all** rows — `rejected`, `cancelled`, `completed` included. 0043's
comment ("only the non-sensitive columns … so every member can still see
whether a room is free") is not achieved: the title is the record detail, and
`ref` is included too.

**Failure path:** any active member can POST to
`/rest/v1/hall_booking_directory?select=title,requested_by,status` and read
"PhD defence — Rohan Iyer", "Meeting with the Dean", and every withdrawn
request of the year. `hall_bookings_read` deliberately hid that; the view
undoes it.

**Fix:** restrict the view to live statuses
(`status in ('requested','confirmed')`), drop `ref`, and mask `title`:
`case when b.requested_by = auth.uid() or app.is_org_office(b.org_id) or app.is_org_chair(b.org_id) then b.title else 'Booked' end`.
The grid only needs a label for the caller's own bookings anyway.

#### P2-3 · Unpublished draft events appear on `/calendar` as if they were live
`src/server/queries/calendar.ts:88-96`

The events query is `.neq('status', 'cancelled')`. RLS admits drafts to the
creator and to office/chair (`app.can_view_event`, `0015:329-346`), so an
office user's month view is full of other people's drafts with the same
styling, no "Draft" tag and a link to a page whose status stamp reads "Draft"
(`calendar/[slug]/page.tsx:109`).

**Fix:** `in('status', ['published'])` for the aggregate, plus a second query
`eq('created_by', viewerId).eq('status','draft')` mapped with a new
`source: 'event-draft'` (or a `draft` flag on `CalendarItem`) so the grid can
render it dashed and labelled.

#### P2-4 · Publishing a role-targeted draft mails nobody
`src/server/actions/events.ts:607-618`, `:284-296`

`notifyEventPublished` resolves recipients from the **form preset**. `createEvent`
passes the preset; `updateEvent` passes it when it promotes a draft; the
detail-page `<form action={publishEvent}>` passes `preset: null`. With
`preset === null` and `audience === 'role'`, none of the branches at
`:288-295` match, `recipients` stays `[]`, and `sendPortalEmail` is called with
an empty list. The file's own comment acknowledges it ("an unresolvable audience
sends nothing").

`events.audience` stores only the coarse column (`role`), so the exact role is
lost — there is no `announcement_targets` equivalent for events.

**Failure path:** a professor saves a "PhD scholars" event as a draft, clicks
Publish on the detail page, and no PhD scholar is notified; only the calendar
row appears.

**Fix:** add `events.audience_role text` (or `audience_presets text[]`) in a new
migration, write the preset on create/update, and have `publishEvent` read it.
Until then, make the detail-page publish emit a "nobody was notified" warning
and require the office to publish role-targeted events.

#### P2-5 · Events cannot be edited at all; `updateEvent` is dead code
`src/server/actions/events.ts:475-562` — no importer anywhere in `src/`.

There is no `/calendar/[slug]/edit` route and the manage card
(`calendar/[slug]/page.tsx:231-274`) offers only Publish and Cancel. A typo in a
title, a moved venue or a changed join link can only be fixed by cancelling and
recreating the event — which mails every registrant a cancellation.

**Fix:** wire `updateEvent` into an edit page, and in the same change add the
missing registrant notification (see `P2-6`). If editing is out of scope for
this cycle, delete the action so it does not look supported.

#### P2-6 · Changing a published event notifies nobody
`src/server/actions/events.ts:522-561`

`updateEvent` writes the new time/venue/link and, unless the event is being
promoted from draft, sends nothing. `cancelEvent` carefully pages every
registration (`:336-349` — good), so the omission is asymmetric: a cancelled
event reaches people, a *moved* event does not. Registrants turn up at the old
room.

**Fix:** when a published event's `starts_at`, `ends_at`, `location` or
`join_url` changes, reuse the `notifyEventCancelled` pagination to send an
"updated" mail with a diff of the changed fields.

#### P2-7 · Minutes submitted by the conductor can never be approved, and nobody is told
`src/server/actions/minutes.ts:106`, `:161-166`, `:195-211`

`submitMinutesAction` only notifies the conductor when
`conductorId !== session.id` (`:106`). `decideMinutesAction` refuses
self-approval (`:161-166`) and only accepts the conductor or
`chair/super_admin` (`:168-193`).

**Failure path:** a professor calls a meeting, writes the minutes, submits —
`submit` returns `ok`, no mail is sent. The panel says "Minutes submitted for
conductor approval" (`minutes-panel.tsx:57`). The only approver is a chair or
super-admin, neither of whom received anything. The row sits in
`pending_approval` indefinitely; because `meeting_minutes_select` only exposes
pending rows to participants and staff (`0043:563-588`), nobody trips over it.

**Fix:** when the submitter *is* the conductor, notify the chair (and the office,
if office may approve — see `§2.6`) instead of the conductor. Add a
`§3.3`-style "nobody can approve" guard in the action so it fails loudly rather
than returning `ok`.

#### P2-8 · Minutes can be filed for a cancelled or not-yet-held meeting, and approval silently makes them org-wide
`src/server/actions/minutes.ts:48-60`; `0025:406-445`; `0043:563-588`; `minutes-panel.tsx:76-81`

The insert policy checks participation and `status = 'pending_approval'`, never
the meeting's status or time. `submitMinutesAction` does not check either. So
minutes may be submitted for a `cancelled` meeting, or weeks before it happens.

Separately, the select policy flips from "participants + staff" to
`status = 'approved'` ⇒ **portal-wide**. Approval is irreversible
(`mom.status !== 'pending_approval'` gate) and there is no way to un-approve.
The panel copy ("approves them for tracking") does not say the audience changes.

**Failure path:** a 3-person DC meeting records "X's progress unsatisfactory;
stipend withheld". The conductor approves. Every member of the centre — including
X's peers and juniors — can now read it from the meeting page and, via API, from
`/rest/v1/meeting_minutes`.

**Fix:** (a) require `meetings.status = 'scheduled'` and `ends_at < now()` in the
insert policy and action; (b) either scope approved minutes to the same audience
as the meeting plus staff, or make "publish to the centre" an explicit second
step with its own confirmation text; (c) add an `unapprove` (chair-only) path
with an audit row.

#### P2-9 · Cancelling a meeting can leak the room hold without anyone noticing
`src/server/actions/meetings.ts:511-520`

```ts
if (bookingError) {
  console.error('cancelMeeting booking release failed', bookingError.message)
}
```

The action returns `{ ok: true }` regardless. If the release fails (RLS drift,
transient error, or the hold was already `completed` — not in the `.in(...)`
list), the room stays blocked forever with a title like "Open quantum systems
reading group", and the office has no signal. `revalidatePath` then paints a
cancelled meeting with a still-blocked hall.

**Fix:** do the two updates in one `security definer` RPC
(`app.cancel_meeting(p_id)`) so they commit or roll back together, and return
`ok: false` if the release did not affect a row.

#### P2-10 · `createMeeting` is not transactional and leaks a hold on a crash
`src/server/actions/meetings.ts:247-355`

Three sequential writes (hold → meeting → invitees) with hand-written
compensation. The compensation only runs when a *later statement returns an
error*. A request timeout, a process restart, or a client disconnect between
`:261` and `:318` leaves a confirmed/requested hold with no meeting. The hall is
blocked until someone cancels it manually.

**Fix:** one `app.create_meeting(payload jsonb)` definer function with the
invitee array, returning the meeting id. Same for `createBooking`'s series +
notification gap if audit rows are added later.

#### P2-11 · `/tasks` shows every member's personal task to office and chair
`src/app/(app)/tasks/page.tsx:17-21`; `0026:87-124`, operative policy `0045:1533-1572`

The page selects `workspace_tasks` with no filter (`.limit(200)`), and the select
policy grants `app.has_any(['office','chair','super_admin'])` every row —
including someone's private `todo` with `description` and
`submission_note`/`submission_url`. The calendar deliberately does *not* do this
(`mapping.ts:154-171` documents "another person's private todo must never
appear"), so the two surfaces disagree about the same data.

**Failure path:** a scholar types "Draft email to supervisor about mental health
leave" into a personal task; the office sees it on `/tasks`. No audit row is
written for the read, and `REQUIREMENTS §9` requires staff views of another
person's data to be access-controlled and audited.

**Fix:** filter the page to
`created_by = auth.uid() or assigned_to = auth.uid() or group/project membership`
(mirror `taskSourceFor`), or add an explicit "All tasks" tab for staff that
writes a `read_audit` row and is not the default. Then tighten the policy to the
same predicate.

#### P2-12 · Raw Postgres errors are returned to the browser
`src/server/actions/tasks.ts:93`, `:187`; `src/server/actions/minutes.ts:65`; `src/server/actions/events.ts:465`, `:540`; `src/server/actions/academic-calendar.ts:68`

`{ ok: false, message: error?.message ?? … }` leaks the policy name and the
constraint to the user. The reachable case is concrete: `tasks/page.tsx:22-27`
lists **all** `prof_groups` and `projects` for every staff member, including a
professor; a professor picks another professor's group and submits →
`workspace_tasks_insert` has no bypass for `prof` (`0043:428-469`, `0045:1575-1617`)
→ the UI shows
`new row violates row-level security policy for table "workspace_tasks"`.

**Fix:** map known SQLSTATEs (`42501`, `23P01`, `23514`) to sentences in one
helper (the bookings file already does this well, `bookings.ts:317-333`) and
log the raw text. Also narrow the dropdowns to groups the caller may target.

---

### P3 — correctness/UX defects with limited blast radius

#### P3-1 · A plain invitee sees a one-person invitee list and wrong RSVP counts
`src/app/(app)/meetings/[id]/page.tsx:68-93`; `0027:228-234`

`meeting_invitees_read` allows `user_id = auth.uid() or app.can_manage_meeting(...)`.
An invitee therefore reads only their own row. The page renders
"Invitees · 1 person", `0 accepted / 0 tentative / 0 declined` and a single name
for everyone who is not the convener or staff. The meeting detail is the only
place a participant checks who else is coming.

**Fix:** widen the policy to `app.can_view_meeting(meeting_id)` (the meeting is
already visible to them) and keep the response *counts* manager-only if that is
the privacy intent. At minimum, hide the counts and the list when
`invitees.length === 1 && myInvite !== null`.

#### P3-2 · The "adjacent booking released" mail ignores the room's real buffer
`src/server/actions/bookings.ts:654-664`

The query hardcodes ±120 minutes:

```ts
.lt('starts_at', bufferIso(booking.ends_at, 120))
.gt('ends_at', bufferIso(booking.starts_at, -120))
```

The actual turnaround is `rooms.buffer_minutes` (15 and 10 in the seed). A
booking four hours away gets the same "the room may now be free for your
adjacent booking" mail, and a booking exactly one buffer away is indistinguishable
from one two hours away. `booking.room_id` is loaded but the room's buffer is
never read.

**Fix:** load `rooms.buffer_minutes` (already in scope in `createBooking`; add it
here) and use it plus a small tolerance. Better: compare the gap and only mail
when the removed window actually touches the buffer.

#### P3-3 · "Awaiting you" counts series occurrences, not requests
`src/app/(app)/bookings/page.tsx:69-101`

`pendingCountQuery` counts rows with `status='requested'`. A 4-occurrence weekly
series by one scholar contributes 4 to the badge and 4 rows to the list (each
linking to a different occurrence of the same intent). The page copy says
"A recurring series is decided as a whole" (`bookings/[id]/page.tsx:210-213`).

**Fix:** add `.is('parent_booking_id', null)` to both pending queries and show
"×4" from `recurrence_count`.

#### P3-4 · `/calendar/academic` ignores group/role targeting that the calendar enforces
`src/app/(app)/calendar/academic/page.tsx:16-25` vs `src/components/calendar/mapping.ts:94-103`

`isAcademicItemVisibleTo` correctly hides a group-targeted deadline from
non-members on `/calendar`, but the academic page selects all 200 rows with no
filter and renders them to everyone. The two views disagree about the same rows,
and the page collects `groups` (`:22-24`) only to feed the create form.

**Fix:** apply the same `target_group_id`/`target_roles` predicate in the page
(reuse the helper), and show the group name in the list for staff.

#### P3-5 · Silent truncation in the calendar aggregate and the academic mailer
`src/server/queries/calendar.ts:96` (events `.limit(500)`), `:104` (meetings 300),
`:114` (academic 300), `:122` (office 300), `:133` (tasks 400);
`src/server/actions/academic-calendar.ts:117` (`.limit(300)` for "all active")

A busy conference month silently loses rows with no "showing first N" notice.
The academic mailer silently misses every active profile past 300 — the
booking/event code already paginates correctly (`events.ts:339-349`), so this is
an inconsistency, not a platform limit.

**Fix:** page the mailer (500-row loop, as in `notifyEventCancelled`); for the
calendar, either raise the cap with a partial index (see `§4`) or surface
`truncated: true` and render "showing the first N".

#### P3-6 · `completed` is a dead status on bookings and meetings
`0010:145-146`, `:205-206`; `src/server/actions/meetings.ts:437-439`; `src/components/bookings/status.ts:16`

No code path anywhere sets `hall_bookings.status='completed'` or
`meetings.status='completed'` (grep of `src/server` finds only reads/guards).
Consequences: past meetings stay `scheduled` forever, so
`meetings/page.tsx:130-132` "Past and closed" contains nothing actually closed;
`respondToMeeting`'s "already taken place" branch (`:437-439`) is unreachable;
the hall has no no-show or attendance record beyond the outsider QR.

**Fix:** add an explicit close-out: a nightly job (or a "Mark complete" action
for the convener/office) that flips meetings whose `ends_at < now()` to
`completed`, and bookings whose window has passed to `completed`. Then remove
`completed` from `OCCUPYING_STATUSES` (`booking-policy.ts:36-40`) or keep it —
but make the two agree with the constraint (`0010:166` excludes `completed`).

#### P3-7 · Latent UTC formatting inside the booking policy
`src/server/services/booking-policy.ts:221-230`

`describe()` formats conflict times with `getUTCHours()`. It is currently
unreachable in the UI because every caller routes overlap/buffer through
`describeConflict` in `components/bookings/policy.ts:32-47` (which uses
`bookingTime`), but the raw `conflict.message` is rendered by
`meetings.ts:239` for every non-overlap kind and would be rendered for overlap
if that wrapper were ever bypassed.

**Fix:** format with `Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata' })`
in `describe()`, so the module is safe on its own.

#### P3-8 · Rejecting minutes needs no reason
`src/server/actions/minutes.ts:28-32`, `:195-203`; `minutes-panel.tsx:151-153`

Bookings require a note ≥ 5 chars to reject (`bookings.ts:425-430`); minutes
accept `note` as optional and the panel's Reject button sends none. The submitter
receives "Your minutes were rejected by the session conductor." with no
explanation and no way to correct.

**Fix:** apply the bookings rule (note required on reject, shown in the mail and
in the panel).

#### P3-9 · Rooms, meetings, invitees, minutes and events are outside the org plane
`0045_multi_org.sql:550-569`

`org_id` is backfilled for `hall_bookings`, `workspace_tasks`,
`academic_calendar_items` (via 0044) etc., but **not** for `rooms`,
`room_blocks`, `meetings`, `meeting_invitees`, `meeting_minutes`, `events`,
`event_registrations`. Their policies still use the global
`app.has_any(['office','chair','super_admin'])`, which is role-global, not
org-scoped.

**Failure path (latent, second org):** an office holder in org A reads every
meeting and event in org B (`0027:167-189`, `0015:329-346`) and can cancel them
(`meetings.ts:486`, `events.ts:644`). One org's office can also edit the other's
`rooms` (`0015:2074-2078`) and therefore its booking grid.

**Fix:** add `org_id` to those tables in the next migration, backfill to CQST,
and swap `has_any` for `is_org_office`/`is_org_chair` in the read/manage
policies — exactly the pattern 0045 already applied to `hall_bookings`.

#### P3-10 · QR check-in has no time window, no status gate, and `prof` can scan any ticket
`src/app/api/checkin/route.ts:11-17`, `:123-150`

`POST` accepts any 32-hex token, for any booking status and any date. A guest
ticket for a cancelled booking, or for last month, still marks attendance.
`STAFF_ROLES` includes `prof`, so any professor can check in any booking's
guests. The HTML ticket's `<form method="POST">` has no CSRF token (mitigated by
`form-action 'self'` and a Next.js origin check upstream — worth confirming).

**Fix:** join the booking/event and require a live status and
`now() between starts_at - 2h and ends_at + 2h`; drop `prof` from
`STAFF_ROLES` or scope it to bookings they requested.

#### P3-11 · A task can be both a group task and a project task
`src/server/actions/tasks.ts:20-34`, `:84-86`

`groupId` and `projectId` are independent optionals; nothing rejects both. The
calendar's `taskSourceFor` (`mapping.ts:163-171`) resolves it as `'group'`, so
the project half is invisible on the timeline, and creation mails both audiences.
A task also cannot be moved between them later (no edit action).

**Fix:** `.refine(v => !(v.groupId && v.projectId))`, or a precedence rule with
UI copy that matches.

#### P3-12 · Decision mail for a recurring series describes only the first occurrence
`src/server/actions/bookings.ts:515-539`

`createBooking` correctly appends "The series has N occurrences …"
(`:349-352`); `decideBooking` and `cancelBooking` do not, even though both
operate on the whole series (`:479-490`, `:591-597`). The requester receives
"was confirmed for Friday 18 December" for a 12-week series.

**Fix:** select `recurrence_count, recurrence_rule, parent_booking_id` in
`decideBooking`'s row and reuse the same `seriesNote` builder.

---

## 2. Must-have gaps

Ordered by domain impact. Each is a *missing* capability, not a defect.

### 2.1 The office cannot administer rooms or maintenance holds
`rooms_write` and `room_blocks_write` exist (`0015:2074-2078`, `0015:2085-2089`) but
**no action or page writes either table** (grep of `src/` finds reads only:
`bookings/page.tsx:107`, `bookings/new/page.tsx:38`, `meetings.ts:180`,
`queries/calendar.ts:105`). There is no way to:

- add a third room, rename one, set capacity, change `buffer_minutes` (fixed at
  15/10 by the seed in `0010:114-116`),
- deactivate a room for a renovation,
- block the hall for maintenance or an institute event.

`bookings/page.tsx:276-281` tells the user "Ask the office to activate the hall
or the seminar room" — the office has no control with which to do it. Today the
only way is hand-written SQL. This is the largest hole in the booking domain.

**Needed:** `/admin/rooms` (office/chair) with create/edit/deactivate and a
block form that writes `room_blocks`; reuse `evaluateSlot` to warn when the
block lands on live bookings before letting the trigger reject it.

### 2.2 Meetings cannot be rescheduled or have their guest list changed
`src/server/actions/meetings.ts` exports only `createMeeting`,
`respondToMeeting`, `cancelMeeting`. A wrong time, a wrong room, one missing
invitee, or a new agenda means cancel + recreate, which mails "Meeting
cancelled" and loses the RSVPs. There is also no "add invitee to an existing
meeting" path, so a late joiner must be told verbally and can never RSVP.

**Needed:** `updateMeeting` (convener/office) that re-runs the room check,
moves the linked hold, mails only the diff, and preserves RSVPs for unchanged
invitees; plus `addInvitee`/`removeInvitee`.

### 2.3 No event edit surface (`P2-5`)
90 lines of `updateEvent` with no caller; the only correction path destroys the
event.

### 2.4 A requester cannot cancel their own confirmed booking
`bookings.ts:577-583`, `bookings/[id]/page.tsx:82-85`

Only `requested` rows may be cancelled by the requester; once the office (or the
guide) confirms, the scholar must ask the office to release their own slot. For
a weekly series that is a recurring support burden.

**Needed:** a policy decision, then either allow the requester to cancel a
`confirmed` booking up to N hours before (with a note), or state the rule in the
UI. Today the page simply hides the button with no explanation
(`bookings/[id]/page.tsx:230-236` only explains the pending case).

### 2.5 Hall bookings and maintenance blocks are absent from the unified calendar
`src/server/queries/calendar.ts:63-148`; `src/components/calendar/types.ts:11-18`

`REQUIREMENTS §8` asks for "one calendar for everything" and "no second
competing calendar". `/calendar` aggregates events, meetings, academic items,
office requests, tasks and cycle deadlines — but not `hall_bookings` or
`room_blocks`. The hall has its own day grid at `/bookings`. Someone planning a
seminar must check two screens to discover the hall is busy, and the calendar's
"one view of centre life" copy (`calendar/copy.ts:12`) is inaccurate.

**Needed:** a `booking` source (or fold it into `meeting`) that shows confirmed
bookings on the timeline, marked with the room, using the directory view for
conflict-safe reads. `room_blocks` should appear as a distinct "Hall blocked"
source.

### 2.6 Minutes governance
Beyond `P2-7`/`P2-8`:

- **No one-minutes-per-session invariant.** `meeting_minutes` has no unique
  constraint on `meeting_id`/`event_id` (`0025:376-391`), and every submit
  creates a new row. A meeting can accumulate three competing "minutes", one
  approved and two pending, all rendered by
  `minutes-panel.tsx:117-157` with no ordering by authority.
- **No edit/diff.** The submitter cannot correct a typo while pending (the
  policy allows it, `0025:447-482`, but there is no action).
- **The office cannot approve**, although requirements give the office records
  (`REQUIREMENTS §5`), and approval is currently chair/super-admin only.
- **Action items are free text.** "Action items & owners" is one textarea; no
  owner, due date or link to `workspace_tasks`, so MoM follow-up is manual.

### 2.7 Task lifecycle is create-and-status only
- No edit of title/description/due/priority/assignee after creation.
- No delete or archive; `workspace_tasks` grants `delete` to authenticated
  (`0026:84`) but no delete policy exists, so a mis-created task is permanent.
- The Kanban has no group/project/person filter (`kanban-board.tsx:176-266`), so
  every task the caller can see is one merged board — the page's own
  description promises a board "for professors, research groups, projects".
- No `completed_at`, so "when was this done" is unanswerable.

### 2.8 No per-occurrence series operations
A series is created, decided and cancelled as one unit (`bookings.ts:210-249`,
`:479-490`, `:591-597`). There is no "cancel this occurrence only", no "this and
following", no exception day, and no end-date rule (only a count ≤ 26, so
"every Monday until the end of term" cannot be expressed). `recurrence_count` is
capped at 26 (`0025:124`), which silently truncates a year-long weekly series
unless the user knows to create two.

### 2.9 Derived-but-unstored availability
There is no "who is free when" view across people; meetings only check rooms.
For a centre with 40+ members this is the second most requested calendar
feature after the merged one.

---

## 3. Improvements — design and consistency

### 3.1 One authority module for the role sets (root cause of `P1-2`)
The same role arrays are re-declared at least ten times:

| Set | Locations |
|---|---|
| `AUTO_CONFIRM` | `bookings.ts:42`, `bookings/new/page.tsx:14` — **already divergent** |
| `DECIDERS` | `bookings.ts:43`, `bookings/page.tsx:26`, `bookings/[id]/page.tsx:19` |
| `ADVISORY` | `bookings.ts:45`, `bookings/page.tsx:27`, `bookings/[id]/page.tsx:20` |
| `CALLERS` | `meetings.ts:27`, `meetings/page.tsx:28` |
| `CREATORS` | `events.ts:38`, `calendar/page.tsx:36`, `calendar/new/page.tsx:12`, `calendar/new/event/page.tsx:11` |
| `OVERSEERS` | `events.ts:41`, `calendar/[slug]/page.tsx:19` |
| `STAFF` | `meetings/[id]/page.tsx:25`, `checkin/route.ts:11-17` |
| inline arrays | `minutes.ts:168`, `tasks.ts:59`, `tasks.ts:167`, `academic-calendar.ts:39`, `tasks/page.tsx:13` |

This is exactly how `P1-2` happened, and `checkin/route.ts` already disagrees
with everything else (it includes `prof` and `resources_manager`). Export typed
sets from `src/lib/authority.ts` (or extend `lib/rbac.ts`) and import them
everywhere, with a unit test asserting each set equals the corresponding policy's
role list.

### 3.2 Audit columns for the transitions that matter
`hall_bookings` records `decided_by/decided_at/decision_note` but not
`cancelled_by/cancelled_at`; `meetings` records nothing about cancellation or
completion; `workspace_tasks` has `submitted_at` but no `completed_at` or
`updated_by`. The detail pages therefore cannot answer "who cancelled this and
when", which `REQUIREMENTS §9` implies should be auditable.

### 3.3 Fail loudly when nobody can approve
`minutes.ts` and `bookings.ts` both return `ok: true` when the notification
audience resolves to zero recipients. Make `sendPortalEmail` (or a thin wrapper)
return `{ sent: 0 }` and log a warning with the entity id, so a misconfigured
decision path is visible in operations instead of silent.

### 3.4 Booking detail should name the meeting it backs
Add `meetings!room_booking_id(...)` (or one narrow query) to
`bookings/[id]/page.tsx` and render "This hold is the room for *meeting title*",
with a link. Symmetrically, show the hold's status on the meeting page when it
is not `confirmed` (`P1-3`). This single cross-link removes the failure mode
where two records silently disagree.

### 3.5 Meeting creation should default the room hold by policy, not by fallback
Replace the `42501` retry (`meetings.ts:265-281`) with an explicit
`canConfirmRoomHold = hasAnyRole(roles, ['office','chair','super_admin'])` and a
single insert using that status, plus copy that explains the difference. The
current pattern treats a permission error as a normal branch, which hides drift.

### 3.6 Pre-check parity with the write path
`createBooking` reads conflicts from `hall_booking_directory`
(`bookings.ts:174-188`); `createMeeting` reads from `hall_bookings`
(`meetings.ts:194-208`) and therefore cannot see other members' rows. Put the
conflict read in one helper that uses the directory view for both, so the
pre-flight message and the insert error agree.

---

## 4. Optimizations

1. **Missing index for the calendar's meeting query.**
   `queries/calendar.ts:97-104` filters `status = 'scheduled'` and a range on
   `starts_at`. Only `meetings_room_idx (room_id, starts_at)` exists
   (`0043:1059-1060`). Add
   `create index meetings_sched_start_idx on meetings (starts_at) where status = 'scheduled';`
2. **The events index is unusable for the aggregate.**
   `events_starts_idx` is partial on `status = 'published'` (`0001:552`) but the
   calendar queries `status <> 'cancelled'`, which cannot use it. Changing the
   query (`P2-3`) to `status = 'published'` makes the existing index usable — one
   line each way.
3. **`workspace_tasks` calendar scan.** Add
   `index on workspace_tasks (due_at) where status <> 'done'` and
   `index on workspace_tasks (assigned_to, status)`. `/tasks` orders by
   `created_at desc` with no index at all.
4. **Definer view cost.** `hall_booking_directory` calls `app.is_org_member(b.org_id)`
   per row (`0045:2570`). `bookings/new/page.tsx:43-47` pulls ~90 days of both
   rooms through it, and every row runs a nested membership lookup. Replace the
   predicate with a direct join/exists against `org_memberships` (or an
   `org_id = any(app.my_org_ids())` test) so the planner can use
   `hall_bookings_org_id_idx`.
5. **`/bookings` does five round trips** for one screen
   (`bookings/page.tsx:69-132`): pending list + pending count + rooms + bookings
   + blocks + directory names. The count can come from the same query with
   `{ count: 'exact' }`, and rooms can be cached per request. On a day view the
   whole payload could be one view row set.
6. **`cancelBooking`'s recipient fan-out is one query per person**
   (`bookings.ts:674-677`): `Promise.all(ids.map(profileRecipient))` runs the
   lookups in parallel but each is a separate round trip; `profileRecipients(ids)`
   already exists and is used elsewhere (`meetings.ts:536`).
7. **`WeekGrid` re-lays-out lanes seven times.** `positionItems(timed, day)` is
   called per day (`week-grid.tsx:241`) over the *whole* timed list and each call
   clamps to that day. Hoist the clamping/lane pass into one O(n log n) pass
   keyed by day.
8. **`loadCalendarItems` fetches all `prof_groups` (200) and `rooms`** on every
   calendar render to build two name maps (`queries/calendar.ts:86`, `:105`).
   Both are small but static; cache them per request or fold the name into the
   task/meeting query with an embedded resource.
9. **`meetings/new` loads the whole directory with a 500 cap**
   (`meetings/new/page.tsx:21-25`), then the form filters client-side. For a
   larger org, switch to a server-side search action; the current 500 cap
   silently makes some colleagues uninvitable.

---

## 5. Domain completeness

Weighted by how much of the expected surface is implemented *and* correct.
"Weighted" is my judgement of operational importance, stated so it can be
argued with.

| Sub-domain | Weight | Score | Basis |
|---|---:|---:|---|
| Room inventory & maintenance | 8% | 30 | No UI to create/edit/deactivate a room or write `room_blocks`; buffer fixed by seed. |
| Booking request → decision → cancel | 18% | 78 | Correct and race-safe; requester cannot cancel a confirmed booking; no reschedule; no on-behalf booking. |
| Recurrence / series | 8% | 65 | Atomic create/decide/cancel, correct IST month clamping; no per-occurrence ops, no end-date, cap 26. |
| Conflict & buffer integrity | 12% | 72 | Real exclusion constraint + two-way triggers; buffer only advisory and racy; `completed` not in the constraint. |
| Outsider invites / QR | 7% | 60 | Issue, mail, idempotent check-in; no revoke/resend, no time or status window, `prof` can scan any ticket. |
| Meetings lifecycle | 15% | 60 | Call/invite/RSVP/cancel work; no edit/reschedule/invitee change; room hold only requested for prof; no completion. |
| Minutes | 12% | 50 | Submit/decide works; self-approval dead-end, no status gate, approval is irreversible and org-wide, no versioning, service-role bypass. |
| Events | 10% | 65 | Create/publish/cancel + paginated cancel mail; no edit (dead action), no update mail, role-targeted draft mails nobody. |
| Tasks | 10% | 55 | Create + status/submission works; timezone bug, no edit/delete/archive, no board scoping, personal tasks exposed to office. |
| Unified calendar | (included above) | — | Aggregation and IST bucketing are excellent, but bookings are missing and drafts leak. |

**Weighted total ≈ 62%.**

Read it as two numbers: *correctness of what exists* is high (~85% — I found no
way to double-book a room, approve without authority, or corrupt a series), while
*completeness of the domain* is the weak half (~45% — no room admin, no
reschedule, no event edit, no minutes governance).

---

## 6. Graph insight

From `graphify-out/GRAPH_REPORT.md` (3,834 nodes / 12,782 edges, 153 communities):

- **God nodes are the request plumbing, not the domain.**
  `createClient()` 281 edges, `createAdminClient()` 210, `requirePageAccess()`
  180, `getSession` 138, `hasAnyRole()` 117. The four booking/calendar
  abstractions are not even in the top ten. Consequence: the domain's real
  coupling is "every screen talks to Supabase directly", which is why the same
  query and the same role list are re-written per surface and drift (`P1-2`,
  `P2-11`, `P3-4`). The graph is telling you to extract a
  `src/server/queries/{bookings,meetings,tasks}.ts` layer the way leave/claims
  already have `src/components/leave/data.ts`.

- **Community 0 is the calendar cluster and is nearly disconnected internally**
  (cohesion 0.05, 102 nodes, `CalendarPage`, `resolveView`, `shiftMonth`, …).
  The aggregate is assembled from 14 unrelated queries in one function
  (`queries/calendar.ts:63-148`); the graph sees the page and its formatters but
  few edges *between* sources, because nothing models a source. That is exactly
  where the missing booking source (`§2.5`) belongs — adding a `CalendarSource`
  variant is a low-friction extension, and the graph confirms no hidden coupling
  blocks it.

- **Community 9 is "server pages that read and authorise" and Community 10 is
  "client mutation surfaces"**, and the role constants (`DECIDERS`, `ADVISORY`,
  `CREATORS`) appear as *separate* nodes in both. They have no shared parent, so
  the graph cannot flag the divergence — but `AUTO_CONFIRM` already exists twice
  with different contents (`bookings.ts:42` vs `bookings/new/page.tsx:14`).
  This is the structural signature of `P1-2`: duplicated literals, no common
  node.

- **The meeting↔booking link has no structural presence.** There is no
  application-level node for `room_booking_id`; the only edges are three SQL
  reads inside `meetings.ts`. The graph therefore cannot answer "what breaks if
  a booking is cancelled?", which is precisely the invariant `P1-4` is missing.
  Adding a service function `releaseMeetingHold(meetingId)` (or an RPC) creates
  the node and makes the relationship testable.

- **`expandRecurrence` is linked only from its unit test** ("Surprising
  Connections": `tests/unit/booking-recurrence.test.ts → recurrence.ts`). The
  server import at `bookings.ts:10` did not register as an edge, and the form
  import at `booking-form.tsx:26` did not either. Practically: the series shape
  is decided in one pure function that only tests exercise, while the database
  knows nothing about series — consistent with `§2.8`, where every series
  operation is all-or-nothing.

- **`createAdminClient()` spanning 50 communities** is the graph's way of saying
  the service role is everywhere. In this domain it is used in
  `minutes.ts:146` to decide minutes, bypassing RLS entirely. If the graph were
  used as a review gate, any `createAdminClient` edge into a decision path
  should be reviewed by default.

---

## 7. Test coverage notes (for the fix work)

`tests/rls/rls-suite.mjs` already covers: chair/office deciding a booking
(`:887-934`), booking-over-block rejection (`:923-933`), meeting read scoping and
RSVP gating (`:936-983`), booking invites and QR issuance (`:1321-1350`), minutes
submit/outsider-deny/convener-approve (`:1352-1396`), group-task visibility
(`:1171-1194`).

Missing cases that would have caught this audit's findings:

- a `prof` may **not** insert or update a booking to `confirmed` (would pin
  `P1-2`);
- block-over-booking rejection (only the reverse exists) — `P2-8`;
- a professor creating a meeting with a room → hold is `requested`
  (`P1-3`);
- cancelling a booking referenced by a scheduled meeting is refused (`P1-4`);
- minutes submitted by the conductor cannot be approved by the conductor **and**
  a chair is notified (`P2-7`);
- minutes insert for a cancelled meeting is denied (`P2-8`);
- `hall_booking_directory` does not return another member's `title`/
  `ref`/non-live status (`P2-2`);
- a draft event is not returned by the calendar aggregate for a non-owner
  (`P2-3`);
- a task created with `dueAt = 20:00` stores `14:30Z` (`P1-1`, unit test).

Per `AGENTS.md`, each migration change above needs both the allow and the deny
case before it ships.

---

## 8. Files read for this audit

Actions: `bookings.ts`, `meetings.ts`, `minutes.ts`, `events.ts`, `tasks.ts`,
`academic-calendar.ts`. Services: `booking-policy.ts`. Queries:
`queries/calendar.ts`.

Components: `bookings/{booking-form,room-day-grid,decision-panel,cancel-button,
outsider-invite-panel,policy,recurrence,format,status,copy}`,
`meetings/{meeting-form,minutes-panel,rsvp-buttons,cancel-button,format,status}`,
`calendar/{page,new,new/event,academic,[slug]}` via app routes plus
`{mapping,aggregate,types,sources,format,copy,month-grid,week-grid,agenda-list,
academic-calendar-form}`, `tasks/{page,kanban-board}`.

Migrations: `0001_schema.sql` (events/tasks indexes), `0010_leave_flow_rooms_meetings.sql`,
`0015_rbac_and_ordinance_alignment.sql` (room block guard, event policies),
`0018`, `0020`, `0025` (recurrence, invites, minutes, event registrations),
`0026` (academic items, workspace tasks, task select policy), `0027` (meeting
visibility helpers, invitee policies), `0043` (minutes/booking scoping, task
guards, block guard, meeting→booking link), `0045` (org plane, org-scoped booking
policies, definer views).

Docs: `REQUIREMENTS_CQST_NEXT.md`, `USE_CASES.md`, `AGENTS.md`.
Tests: `tests/rls/rls-suite.mjs`. Graph: `graphify-out/GRAPH_REPORT.md`.
