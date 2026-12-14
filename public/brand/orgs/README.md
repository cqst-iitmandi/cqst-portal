# Org marks

The portal's common mark is **IIT Mandi** (`/brand/iitmandi-logo.png`). The
operational mark is the **active org**: CQST today, a school or centre later.

## Convention

- An org mark lives at **`/brand/orgs/<CODE>.png`**, where `<CODE>` is the code
  in `src/lib/branding.ts` (`ORG_BRANDING`), uppercase and unchanged — e.g.
  `CQST.png`, `SCEE.png`.
- Supply a **horizontal wordmark**: the org's name or short name set as type,
  dark ink on a transparent background. It is placed next to the institute mark,
  so it must read at 12-16px tall. Do not bake the institute name into it and do
  not include a photograph, seal or QR code.
- Record the file's intrinsic **pixel width and height** in the org's
  `OrgBranding.logo`. `next/image` needs both; a guessed size distorts the mark.
- Keep the aspect ratio. Nothing in the UI crops, recolours or stretches an org
  mark, and no text alternative is hidden from screen readers.

## Current assets

| Org  | Source                 | Status                                                                                         |
| ---- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| CQST | `/brand/cqst-logo.png` | The only org with a real mark. Kept at its original path; the `orgs/` folder is for additions. |

No other org ships an asset. An org without a registered mark is branded from
its `org_units` row: its name/code in the database and a text wordmark in the
chrome. `orgBranding()` never falls back to CQST, and an invented logo must never
be added to stand in for a real one.

## Adding an org

1. Add `public/brand/orgs/<CODE>.png` to the repository (licensed or produced by
   the org; never a generic stock mark).
2. Add one entry to `ORG_BRANDING` in `src/lib/branding.ts` with `code`, `name`,
   `shortName`, `logo` (src/width/height) and, only if the org has such a
   flourish, `wordmarkAccent`.
3. Nothing else: the portal header, sidebar labels, printed letterheads and
   email chrome all read the same registry. Which org is active is a session
   concern, not a schema one; a deployment that has not registered an asset can
   still set `org_units.logo_path` (absolute path or a bare name under
   `/brand/orgs/`), and the row's name is always printed.
