-- ============================================================================
--  CQST Portal - 0036_onboarding_otp_attempts.sql
--
--  A six-digit OTP is guessable if the verify endpoint is unbounded. Track
--  failed attempts and refuse after five, so a known reference cannot be
--  brute-forced inside the 15-minute window.
-- ============================================================================

alter table public.onboarding_applications
  add column if not exists email_otp_attempts integer not null default 0;

comment on column public.onboarding_applications.email_otp_attempts is
  'Failed OTP attempts for the current code; reset on issue and on success.';
