/**
 * Announcement vocabulary. The values mirror the check constraints in
 * `supabase/migrations/0001_schema.sql`; the forms and the action both read
 * from here so a typo cannot reach the database.
 */

export const ANNOUNCEMENT_KIND_VALUES = ['news', 'notice', 'urgent'] as const

export type AnnouncementKind = (typeof ANNOUNCEMENT_KIND_VALUES)[number]

export const ANNOUNCEMENT_KINDS: ReadonlyArray<{
  value: AnnouncementKind
  label: string
}> = [
  { value: 'news', label: 'News' },
  { value: 'notice', label: 'Notice' },
  { value: 'urgent', label: 'Urgent' },
]

export function announcementKindLabel(kind: string): string {
  // A platform changelog is published only from the platform console (0053);
  // it is deliberately absent from ANNOUNCEMENT_KINDS so no author form
  // offers it, but the reader should still label it.
  if (kind === 'changelog') return 'Platform changelog'
  return ANNOUNCEMENT_KINDS.find((entry) => entry.value === kind)?.label ?? 'Announcement'
}

export const AUDIENCE_VALUES = [
  'all',
  'advisees',
  'phd',
  'mtech',
  'postdoc',
  'prof',
  'office',
  'project_staff',
] as const

export type AudiencePreset = (typeof AUDIENCE_VALUES)[number]

export const AUDIENCES: ReadonlyArray<{
  value: AudiencePreset
  label: string
}> = [
  { value: 'all', label: 'Everyone at the centre' },
  { value: 'advisees', label: 'My advisees' },
  { value: 'phd', label: 'PhD scholars' },
  { value: 'mtech', label: 'M.Tech (Research) scholars' },
  { value: 'postdoc', label: 'Postdoctoral fellows' },
  { value: 'prof', label: 'Faculty' },
  { value: 'office', label: 'Office staff' },
  { value: 'project_staff', label: 'Project staff' },
]

/**
 * `announcements.audience` admits `all | role | advisor_group | project | list`.
 * Role presets store `role` and `createAnnouncement` records the exact role in
 * `announcement_targets`; `advisees` stores `advisor_group`.
 */
export function audienceColumn(preset: AudiencePreset): string {
  if (preset === 'all') return 'all'
  if (preset === 'advisees') return 'advisor_group'
  return 'role'
}

export function audienceLabel(
  column: string,
  preset: AudiencePreset | null = null,
): string {
  if (preset) {
    return AUDIENCES.find((entry) => entry.value === preset)?.label ?? 'Selected roles'
  }
  if (column === 'all') return 'Everyone at the centre'
  if (column === 'project') return 'Project staff'
  if (column === 'role') return 'Selected roles'
  if (column === 'advisor_group') return 'Advisor groups'
  if (column === 'list') return 'Named list'
  return 'Invited audience'
}

/** Narrow a stored target value back to a preset, so the label stays exact. */
export function presetFromTarget(value: string | null): AudiencePreset | null {
  if (!value) return null
  return AUDIENCE_VALUES.find((preset) => preset === value) ?? null
}

export const ANNOUNCEMENT_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
  archived: 'Archived',
}

const ANNOUNCEMENT_ERRORS: Record<string, string> = {
  'not-found': 'That announcement could not be found.',
  'not-allowed': 'You do not have permission to manage that announcement.',
  archived: 'An archived announcement cannot be published again.',
  failed: 'That change could not be saved. Try again.',
}

export function announcementError(code: string | undefined): string | null {
  if (!code) return null
  return ANNOUNCEMENT_ERRORS[code] ?? ANNOUNCEMENT_ERRORS['failed'] ?? null
}
