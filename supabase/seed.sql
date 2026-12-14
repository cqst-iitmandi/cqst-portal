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
  ('mtech',         'M.Tech (Research) Scholar',       20, 'M.Tech by research; scholar-level access, same as a PhD scholar', true),
  ('project_staff', 'Project Staff (JRF/SRF/RA)',      20, 'Project-funded staff; leave and reimbursement.', true)
on conflict (key) do update
  set label       = excluded.label,
      rank        = excluded.rank,
      description = excluded.description,
      is_system   = excluded.is_system;

-- Course-based students (migration 0044). Appended separately so re-seeding the
-- historical list above never drops a role introduced by a later migration.
insert into public.roles (key, label, rank, description, is_system) values
  ('btech', 'B.Tech Student', 20,
   'Course-based B.Tech student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.',
   true),
  ('msc', 'M.Sc. Student', 20,
   'Course-based M.Sc. student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.',
   true)
on conflict (key) do update
  set label       = excluded.label,
      rank        = excluded.rank,
      description = excluded.description,
      is_system   = excluded.is_system;

-- -----------------------------------------------------------------------------
--  Leave types — IIT Mandi Academic & Leave Ordinance alignment (`4706-13`).
--  Personal/Casual/Vacation/Special/Half Day count against the 30-day master
--  quota; Medical (30 d/AY), Duty, Research Visit, Maternity (180 d) and
--  Paternity (15 d) sit in separate pools.
-- -----------------------------------------------------------------------------
insert into public.leave_types (
  key, label, requires_document, document_required_above_days,
  max_days_per_instance, sub_cap_days, counts_against_quota,
  continuous_stretch_cap, advance_notice_days, applicable_roles,
  sort_order, active
) values
  ('personal',  'Personal Leave',                       false, null,  21.0,  null,  true,  21.0,  10, array['phd', 'mtech', 'project_staff'],  5, true),
  ('casual',    'Casual Leave',                         false, null,   3.0,   8.0,  true,  null,   0, array['prof', 'office'],                10, true),
  ('medical',   'Medical Leave',                        true,  0.0,   30.0,  30.0,  false, null,   0, null,                                   20, true),
  ('vacation',  'Vacation',                             false, null,  10.0,  null,  true,  null,  10, array['prof', 'office'],                30, true),
  ('duty',      'Duty Leave (conference, coursework)',  false, null,  15.0,  null,  false, null,  10, null,                                   40, true),
  ('research',  'Research Visit',                       true,  null,  30.0,  null,  false, null,  10, array['phd', 'mtech', 'project_staff'], 50, true),
  ('maternity', 'Maternity Leave',                      true,  0.0,  180.0,  null,  false, 180.0, 10, array['phd', 'mtech', 'project_staff'], 55, true),
  ('paternity', 'Paternity Leave',                      true,  0.0,   15.0,  null,  false,  15.0, 10, array['phd', 'mtech', 'project_staff'], 56, true),
  ('special',   'Special Leave (bereavement, family)',  true,  null,  10.0,  10.0,  true,  null,   0, null,                                   60, true),
  ('half_day',  'Half Day',                             false, null,   0.5,  null,  true,  null,   0, null,                                   70, true)
on conflict (key) do update
  set label                        = excluded.label,
      requires_document            = excluded.requires_document,
      document_required_above_days = excluded.document_required_above_days,
      max_days_per_instance        = excluded.max_days_per_instance,
      sub_cap_days                 = excluded.sub_cap_days,
      counts_against_quota         = excluded.counts_against_quota,
      continuous_stretch_cap       = excluded.continuous_stretch_cap,
      advance_notice_days          = excluded.advance_notice_days,
      applicable_roles             = excluded.applicable_roles,
      sort_order                   = excluded.sort_order,
      active                       = excluded.active;

-- Keep the seed idempotent with migrations 0024/0037: the upsert above resets
-- `applicable_roles` to the original lists, so re-apply the new scholar roles.
update public.leave_types
set applicable_roles = array_append(applicable_roles, 'postdoc')
where applicable_roles is not null
  and 'phd' = any(applicable_roles)
  and not ('postdoc' = any(applicable_roles));

update public.leave_types
   set applicable_roles = (
     select array_agg(distinct role_key order by role_key)
     from unnest(applicable_roles || array['iphd', 'joint_phd', 'mtech_coursework']) as role_key
   )
 where applicable_roles is not null
   and 'phd' = any(applicable_roles);

-- -----------------------------------------------------------------------------
--  Settings — thresholds and timings live in the database so policy can change
--  without a deploy (PLAN §4.2.4, §4.3, §4.4, §5.6, §13).
-- -----------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  -- Academic calendar
  ('academic_year_start',        '"08-01"'::jsonb, 'Month-day the academic year begins (August 1 -> July 31).'),
  ('annual_quota_days',          '30'::jsonb,      'Master leave entitlement per academic year.'),
  ('carry_forward_allowed',      'false'::jsonb,   'Unused days do not carry forward without an audited super-admin override.'),
  ('leave.advance_notice_days',  '10'::jsonb,      'Minimum days prior to start date required for non-emergency leave applications (IIT Mandi Clause 1).'),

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

-- -----------------------------------------------------------------------------
--  Chat workspace (0078) — one CQST team with its two standard channels.
--  No account exists at seed time, so `created_by` is NULL and the channels are
--  owned by the workspace. They are public-team channels: every CQST member can
--  read and post, and the first channel owner is appointed from the members
--  panel. Idempotent: a re-seed never duplicates a team or channel.
-- -----------------------------------------------------------------------------
insert into public.chat_teams (org_id, name, description, visibility)
select
  o.id,
  'CQST',
  'Centre-wide workspace: announcements, office hours and research chatter.',
  'public'
from public.org_units o
where o.code = 'CQST'
  and not exists (
    select 1
    from public.chat_teams t
    where t.org_id = o.id
      and t.name = 'CQST'
  );

insert into public.chat_channels (org_id, team_id, kind, name, topic)
select t.org_id, t.id, 'standard', v.name, v.topic
from public.chat_teams t
join public.org_units o on o.id = t.org_id and o.code = 'CQST'
cross join (
  values
    ('General', 'Everything the centre needs to know.'),
    ('Office hours', 'When the office and the chair are available.')
) as v(name, topic)
where t.name = 'CQST'
  and not exists (
    select 1
    from public.chat_channels c
    where c.team_id = t.id
      and c.name = v.name
  );
