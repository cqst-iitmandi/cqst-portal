-- Existing onboarding notifications were created by queueAndSendEmail with the
-- fallback deep_link '/notifications', so clicking them returned to the bell
-- instead of the screen that holds the record. Point the guide invitation at
-- the in-portal guide queue (Approvals) and the office-review notice at the
-- onboarding console.

update public.notifications
set deep_link = '/approvals#guide-onboarding-heading'
where event_key like 'onboarding.guide-invite:%'
  and (deep_link is null or deep_link = '/notifications');

update public.notifications
set deep_link = '/admin/onboarding'
where event_key like 'onboarding.office-review:%'
  and (deep_link is null or deep_link = '/notifications');
