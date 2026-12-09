-- =============================================================================
--  CQST Portal — seed.sql
--  Idempotent: safe to run on every `supabase db reset` and again by hand.
--
--  Policy: reference data (roles, leave types) is *upserted* so the matrix in
--  PLAN §3.1 / §4.2.1 is the source of truth. Operational settings are inserted
--  with `on conflict do nothing` so an administrator's tuned value is never
--  stomped by a re-seed.
--
--  No user rows are seeded: accounts are invitation-only and are created by the
--  invite flow through the service role. To bootstrap the first administrator,
--  sign in once, then run (as the database owner):
--    insert into public.user_roles (user_id, role_key)
--    select id, 'super_admin' from public.profiles
--    where email = 'you@iitmandi.ac.in';
-- =============================================================================

set search_path = public, extensions;

-- -----------------------------------------------------------------------------
--  Roles — rank is authority; a grant may never exceed the grantor's rank.
-- -----------------------------------------------------------------------------
insert into public.roles (key, label, rank, description, is_system) values
  ('super_admin',   'Super Administrator',            100, 'Full control: settings, role grants, audit, overrides.', true),
  ('chair',         'Chairperson, CQST',               80, 'Final authority on leave; creates PhD, faculty and office accounts.', true),
  ('prof',          'Professor / Faculty Advisor',     60, 'First-stage approval for advisees; owns projects and project staff.', true),
  ('office',        'Office Staff',                    40, 'Operational visibility, notices, printing and certifying records.', true),
  ('phd',           'PhD Scholar',                     20, 'Raises leave and conference requests.', true),
  ('project_staff', 'Project Staff (JRF/SRF/RA)',      20, 'Project-funded staff; leave and reimbursement.', true)
on conflict (key) do update
  set label       = excluded.label,
      rank        = excluded.rank,
      description = excluded.description,
      is_system   = excluded.is_system;

-- -----------------------------------------------------------------------------
--  Leave types — one master 30-day quota, sub-caps per category.
--  (max_days_per_instance / sub_cap_days / document rule from PLAN §4.2.1)
-- -----------------------------------------------------------------------------
insert into public.leave_types (
  key, label, requires_document, document_required_above_days,
  max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active
) values
  ('casual',   'Casual Leave',                       false, null,  3.0,  12.0, true, 10, true),
  ('medical',  'Medical Leave',                      true,  2.0,   15.0, 20.0, true, 20, true),
  ('vacation', 'Vacation',                           false, null,  10.0, null, true, 30, true),
  ('duty',     'Duty Leave (conference, coursework)', false, null,  15.0, null, true, 40, true),
  ('research', 'Research Visit',                      true,  null,  30.0, null, true, 50, true),
  ('special',  'Special Leave (bereavement, family)', true,  null,  10.0, 10.0, true, 60, true),
  ('half_day', 'Half Day',                            false, null,  0.5,  null, true, 70, true)
on conflict (key) do update
  set label                      = excluded.label,
      requires_document          = excluded.requires_document,
      document_required_above_days = excluded.document_required_above_days,
      max_days_per_instance      = excluded.max_days_per_instance,
      sub_cap_days               = excluded.sub_cap_days,
      counts_against_quota       = excluded.counts_against_quota,
      sort_order                 = excluded.sort_order,
      active                     = excluded.active;

