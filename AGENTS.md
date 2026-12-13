# AGENTS.md — contributor guide

Working rules for anyone (human or agent) changing this repository. Read [docs/PLAN.md](./docs/PLAN.md) before touching behaviour; it is the contract.

## Conventions

| Area          | Rule                                                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rendering     | Server Components by default. Add `'use client'` only for genuine interaction (calendar grid, command palette, composer, date pickers).                                                                                                  |
| Mutations     | One `'use server'` file per domain under `src/server/actions/`. Every action begins with `requireUser()` or `requirePermission(...)`, then a Zod `safeParse` — never trust a `userId`, role, date total or status from the request body. |
| Reads         | Narrow, explicit column lists. Shared read helpers sit beside their feature; cross-module helpers live in `src/server/queries/`. Never `select('*')`.                                                                                   |
| Types         | No `any`. No non-null assertions to silence the compiler; narrow instead. `unknown` at boundaries, parsed by Zod.                                                                                                                        |
| Database      | RLS is deny-by-default: `ENABLE` + `FORCE ROW LEVEL SECURITY` on every table, explicit policies per operation. The service-role key stays inside `server-only` modules.                                                                  |
| Authorisation | Use `app.has_role()`, `app.is_advisor_of()`, `app.can_view_leave()`, `app.rank()` in policies; mirror the same checks in actions, but treat Postgres as the authority.                                                                   |
| Validation    | One Zod schema per payload, shared by form and action. Dates are ISO `YYYY-MM-DD`; totals are recomputed server-side.                                                                                                                    |
| Styling       | Tailwind utilities with the tokens in `src/app/globals.css`. No UI kit, no gradients, no ad-hoc hex colours.                                                                                                                             |
| Copy          | User-facing strings live in a per-module `copy.ts`, not inline in JSX.                                                                                                                                                                   |
| Comments      | Explain why, not what. Reference a plan section when behaviour is non-obvious.                                                                                                                                                           |
| Commits       | Small, scoped, present tense. Never commit `.env.local`, secrets, generated PDFs or raw `.eml` files.                                                                                                                                    |

## File ownership map

Do not edit files outside your area without coordinating with the owner. Conflicts here are expensive because config and schema changes ripple.

| Area             | Paths                                                                                                                                                                       | Notes                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Project config   | `package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `.env.example`                                                                                     | Dependency and compiler changes only with agreement             |
| Design system    | `src/components/**`, `src/app/globals.css`                                                                                                                                  | Tokens, primitives, layout shell                                |
| Routes and pages | `src/app/**` (except `globals.css`)                                                                                                                                         | Route groups, layouts, print views, API routes                  |
| Shared helpers   | `src/lib/utils.ts`, `src/lib/env.ts`, `src/lib/supabase/**`                                                                                                                 | Env access is lazy on purpose — build must work without secrets |
| Server layer     | `src/server/**`                                                                                                                                                             | Actions, queries, services, email adapters, auth guards         |
| Email templates  | `src/emails/**`                                                                                                                                                             | React Email components + registry                               |
| Database         | `supabase/**`                                                                                                                                                               | Migrations, seed, SQL functions                                 |
| DX, docs, tests  | `eslint.config.mjs`, `prettier.config.mjs`, `vitest.config.mts`, `.github/**`, `.editorconfig`, `README.md`, `AGENTS.md`, `docs/**`, `tests/unit/**`, `tests/rls/**` | CI, lint/format, unit tests, RLS suite, documentation |
| Approved plan    | `docs/PLAN.md`                                                                                                                                                              | Read-only; changes require sign-off                             |

## Adding a migration

1. Create `supabase/migrations/<YYYYMMDDHHMMSS>_<slug>.sql` (UTC timestamp, snake_case slug). Migrations are forward-only — never edit one that has been applied to a shared environment.
2. Write the schema change, then in the same file:
   - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` and `... FORCE ROW LEVEL SECURITY;`
   - explicit `GRANT` statements for `authenticated` / `service_role` where needed;
   - `CREATE POLICY` for each allowed operation; absence of a policy means deny;
   - indexes for every foreign key and filter used by a real query;
   - constraints that must hold under concurrency (exclusion, unique, check) in the database, not only in the app.
3. Helpers go in the `app` schema as `SECURITY DEFINER` with a pinned `search_path`.
4. Apply locally: `npx supabase db reset`. Confirm the migration runs from an empty database, not just incrementally.
5. Add or extend an RLS test that asserts **deny** as well as allow for every role in the permission matrix (PLAN §3.2).
6. Commit the SQL. CI/CLI applies it; nobody runs DDL by hand against production.

## Adding an email template

1. Create `src/emails/<name>.tsx` using `@react-email/components`. Export a typed props interface — no optional-by-accident data.
2. Keep the body free of PII: reference plate, dates, days, decision, and an authenticated link. Never a balance, diagnosis, attachment or password.
3. Register the template in `src/emails/registry.ts` with a stable key and a subject builder. Subjects carry the `[CQST/…/YYYY/NNNN]` tag.
4. Provide the plain-text alternative explicitly; HTML is never the only part.
5. Include the signed action link from `src/server/services/action-token.ts` — never an unsigned query string.
6. Smoke-test rendering in `tests/unit/` (render to HTML, assert the reference and the link host), then send one real message through the dev mailbox before shipping.

## Definition of done

A change is done when all of these pass locally and in CI:

- [ ] `npm run typecheck` — no errors, no new `any`.
- [ ] `npm run lint` — no errors; warnings reviewed.
- [ ] `npm test` — unit suite green, new behaviour covered.
- [ ] RLS test — allow **and** deny cases for the affected tables/roles.
- [ ] `npm run build` — production build succeeds with placeholder env.
- [ ] `npm run test:e2e:list` — the Playwright specs compile with no server or database.
- [ ] If a critical flow changed, `npm run test:e2e` against a seeded local stack ([docs/E2E.md](./docs/E2E.md)).
- [ ] No secret, token, raw `.eml` or personal data added to the repository or to an email body.
- [ ] Docs updated if behaviour, env vars, scripts or schema changed.

The E2E harness is wired: `playwright.config.ts` and `tests/e2e/` cover the eight critical flows. Do not treat the E2E gate as green without an actual run against a seeded stack; `--list` only proves the specs load.

## Local quality loop

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e:list   # no server needed
npm run test:e2e        # needs `supabase start` + `supabase db reset`
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
