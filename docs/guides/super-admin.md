# Super administrator guide

## Who this is for

You are the portal controller and technical owner of the CQST Portal: one of one or two trusted people who hold the `super_admin` role. You are responsible for settings, integrations, the role model, the audit trail and access recovery. You are not the centre's approver. The chair decides leave; the office runs accounts and rooms. Your job is to keep the machine honest and running.

If you also hold another role, sign in with your normal account and use this one only for administration. Do not use it to raise leave, submit bills or clear the chair's queue.

## Your first 10 minutes

1. **Open Dashboard.** Confirm the four key figures load and the page names your academic year correctly.
2. **Open Administration.** Walk the sections once: Users, Roles, Leave policy, Rooms, Email, Audit, Settings. You will use Audit and Settings most.
3. **Open Administration → Audit.** Confirm your own sign-in is the newest entry. If it is missing, stop and investigate before doing anything else.
4. **Open Administration → Users.** Find your own account. Check that it holds exactly the roles you expect and nothing extra.
5. **Open Directory.** Complete your profile: full name, designation, office, phone. The Directory is what everyone else sees.
6. **Turn on notifications.** From the Dashboard header, enable browser notifications so an email failure or a blocked account reaches you without a refresh.
7. **Confirm MFA.** Sign out and back in; you should be asked for your second factor. Store recovery codes offline, not in the repository.
8. **Send a test message.** Administration → Email → test send to your own address. Confirm it arrives and that a reply is recorded as a receipt.
9. **Open Approvals.** Read it once so you know what the chair sees. Do not act on anything.
10. **Open Administration → Settings.** Check the SLA offsets, the domain allowlist and the digest times against what the centre agreed. Change nothing on the first day.

## What you can do

- Grant and revoke any role (except transfer-only `chair`, which moves via `transfer_chair`), with AAL2 authentication and an audit entry.
- Invite, edit, hold, block and reactivate any account, including the chair's, always with a mandatory reason. Blocking revokes all sessions immediately.
- Transfer the chair role in one atomic action: the outgoing chair becomes a professor, the incoming person becomes chair, both sessions refresh and both are notified.
- Manage leave policy: types, sub-caps, thresholds, academic-year boundaries, carry-forward overrides with a reason.
- Manage email templates, sender identities, the outbox, the suppression list and the unparsed-email triage queue.
- Read and export the full audit log, verify the hash chain on any decision record, and export reports.
- Manage settings and integrations: SLA offsets, digest times, domain allowlist, feature flags.
- Erase personal data on a verified request, with the audit entry that proves it.
- Force a leave decision only as the last step of escalation, with a written justification that appears on the record.
- See every screen in the portal.

## What you cannot do

- You cannot be the day-to-day approver. Sitting in the chair's queue with this account defeats the point of one accountable authority.
- You cannot submit your own bills (`/claims/new` is proxy-only with a mandatory reason), and you cannot raise leave as a normal user. Using proxy paths without a genuine operational reason is a process failure, not a feature.
- You cannot edit or delete an approval. Decisions are append-only; a correction is a new recorded attempt that supersedes the old one.
- You cannot demote or suspend the last active super administrator. The database refuses it, by design.
- You cannot read, set or display another person's password. You may only send a single-use reset link.
- You cannot make an approval anonymously: a public event approval is stamped with your account, not the chair's.
- You cannot bypass MFA, the password rules or the invitation domains for your own convenience.

## Common tasks

### 1. Add a second super administrator

1. **Open Administration → Users** and search for the person by institutional email.
2. Confirm they already hold an active account. If not, invite them first and let them complete MFA.
3. **Open Administration → Roles**, choose the account, select `super_admin`, and give a reason.
4. Complete step-up re-authentication when prompted.
5. Ask the person to sign in and open Administration → Audit; their own entry should appear.
6. Record the change in your handover notes. Two super administrators is the safe maximum; three is a finding.

### 2. Transfer the chair role

1. Confirm the incoming chair has an active account with MFA enrolled, and that the outgoing chair agrees in writing.
2. **Open Administration → Users**, select the outgoing chair, then **Transfer chair**.
3. Choose the incoming person, enter the mandatory reason, and confirm once.
4. Verify the result: Administration → Users shows one chair; the outgoing person now holds `prof`.
5. Ask both people to sign in again. Their sessions were refreshed; the old chair no longer sees the chair queue.
6. **Open Administration → Audit** and confirm one event records both sides of the transfer.

