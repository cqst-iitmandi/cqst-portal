/**
 * Pure mapping for the public onboarding pickers.
 *
 * `/join` is reachable without a session, so the page must not serialise the
 * faculty, group or project registers into the RSC payload (audit 08 §2). The
 * route handler serves these minimal shapes only:
 *
 *   - faculty: `id` + display name, enough to choose a guide;
 *   - groups:  `id` + name, only for the chosen guide;
 *   - projects: `id`, `code`, `title`, only for the chosen guide.
 *
 * Agency, PI ids, advisor ids and every contact field stay on the server. This
 * module has no Next or Supabase imports, so the mapping can be unit-tested and
 * shared by the route and its tests.
 */

export interface JoinFacultyOption {
  id: string
  fullName: string
}

export interface JoinGroupOption {
  id: string
  name: string
}

export interface JoinProjectOption {
  id: string
  code: string
  title: string
}

export interface JoinGuideOptions {
  groups: JoinGroupOption[]
  projects: JoinProjectOption[]
}

interface FacultyRow {
  id: string
  full_name: string | null
}

interface GroupRow {
  id: string
  name: string | null
  advisor_id: string | null
}

interface ProjectRow {
  id: string
  code: string | null
  title: string | null
  pi_id: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A guide id from the query string; anything else must not reach the database. */
export function isJoinGuideId(value: string | null): value is string {
  return value !== null && UUID.test(value)
}

/** id + display name only, deduplicated and alphabetised. */
export function toFacultyOptions(
  rows: readonly FacultyRow[] | null | undefined,
): JoinFacultyOption[] {
  const byId = new Map<string, JoinFacultyOption>()
  for (const row of rows ?? []) {
    const fullName = row.full_name?.trim()
    if (!row.id || !fullName) continue
    byId.set(row.id, { id: row.id, fullName })
  }
  return [...byId.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'en'))
}

/** The chosen guide's groups and projects, with internal columns dropped. */
export function toGuideOptions(
  groups: readonly GroupRow[] | null | undefined,
  projects: readonly ProjectRow[] | null | undefined,
  guideId: string,
): JoinGuideOptions {
  return {
    groups: (groups ?? [])
      .filter((group) => group.advisor_id === guideId && Boolean(group.name?.trim()))
      .map((group) => ({ id: group.id, name: group.name?.trim() ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en')),
    projects: (projects ?? [])
      .filter(
        (project) =>
          project.pi_id === guideId &&
          Boolean(project.code?.trim() || project.title?.trim()),
      )
      .map((project) => ({
        id: project.id,
        code: project.code?.trim() ?? '',
        title: project.title?.trim() ?? '',
      }))
      .sort((a, b) => a.code.localeCompare(b.code, 'en')),
  }
}
