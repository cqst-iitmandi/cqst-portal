/**
 * Calendar vocabulary, shared by the forms (client), the pages (server) and the
 * actions. Keeping it in one place means the check constraints in
 * `supabase/migrations/0001_schema.sql` and the UI can never disagree.
 */

export const EVENT_KIND_VALUES = [
  'talk',
  'seminar',
  'defence',
  'workshop',
  'conference',
  'meeting',
  'holiday',
  'exam',
  'other',
] as const

export type EventKind = (typeof EVENT_KIND_VALUES)[number]

export const EVENT_KINDS: ReadonlyArray<{ value: EventKind; label: string }> = [
  { value: 'talk', label: 'Talk' },
  { value: 'seminar', label: 'Seminar' },
  { value: 'defence', label: 'Defence' },
  { value: 'workshop', label: 'Workshop' },
  { value: 'conference', label: 'Conference' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'holiday', label: 'Holiday' },
  { value: 'exam', label: 'Exam' },
  { value: 'other', label: 'Other' },
]

export function eventKindLabel(kind: string): string {
  return EVENT_KINDS.find((entry) => entry.value === kind)?.label ?? 'Event'
}

export const AUDIENCE_VALUES = ['all', 'public', 'phd', 'prof', 'office', 'project_staff'] as const

export type AudiencePreset = (typeof AUDIENCE_VALUES)[number]

export const AUDIENCES: ReadonlyArray<{
  value: AudiencePreset
  label: string
}> = [
  { value: 'all', label: 'Everyone at the centre' },
  { value: 'public', label: 'Public — anyone with the link' },
  { value: 'phd', label: 'PhD scholars' },
  { value: 'prof', label: 'Faculty' },
  { value: 'office', label: 'Office staff' },
  { value: 'project_staff', label: 'Project staff' },
]

/**
 * `events.audience` admits the coarse vocabulary
 * `all | role | advisor_group | project | list` (0001_schema.sql), not role
 * keys. A single-role preset therefore stores `role`; the announcement action
 * records the exact role in `announcement_targets`, events have no such table.
 *
 * `public` is a distinct value: it is what `/events/[slug]` and the public
 * opt-in action filter on, so an internal audience can never leak onto the
 * public page. Migration `0031` adds `public` to the `events_audience` check.
 */
export function audienceColumn(preset: AudiencePreset): string {
  if (preset === 'all') return 'all'
  if (preset === 'public') return 'public'
  if (preset === 'project_staff') return 'project'
  return 'role'
}

/** Audiences that are visible outside the centre membership. */
export function isWideAudience(audience: string): boolean {
  return audience === 'all' || audience === 'public'
}

export const EVENT_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
  cancelled: 'Cancelled',
}

const EVENT_ERRORS: Record<string, string> = {
  'not-found': 'That event could not be found.',
  'not-allowed': 'You do not have permission to manage that event.',
  cancelled: 'A cancelled event cannot be published again.',
  failed: 'That change could not be saved. Try again.',
  'read-only': 'Only faculty and the office can create events.',
}

export function eventError(code: string | undefined): string | null {
  if (!code) return null
  return EVENT_ERRORS[code] ?? EVENT_ERRORS.failed ?? null
}