Never simulate this with two separate role edits. That path can leave the centre with no chair.

### 3. Decide a leave request after the 96-hour escalation

1. **Open Approvals** and open the request the chair has not decided.
2. Read the approval trail, the correspondence and the balance arithmetic before acting.
3. Use **Force decision**, choose approve or reject, and write the justification. It is stored verbatim on the record.
4. Confirm the applicant, the advisor and the chair all receive the outcome, and that the record shows the override.
5. If the delay was caused by a missing delegate, fix that: Administration → Users → the chair's record → delegation.

### 4. Investigate a disputed record

1. Open the leave request from **Approvals** or **Leave**, then open its **Approval trail**.
2. **Open Administration → Audit**, filter by the reference and by actor, and read the sequence in time order.
3. Use **Verify** on the record to recompute the hash chain. A broken chain is an incident: preserve evidence, do not re-save the record.
4. Export the audit slice you need. The export is watermarked with your name and the timestamp.
5. Send findings to the chair with the reference, the event timestamps and the export file name. Do not summarise from memory.

### 5. Respond to a suspected account compromise

1. **Open Administration → Users**, find the account and read its recent activity.
2. **Hold** the account first if you need to keep the person able to see their own record; **Block** if sessions must die immediately.
3. Enter the mandatory reason. Every administrator is emailed, and the affected person sees the reason at next sign-in.
4. Revoke active sessions and send a password reset link. Do not send a temporary password.
5. **Open Administration → Audit** and export the window around the suspicious activity. Preserve the raw evidence before any cleanup.
6. Tell the chair and the person's advisor what happened, what you changed and what you need from them.

## Working rules

- Read before you write. Open Administration → Audit and the record itself before changing a role, a policy or a setting. Most "wrong" states are a screen you have not read yet.
- One change, one reason. Batch changes with one reason cannot be audited properly; do them separately even when it takes longer.
- Step-up authentication is part of the control, not friction. Never approve a step-up prompt you did not initiate, and never share a session.
- Supersede, never edit. A wrong approval is corrected by a new recorded action with its own reason. The old one stays visible.
- Keep exactly two super administrators. A shared account is a finding in every audit; so is a third holder with no handover note.
- Announce maintenance in Announcements at least a day ahead, with the window in IST and what will be unavailable.
- Hand routine account work back to the office. Your account should be used for settings, integrations, super administrator accounts and the rare recorded override.

## If something goes wrong

| Symptom | What to do | What to include |
|---|---|---|
| Nobody can sign in | Check the identity provider status and the environment variables in Vercel before changing anything | Time first observed, affected accounts, screenshot of the error |
| Mail is not being sent or received | Administration → Email: read the outbox error, then the triage queue | The exact error text, the receipt or message id, the time in IST |
| A signed action link is rejected | Check that the link was not already used, then check the signing secret's rotation date | The reference, the link's timestamp, the recipient's email |
| The audit chain fails verification | Treat it as an incident; freeze changes and preserve the database snapshot | The record reference, the failing hash, the verification screenshot |
| The last super administrator is locked out | Use the documented break-glass procedure in the runbook; never create a shared account | Who approved the action, the time, the recovery steps taken |
| A role change had the wrong effect | Correct it with a new recorded change, then review the audit entry | The before/after states and both reasons |

Escalate in this order: the other super administrator, then the institute IT security team for anything involving credentials or personal data, then the hosting providers (Supabase, Vercel, the mail provider) with the request id. A suspected breach is reported, not investigated quietly.

## For the office

Routine account work belongs to the office, not to you: inviting PhD scholars and professors, resetting passwords, holding or blocking ordinary accounts, confirming hall bookings and settling bills. Hand those back with the guide link rather than doing them yourself. You keep three things: `super_admin` accounts, settings and integrations, and any action the office cannot take because it would touch a super administrator. When you do act on an ordinary account, say why in one line to the office so the audit trail and the human story agree.

## Related

- [ROLES.md](../ROLES.md) — the permission reference
- [RUNBOOK.md](../RUNBOOK.md) — deploy, rollback, key rotation, break-glass
- [SECURITY.md](../SECURITY.md) — threat model and incident handling
- [ENVIRONMENTS.md](../ENVIRONMENTS.md) — local and production stacks
