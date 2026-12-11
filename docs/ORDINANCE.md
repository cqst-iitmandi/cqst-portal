# IIT Mandi ordinance and form alignment

Derived from the three official forms supplied by the centre. This is the contract the portal
must satisfy; where the portal differs, the difference is stated.

## 1. Leave for M.S. / Ph.D. scholars

Source: *Leave Form for M.S./Ph.D. Scholars*, IIT Mandi.

| Form field | Portal equivalent |
|---|---|
| Student name, Roll No. | `profiles.full_name`, `profiles.roll_number` |
| School | `profiles.department` (the centre/school) |
| Leave applied for … day(s) | `leave_requests.total_days` (computed, never client-supplied) |
| From / To | `starts_on` / `ends_on` |
| Type of leave | `leave_types` |
| Reason | `reason` |
| Contact: address, phone, email | `address_enc`, `phone_enc`, profile email |
| Student signature | approval chain, student stage |
| Thesis Advisor signature | advisor stage |
| Teaching Assistant Supervisor signature | **not yet a stage** — see gap 1 |
| School Office: availed / available / balance | `leave_balances` (used / available) |
| Office staff signature | office verification |
| Chairperson sanction | chair stage |

**Chain:** student → thesis advisor → (TA supervisor) → school office → chairperson.
The portal implements student → advisor → chair; office may act on faculty requests.
The TA-supervisor line and the school-office arithmetic block are printed on the record but not
enforced as a stage.

## 2. Leave for project staff

Source: *Leave Form for Project Staff*.

| Form field | Portal equivalent |
|---|---|
| Applicant, Designation | `profiles.full_name`, `role_title` |
| Project No., PI Name | `projects.code`, `projects.pi_id` |
| Duration (From / To), days | leave request dates and computed days |
| Date of resumption on duty | not captured |
| Reason, Address/Telephone during leave | `reason`, `address_enc`, `phone_enc` |
| **Total Leaves: 20** | project staff entitlement — **the portal defaults everyone to 30** |
| Leaves already availed / Balance | `leave_balances.used_days` / available |
| PI signature | advisor stage |
| Submitted to SRIC Office | office stage |

**Chain:** project staff → PI → SRIC/office.

## 3. Reimbursement / contingency claim

Source: *Approval for reimbursement from PhD Grant*.

| Form field | Portal equivalent |
|---|---|
| Account number, holder, bank, IFSC | `bank_account_enc`, `profiles.full_name`, `bank_name_enc`, `bank_ifsc_enc` |
| Invoice no., date, supplier, particular, quantity, amount | `claim_items` fields |
| Total | `claims.total_amount` (database trigger) |
| Justifications per item | not captured — `claim_items` has no justification column |
| Student signature, Thesis Advisor, Chairperson | approval chain |

**Chain:** claimant → advisor/PI → office (contingency) or office (bill).

## 4. Gaps between the forms and the portal

1. **TA supervisor approval** is printed but not enforced.
2. **Date of resumption on duty** is not stored.
3. **Per-item justification** is missing from `claim_items`; the official reimbursement sheet
   requires it.
4. **School office arithmetic block** (availed / available / balance-if-approved) is computed on
   screen but not frozen onto the printed record at decision time.

Resolved: project staff now receive the official **20-day** entitlement (migration `0032`),
derived from their role at balance creation; scholars keep 30.

Each gap is a small, contained change. None blocks current use; they matter for a record that
matches the signed paper form exactly.