-- -----------------------------------------------------------------------------
--  Settings — thresholds and timings live in the database so policy can change
--  without a deploy (PLAN §4.2.4, §4.3, §4.4, §5.6, §13).
-- -----------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  -- Academic calendar
  ('academic_year_start',        '"07-01"'::jsonb, 'Month-day the academic year begins (July 1 -> June 30).'),
  ('annual_quota_days',          '30'::jsonb,      'Master leave entitlement per academic year.'),
  ('carry_forward_allowed',      'false'::jsonb,   'Unused days do not carry forward without an audited super-admin override.'),

  -- Leave SLA offsets, in hours from submission (PLAN §4.2.4)
  ('sla.advisor_reminder_hours',       '24'::jsonb, 'Reminder to the advisor.'),
  ('sla.advisor_copy_chair_hours',     '48'::jsonb, 'Reminder to the advisor, copied to the chair.'),
  ('sla.advisor_chair_acts_hours',     '72'::jsonb, 'Chair may act in place of a silent advisor.'),
  ('sla.chair_reminder_hours',         '48'::jsonb, 'Reminder to the chair and their active delegate.'),
  ('sla.chair_super_admin_hours',      '96'::jsonb, 'Super admin notified; override needs written justification.'),

  -- Digests and reminders (PLAN §4.3)
  ('digest.daily_time',          '"07:00"'::jsonb, 'Daily digest send time, Asia/Kolkata.'),
  ('digest.weekly_day',          '"monday"'::jsonb, 'Weekly digest day.'),
  ('digest.weekly_time',         '"07:00"'::jsonb, 'Weekly digest send time, Asia/Kolkata.'),
  ('events.reminder_offsets_minutes', '[10080, 1440, 120, 15]'::jsonb, '7 d, 1 d, 2 h, 15 min.'),

  -- Conference thresholds, INR (PLAN §4.4)
  ('thresholds.conference_chair_inr',        '75000'::jsonb,  'Above this a conference needs the chair.'),
  ('thresholds.conference_super_admin_inr',  '200000'::jsonb, 'Above this a conference needs a super admin.'),

  -- Operational alerts (PLAN §5.7)
  ('alerts.triage_queue_depth',  '10'::jsonb, 'Alert when the open triage queue exceeds this.'),
  ('alerts.bounce_rate_pct',     '5'::jsonb,  'Alert when the bounce rate exceeds this percentage.'),
  ('alerts.failed_logins_5m',    '20'::jsonb, 'Alert on more than this many failed logins in five minutes.'),

  -- Rate limits (PLAN §5.6)
  ('rate_limit.login_attempts',   '5'::jsonb,   'Per 15 minutes, per key.'),
  ('rate_limit.reset_requests',   '3'::jsonb,   'Per hour, per key.'),
  ('rate_limit.invites',          '20'::jsonb,  'Per hour, per administrator.'),
  ('rate_limit.forms',            '30'::jsonb,  'Per minute, per session.'),
  ('rate_limit.api',              '120'::jsonb, 'Per minute, per session.'),

  -- Email ledger
  ('email.inbound_poll_minutes',  '1'::jsonb, 'IMAP poll interval.'),
  ('email.outbox_batch_size',     '25'::jsonb, 'Messages per dispatcher run.'),
  ('email.action_token_days',     '7'::jsonb, 'Signed approval link lifetime.'),
  ('email.undo_window_minutes',   '10'::jsonb, 'Auto-applied reversible action undo window.'),
  ('email.attachment_max_bytes',  '10485760'::jsonb, '10 MB attachment cap.')
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
--  Feature flags — gate everything unfinished so `main` stays deployable.
-- -----------------------------------------------------------------------------
insert into public.feature_flags (key, enabled, description, rollout) values
  ('module.leave',         true,  'Leave request, balance and approval chain.',  '{}'::jsonb),
  ('module.events',        true,  'Calendar, events, registration and reminders.', '{}'::jsonb),
  ('module.announcements', true,  'Announcements, targeting and read receipts.', '{}'::jsonb),
  ('module.directory',     true,  'Staff directory.',                           '{}'::jsonb),
  ('module.conferences',   false, 'Conference, travel and reimbursement.',      '{}'::jsonb),
  ('module.projects',      false, 'Projects and project staff.',                '{}'::jsonb),
  ('module.digests',       false, 'Daily and weekly email digests.',            '{}'::jsonb),
  ('module.email_inbound', false, 'IMAP inbound pipeline and triage.',          '{}'::jsonb),
  ('policy.mfa_required',  true,  'TOTP MFA mandatory for chair, prof, super_admin.', '{}'::jsonb)
on conflict (key) do nothing;
