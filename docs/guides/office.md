# Office staff guide

## Who this is for

You are the centre office. You run the portal's administration: accounts for everyone below super administrator, the chair transfer, hall bookings, bills, records and notices. You are the first person a scholar, a professor or the chair contacts when something about an account is wrong.

You are trusted with personal data and with the audit trail. Every action you take is recorded with your name, the target, the before and after state, and the reason you give. Write reasons for the person who will read the log in two years, not for yourself today.

## Your first 10 minutes

1. **Open Dashboard.** Confirm the centre figures load and that your notifications prompt appears.
2. **Open Administration.** Walk the sections you own: Users, Roles, Password reset, Leave policy (read-only for you), Rooms, Email (triage queue), Audit.
3. **Open Administration → Users.** Find your own account. You should hold `office` only; you cannot edit your own role, so report it if it is wrong.
4. **Open Approvals.** See what is routed to the office. Leave decisions are not yours: if a leave request needs a decision, it belongs to the chair.
5. **Open Leave.** This is the centre view: who is away today, the next 30 days, and the balance arithmetic. You can read everything and decide nothing.
6. **Open Hall booking.** Read the availability grid and the buffer rule. Find the maintenance block controls you will use for closures.
7. **Open Bills.** Read the queue and the receipt viewer. You approve against receipts, not summaries.
8. **Open Administration → Audit.** Filter by your own name and confirm your sign-in is recorded. This is the page you will be asked about.
9. **Open Projects.** Read-only for you: PI, agency, period and members. Payroll follows the professor's approved membership.
10. **Open Directory.** Check the office contact details; you are the address people escalate to.

## What you can do

- Invite and edit accounts for M.Tech and PhD scholars, professors and the chair. Invitations are single use and expire after 72 hours.
- Invite project staff, and nominate pending project members (the PI or chair approves).
- Reset a password by sending a single-use link, force a password change, and revoke active sessions.
- Hold, block or reactivate any account below super administrator, with a mandatory reason. Blocking ends sessions immediately; a hold lets the person sign in and read but not submit or approve.
- Transfer the chair role in one atomic action: the outgoing chair becomes a professor, the incoming person becomes chair, both sessions refresh, both are notified.
- Confirm, decline or cancel hall bookings, and block a room for maintenance or an institute event.
- Raise a leave request or a bill (`/claims/new`) on behalf of an active member with a mandatory reason; raise and cancel your own leave.
- Review, approve or settle bills against their receipts.
- Print, certify and export records, and verify any record's hash.
- Recover the unparsed-email triage queue: decide what a message belongs to, or leave it for a human decision.
- Publish notices and events; target an announcement to a cohort.
- Read every leave record (read-only), and read the audit log for your own actions.
- Export reports.

## What you cannot do

- You cannot decide, recommend (except stage 1 on non-self faculty/office leave), return or force a scholar's leave request. The chair decides every request.
- You cannot submit your own bills (`/claims/new` is proxy-only for office staff). Claims come from PhD/M.Tech scholars, project staff and professors; you review, raise on behalf with a reason, and settle them.
- You cannot create, edit, hold or block a `super_admin` account, and you cannot grant or revoke any role (only `chair` transfer is available to office).
- You cannot approve project membership directly (you may nominate a `pending` member; the PI, co-PI, chair or super administrator approves).
- You cannot change leave policy, thresholds, email templates, senders or system settings. Those are the super administrator's.
- You cannot see, set or display a password. A reset link is the only mechanism.
- You cannot alter an approval after it is sealed, and you cannot hide an account action from the audit log.
- You cannot wait for a chair approval on a booking: there is no chair stage. The office (or a super administrator) confirms or declines it.

## Common tasks

### 1. Invite a new scholar or professor

1. **Open Administration → Users** and choose **New account**.
2. Enter the institutional email. It must end in `iitmandi.ac.in` or `students.iitmandi.ac.in` unless configured in `ALLOWED_EMAIL_DOMAINS`.
3. Choose the role: `phd` or `mtech` for a scholar, `prof` for faculty, `office` for office staff, or `chair` when onboarding a chair directly (for transitions use **Transfer chair**).
4. Add the person's full name and, for a scholar, their advisor. The advisor is what makes leave routable; a scholar without one cannot submit.
5. Send the invitation. It is valid for 72 hours and can be used once.
6. Ask the person to set a password of at least 12 characters and, for a professor, to enrol MFA at first sign-in.
7. Confirm in **Administration → Users** that the account shows Active, then check the audit entry.

### 2. Recover or restrict an account

