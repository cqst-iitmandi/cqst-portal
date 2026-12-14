# White-label behaviour

The portal is one deployment serving several organisations. Branding comes from
the **active org**, not from a compiled-in default.

## What is branded

| Surface | Source | Without a configured value |
| --- | --- | --- |
| Authenticated chrome (letterhead, wordmark) | `org_units.name`, `org_units.code`, `org_units.logo_path` | text wordmark from the org name/code |
| Auth pages, not-found, error pages | active/deployment org, `NEXT_PUBLIC_APP_NAME` | `Portal` |
| Browser/PWA metadata | `NEXT_PUBLIC_APP_NAME` (deploy-time; a manifest cannot know the signed-in org) | `CQST Portal` only for this deployment |
| Transactional email | the event's `orgCode`/`orgName` | `Portal` |
| Printed documents/templates | the record's org | `Portal` |

Registered marks live in `src/lib/branding.ts` (`ORG_BRANDING`). CQST is the only
registered mark today; an org with `logo_path` set uses that asset, and an org
with neither gets the neutral wordmark. An unknown code **never** inherits
CQST's name, logo or office contact.

## Adding an organisation

1. Platform console → create the org (super-admin only). It starts empty: two
   seats, the two holder memberships, and the shared role/leave-type catalogue.
   No CQST room, group, project, announcement, chat, calendar item or account is
   copied (`0081` proves 0 rows in 12 tenant tables).
2. Set `org_units.name`, `code` and (optionally) `logo_path`; a bare asset name
   resolves under `/brand/orgs/<name>`.
3. Activate it, assign the office/chair seats, then invite members.
4. White-label deploys set `NEXT_PUBLIC_APP_NAME` and replace the institute
   letterhead only if the deployment is not IIT Mandi.

## What a new org can and cannot see

- **Can see:** its own directory, announcements, rooms, projects, groups, tasks,
  calendar, chat, tickets, claims, leave and onboarding; the shared role
  catalogue; its own `org_units` row.
- **Cannot see:** CQST's rows. `0081` adds `prof_groups.org_id`, narrows
  `org_units_select` to the caller's orgs, and the tenant-isolation suite
  asserts zero rows in both directions across 12 tables.
- **CQST-only content:** the Server & HPC guide (machine addresses, fair-use,
  provisioning) is hidden for other orgs; it describes CQST infrastructure, not
  a generic portal feature. The CQST logo asset and office contact are used only
  when the org code is `CQST`.

## Limits

- One deployment still serves one institute; the letterhead is the deployment's
  parent institution, not per org.
- The PWA manifest is deployment-wide, so an installed app carries the deploy
  name rather than the last active org.
- Email subjects carry the org code (`[SCEE/...]`); the sender address remains
  the deployment mailbox unless a per-org mailbox is configured.
