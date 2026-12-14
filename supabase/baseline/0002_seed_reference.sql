-- Reference data required by a fresh CQST install (plan §3.2 B6 / §5.4).
-- Generated from seed.sql; do not edit by hand.

--
-- PostgreSQL database dump
--

\restrict Cqow5ceZ7QHbBDeBN7yTjBEIKag8GaB0zMb8GUydSKbB5dRuS7EStkdfTofC9Nz

-- Dumped from database version 15.20
-- Dumped by pg_dump version 15.20

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Data for Name: app_settings; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('academic_year_start', '"08-01"', 'Month-day the academic year begins (August 1 -> July 31).', NULL, '2026-12-14 07:58:29.041841+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('leave.advance_notice_days', '10', 'Minimum days prior to start date required for non-emergency leave applications (IIT Mandi Clause 1).', NULL, '2026-12-14 07:58:29.041841+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('claims.window.unconfigured', '"open"', 'Open or closed when no claim cycle row matches the claimant. Set to "closed" to fail closed.', NULL, '2026-12-14 07:58:32.956257+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('reports.window.unconfigured', '"open"', 'Open or closed when no review cycle row matches the scholar. Set to "closed" to fail closed.', NULL, '2026-12-14 07:58:32.956257+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('annual_quota_days', '30', 'Master leave entitlement per academic year.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('carry_forward_allowed', 'false', 'Unused days do not carry forward without an audited super-admin override.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('sla.advisor_reminder_hours', '24', 'Reminder to the advisor.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('sla.advisor_copy_chair_hours', '48', 'Reminder to the advisor, copied to the chair.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('sla.advisor_chair_acts_hours', '72', 'Chair may act in place of a silent advisor.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('sla.chair_reminder_hours', '48', 'Reminder to the chair and their active delegate.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('sla.chair_super_admin_hours', '96', 'Super admin notified; override needs written justification.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('digest.daily_time', '"07:00"', 'Daily digest send time, Asia/Kolkata.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('digest.weekly_day', '"monday"', 'Weekly digest day.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('digest.weekly_time', '"07:00"', 'Weekly digest send time, Asia/Kolkata.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('events.reminder_offsets_minutes', '[10080, 1440, 120, 15]', '7 d, 1 d, 2 h, 15 min.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('thresholds.conference_chair_inr', '75000', 'Above this a conference needs the chair.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('thresholds.conference_super_admin_inr', '200000', 'Above this a conference needs a super admin.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('alerts.triage_queue_depth', '10', 'Alert when the open triage queue exceeds this.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('alerts.bounce_rate_pct', '5', 'Alert when the bounce rate exceeds this percentage.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('alerts.failed_logins_5m', '20', 'Alert on more than this many failed logins in five minutes.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('rate_limit.login_attempts', '5', 'Per 15 minutes, per key.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('rate_limit.reset_requests', '3', 'Per hour, per key.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('rate_limit.invites', '20', 'Per hour, per administrator.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('rate_limit.forms', '30', 'Per minute, per session.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('rate_limit.api', '120', 'Per minute, per session.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('email.inbound_poll_minutes', '1', 'IMAP poll interval.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('email.outbox_batch_size', '25', 'Messages per dispatcher run.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('email.action_token_days', '7', 'Signed approval link lifetime.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('email.undo_window_minutes', '10', 'Auto-applied reversible action undo window.', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.app_settings (key, value, description, updated_by, updated_at) VALUES ('email.attachment_max_bytes', '10485760', '10 MB attachment cap.', NULL, '2026-12-14 07:58:35.414278+00');


--
-- Data for Name: feature_flags; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('policy.mfa_required', true, 'Require MFA (AAL2) for office, chair, prof, and super_admin.', '{}', NULL, '2026-12-14 07:58:29.775046+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('onboarding.enabled', true, 'Accept new applications from the public /join form.', '{}', NULL, '2026-12-14 07:58:30.005832+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.leave', true, 'Leave request, balance and approval chain.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.events', true, 'Calendar, events, registration and reminders.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.announcements', true, 'Announcements, targeting and read receipts.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.directory', true, 'Staff directory.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.conferences', false, 'Conference, travel and reimbursement.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.projects', false, 'Projects and project staff.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.digests', false, 'Daily and weekly email digests.', '{}', NULL, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.feature_flags (key, enabled, description, rollout, updated_by, updated_at) VALUES ('module.email_inbound', false, 'IMAP inbound pipeline and triage.', '{}', NULL, '2026-12-14 07:58:35.414278+00');


--
-- Data for Name: leave_types; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('casual', 'Casual Leave', false, NULL, 3.00, 8.00, true, 10, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 0, '{prof,office}');
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('medical', 'Medical Leave', true, 0.00, 30.00, 30.00, false, 20, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 0, NULL);
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('vacation', 'Vacation', false, NULL, 10.00, NULL, true, 30, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 10, '{prof,office}');
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('duty', 'Duty Leave (conference, coursework)', false, NULL, 15.00, NULL, false, 40, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 10, NULL);
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('special', 'Special Leave (bereavement, family)', true, NULL, 10.00, 10.00, true, 60, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 0, NULL);
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('half_day', 'Half Day', false, NULL, 0.50, NULL, true, 70, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 0, NULL);
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('personal', 'Personal Leave', false, NULL, 21.00, NULL, true, 5, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', 21.00, 10, '{iphd,joint_phd,mtech,mtech_coursework,phd,postdoc,project_staff}');
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('research', 'Research Visit', true, NULL, 30.00, NULL, false, 50, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', NULL, 10, '{iphd,joint_phd,mtech,mtech_coursework,phd,postdoc,project_staff}');
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('maternity', 'Maternity Leave', true, 0.00, 180.00, NULL, false, 55, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', 180.00, 10, '{iphd,joint_phd,mtech,mtech_coursework,phd,postdoc,project_staff}');
INSERT INTO public.leave_types (key, label, requires_document, document_required_above_days, max_days_per_instance, sub_cap_days, counts_against_quota, sort_order, active, created_at, updated_at, continuous_stretch_cap, advance_notice_days, applicable_roles) VALUES ('paternity', 'Paternity Leave', true, 0.00, 15.00, NULL, false, 56, true, '2026-12-14 07:58:29.041841+00', '2026-12-14 07:58:35.414278+00', 15.00, 10, '{iphd,joint_phd,mtech,mtech_coursework,phd,postdoc,project_staff}');


--
-- Data for Name: org_units; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.org_units (id, code, name, kind, parent_id, logo_path, office_email, chair_email, active, timezone, created_at, updated_at, setup_completed_at, setup_by) VALUES ('c26daa5c-4b76-4695-9ad7-86c6dd272b3f', 'CQST', 'Centre for Quantum Science and Technologies', 'centre', NULL, NULL, NULL, NULL, true, 'Asia/Kolkata', '2026-12-14 07:58:31.06679+00', '2026-12-14 07:58:34.350542+00', '2026-12-14 07:58:31.06679+00', NULL);


--
-- Data for Name: roles; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('postdoc', 'Postdoctoral Fellow', 20, 'Postdoctoral researcher; scholar-level access for leave, claims and bookings', true, '2026-12-14 07:58:29.207265+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('resources_manager', 'Resources Manager', 45, 'Secondary role: manages shared/role-based resources, access approvals, and computation job scheduling.', true, '2026-12-14 07:58:29.309179+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('iphd', 'Integrated PhD (M.Sc + PhD)', 20, 'Integrated M.Sc + PhD scholar; guide and committee managed like a PhD.', true, '2026-12-14 07:58:30.005832+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('joint_phd', 'Joint PhD Scholar', 20, 'Joint PhD scholar with an external partner institute.', true, '2026-12-14 07:58:30.005832+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('mtech_coursework', 'M.Tech (Coursework) / M.Sc. Project', 20, 'Coursework M.Tech or M.Sc. project student attached to a CQST guide.', true, '2026-12-14 07:58:30.005832+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('intern', 'Research Intern / Visiting Student', 10, 'Short-term intern or visiting student; guide-controlled and time-boxed.', true, '2026-12-14 07:58:30.005832+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('super_admin', 'Super Administrator', 100, 'Full control: settings, role grants, audit, overrides.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('chair', 'Chairperson, CQST', 80, 'Final authority on leave; creates PhD, faculty and office accounts.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('prof', 'Professor / Faculty Advisor', 60, 'First-stage approval for advisees; owns projects and project staff.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('office', 'Office Staff', 40, 'Operational visibility, notices, printing and certifying records.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('phd', 'PhD Scholar', 20, 'Raises leave and conference requests.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('mtech', 'M.Tech (Research) Scholar', 20, 'M.Tech by research; scholar-level access, same as a PhD scholar', true, '2026-12-14 07:58:29.031486+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('project_staff', 'Project Staff (JRF/SRF/RA)', 20, 'Project-funded staff; leave and reimbursement.', true, '2026-12-14 07:58:35.414278+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('btech', 'B.Tech Student', 20, 'Course-based B.Tech student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.', true, '2026-12-14 07:58:30.754204+00');
INSERT INTO public.roles (key, label, rank, description, is_system, created_at) VALUES ('msc', 'M.Sc. Student', 20, 'Course-based M.Sc. student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.', true, '2026-12-14 07:58:30.754204+00');


--
-- Data for Name: rooms; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.rooms (id, name, capacity, buffer_minutes, active, created_at, updated_at, org_id) VALUES ('cfb133e4-9d90-47a7-9ec4-7d9af91fe87b', 'Common Hall', 120, 15, true, '2026-12-14 07:58:28.825982+00', '2026-12-14 07:58:32.855646+00', 'c26daa5c-4b76-4695-9ad7-86c6dd272b3f');
INSERT INTO public.rooms (id, name, capacity, buffer_minutes, active, created_at, updated_at, org_id) VALUES ('13f11ecd-782c-462b-80f9-6ce1c3255215', 'Seminar Room', 40, 10, true, '2026-12-14 07:58:28.825982+00', '2026-12-14 07:58:32.855646+00', 'c26daa5c-4b76-4695-9ad7-86c6dd272b3f');


--
-- PostgreSQL database dump complete
--

\unrestrict Cqow5ceZ7QHbBDeBN7yTjBEIKag8GaB0zMb8GUydSKbB5dRuS7EStkdfTofC9Nz