1. **Open Administration → Users** and find the person by name or email.
2. For a forgotten password: choose **Reset password**, confirm the email address, and send the single-use link. Say clearly that it expires and can be used once. Never send a password yourself.
3. For a lost MFA device on a professor account: reset MFA, then ask them to re-enrol at next sign-in. A super administrator must do this for a super administrator account.
4. For a suspected compromise: **Block** first, which revokes sessions immediately; then reset the password and tell the person and their advisor.
5. For an administrative or disciplinary hold: choose **Hold**, write the mandatory reason in one or two plain sentences, and confirm. The person sees the reason in a banner and can still read their own record.
6. To restore access: **Reactivate**, with a reason. The person is notified and the audit entry records both directions.
7. A block or hold on a chair or professor needs a second confirmation and is emailed to every administrator. Do not skip that step to save time.

### 3. Transfer the chair role

1. Confirm the incoming chair has an active account, MFA enrolled, and the outgoing chair's written agreement.
2. **Open Administration → Users**, select the outgoing chair, then **Transfer chair**.
3. Choose the incoming person and enter the mandatory reason: for example, "Chair rotation approved by the centre, effective 1 January".
4. Confirm once. This is the only correct way to change the chair; two separate role edits can leave the centre with no chair.
5. Verify: one account holds `chair`, the outgoing person now holds `prof`, and both were notified.
6. Ask both people to sign in again, and check the audit entry records both sides of the transfer.

### 4. Confirm a hall booking or block the hall

1. **Open Hall booking** and filter to Requested.
2. Read the purpose, attendance, setup notes and A/V needs. Check the slot against the grid and the 15-minute buffer.
3. Confirm or decline. A decline must state the reason and, where possible, suggest an alternative slot.
4. The requester receives an email with an ICS attachment and a reminder one hour before.
5. For maintenance or an institute event, choose **Block room**, set the range and the reason. Blocked ranges cannot be booked by anyone.
6. If a cancellation opens a slot that breaks the buffer for an adjacent booking, the adjacent booker is notified automatically; check that the notification went out.

### 5. Review and settle a bill

1. **Open Bills** and open a claim from Submitted or In review.
2. Read the title, date incurred, purpose and each item. Open every receipt; a claim with an unreadable receipt is returned, not approved.
3. Check the arithmetic: item amounts must equal the total, and the claim must match the receipts.
4. Approve with a note, or return it naming the item and the correction needed. The claimant sees the reason and can resubmit.
5. On approval, settle the claim and record the payment reference. The status moves to Approved, then Settled where your process has that step.
6. Export the claim register at the end of the month for accounts. The export is watermarked with your name and the timestamp.

## If something goes wrong

| Symptom | Who to contact | What to include |
|---|---|---|
| Email is not being delivered, or the triage queue is growing | A super administrator | The exact error, the receipt id, how many messages are affected |
| A signed link is rejected for a user | A super administrator | The reference, the recipient, the time of the click |
| The chair transfer fails halfway | A super administrator immediately | The two accounts, the time, a screenshot; do not retry blindly |
| A policy question (quota, carry-forward, type limit) | The chair, then a super administrator | The reference and the rule you think applies |
| A super administrator account must be changed | The other super administrator | The account, the action, the reason |
| You cannot sign in during an emergency | The chair, and the other super administrator | The time, the error, what you were trying to do |
| A record's hash fails verification | A super administrator; treat it as an incident | The reference, the failing verification screenshot |

Send the reference (`CQST/LV/2026/0041`, `CQST/CF/2026/0014`), the person's name and email, the time in IST, and a screenshot. For account actions, also send the audit entry id so the trail can be followed without guesswork.

## For the office

- **Two people, one action.** A block or hold on the chair or a professor gets a second colleague's confirmation before you send it. The portal enforces a second confirmation; make it a real one.
- **Never a password.** You send reset links, never credentials, and you never ask for a password by email or phone. If someone offers one, tell them to reset it.
- **Say why, once.** Every reason you type is shown to the affected person. One clear sentence is better than a paragraph of policy.
- **Hand over the exceptions.** Super administrator accounts, settings, templates, integrations and email failures go to the super administrator. Do not attempt a workaround.
- **Close the loop.** When you finish an account action, tell the person what changed and what they should do next. Most "it is still broken" tickets are an unread notification.

## Related

- [ROLES.md](../ROLES.md) — the permission reference
- [Super administrator guide](./super-admin.md) — the exceptions you hand over
- [Chairperson guide](./chair.md) — the decisions you must not take
- [RUNBOOK.md](../RUNBOOK.md) — deploy, mail and key procedures
