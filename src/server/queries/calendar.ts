import 'server-only'

import { unstable_cache } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'

import { sortCalendarItems } from '@/components/calendar/aggregate'
import { cacheKey, cachedJson } from '@/server/cache'
import {
  academicToItem,
  bookingToItem,
  claimCycleToItem,
  eventDraftToItem,
  eventToItem,
  hallBlockToItem,
  isAcademicItemVisibleTo,
  meetingToItem,
  officeRequestToItem,
  reviewCycleToItem,
  taskSourceFor,
  taskToItem,
  type CalendarViewer,
} from '@/components/calendar/mapping'
import type { CalendarItem } from '@/components/calendar/types'
import type { RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { sharedOrOwnedTaskFilter } from '@/lib/task-visibility'
import type { Database } from '@/types/database'

/**
 * One window of the unified calendar.
 *
 * Every read runs through the request-scoped user client, so RLS remains the
 * authority. On top of it the mapping applies the two choices the database is
 * not asked to make: academic items are targeted at a group or roles, and a
 * workspace task is personal unless the viewer is on the group or project.
 *
 * Cost of a month change (audit 08 §18): the window used to be a batch of
 * per-table reads followed by a serial project-code lookup. It is now one
 * parallel batch with no second round trip — the project codes join the batch,
 * the two reference tables (room and group names) are cached for five minutes
 * instead of being re-read on every arrow click, and the personal-task rule is
 * applied in SQL so staff stop downloading other people's private todos just to
 * drop them in the mapping. Visibility is unchanged: the same rows, read under
 * the same RLS.
 */
export interface CalendarWindow {
  /** First visible day, inclusive (`YYYY-MM-DD`). */
  startKey: string
  /** First day after the visible range. */
  endKey: string
  startIso: string
  endIso: string
}

export interface LoadCalendarOptions {
  viewerId: string
  roles: ReadonlyArray<RoleKey>
  /** Active org, for the reference-data cache key. */
  orgId?: string | null
  window: CalendarWindow
}

/** Display names for the two reference tables, keyed by row id. */
interface CalendarReference {
  groupNameById: Record<string, string>
  roomNameById: Record<string, string>
}

const EMPTY_REFERENCE: CalendarReference = {
  groupNameById: {},
  roomNameById: {},
}

/** Five minutes: a renamed group or room is not worth a per-render read. */
const REFERENCE_TTL_SECONDS = 300

function nameMap(
  rows: ReadonlyArray<{ id: string; name: string }> | null,
): Record<string, string> {
  const map: Record<string, string> = {}
  for (const row of rows ?? []) map[row.id] = row.name
  return map
}

/**
 * Reference data through the service role, inside a cache entry.
 *
 * The service role bypasses RLS, so both reads are pinned to the org the caller
 * is looking at (a research group is never visible outside its org, 0081;
 * `rooms_read` has the same shape). A platform super_admin has no active org and
 * gets the union. It is the only way to cache them at all: a user-scoped client
 * reads cookies, and a cached scope may not touch the request.
 */
async function readReferenceWithAdmin(orgId: string | null): Promise<CalendarReference> {
  const admin = createAdminClient()

  const [groups, rooms] = await Promise.all([
    orgId
      ? admin.from('prof_groups').select('id, name').eq('org_id', orgId)
      : admin.from('prof_groups').select('id, name'),
    orgId
      ? admin.from('rooms').select('id, name').eq('org_id', orgId)
      : admin.from('rooms').select('id, name'),
  ])

  if (groups.error) throw new Error('The calendar could not load group names.')
  if (rooms.error) throw new Error('The calendar could not load room names.')

  return {
    groupNameById: nameMap(groups.data),
    roomNameById: nameMap(rooms.data),
  }
}

/** The same two reads for an install with no secret key configured. */
async function readReferenceWithUserClient(
  supabase: SupabaseClient<Database>,
  orgId: string | null,
): Promise<CalendarReference> {
  const [groups, rooms] = await Promise.all([
    supabase.from('prof_groups').select('id, name'),
    orgId
      ? supabase.from('rooms').select('id, name').eq('org_id', orgId)
      : supabase.from('rooms').select('id, name'),
  ])

  if (groups.error || rooms.error) return EMPTY_REFERENCE

  return {
    groupNameById: nameMap(groups.data),
    roomNameById: nameMap(rooms.data),
  }
}

const loadReferenceCached = unstable_cache(
  async (orgKey: string) =>
    // Redis is the shared copy (every instance); unstable_cache still dedupes
    // within one request. Without Redis this is a direct read.
    cachedJson(cacheKey('calendar-reference', orgKey || 'all'), REFERENCE_TTL_SECONDS, () =>
      readReferenceWithAdmin(orgKey || null),
    ),
  ['calendar-reference-v1'],
  { revalidate: REFERENCE_TTL_SECONDS, tags: ['calendar-reference'] },
)

async function loadReference(
  supabase: SupabaseClient<Database>,
  orgId: string | null,
): Promise<CalendarReference> {
  try {
    return await loadReferenceCached(orgId ?? '')
  } catch {
    // A clone without a secret key, or a one-off failure reading the cache.
    // Fall back to the caller's own client rather than failing the month.
    return readReferenceWithUserClient(supabase, orgId)
  }
}

/** Tables added by the newest feature migration may not be present yet. */
function optionalRows<T>(
  result: { data: T[] | null; error: { code?: string } | null },
  label: string,
): T[] {
  if (!result.error) return result.data ?? []

  const code = result.error.code
  if (code === '42P01' || code === 'PGRST205') return []

  throw new Error(`The calendar could not load ${label}. Try again.`)
}

export async function loadCalendarItems({
  viewerId,
  roles,
  orgId = null,
  window,
}: LoadCalendarOptions): Promise<CalendarItem[]> {
  const supabase = await createClient()

  const [
    reference,
    { data: profile },
    { data: advisedGroups },
    { data: ledProjects },
    { data: memberships },
    { data: projectRows, error: projectError },
    { data: eventRows, error: eventError },
    // Drafts are shown only to the person who wrote them, and are labelled as
    // drafts rather than painted like a published event. They stay a separate
    // read: `app.can_view_event()` would also let office/chair through, and the
    // calendar has never shown another person's draft.
    { data: draftRows, error: draftError },
    { data: meetingRows, error: meetingError },
    { data: bookingRows, error: bookingError },
    { data: blockRows, error: blockError },
    { data: academicRows, error: academicError },
    { data: requestRows, error: requestError },
    { data: taskRows, error: taskError },
    reviewResult,
    claimResult,
  ] = await Promise.all([
    loadReference(supabase, orgId),
    supabase.from('profiles').select('group_id').eq('id', viewerId).maybeSingle(),
    supabase.from('prof_groups').select('id').eq('advisor_id', viewerId),
    supabase.from('projects').select('id').eq('pi_id', viewerId),
    supabase
      .from('project_members')
      .select('project_id')
      .eq('user_id', viewerId)
      .eq('status', 'active'),
    // Codes for the projects a group/project deadline may name. Read in the
    // batch rather than after it: the previous version paid a second round trip
    // for every month change. RLS limits the rows, and a code is only used for
    // a task the viewer can already see.
    supabase.from('projects').select('id, code'),
    supabase
      .from('events')
      .select('id, slug, title, kind, starts_at, ends_at, all_day, location')
      .eq('status', 'published')
      .lt('starts_at', window.endIso)
      .or(
        `ends_at.gte.${window.startIso},and(ends_at.is.null,starts_at.gte.${window.startIso})`,
      )
      .order('starts_at', { ascending: true })
      .limit(500),
    supabase
      .from('events')
      .select('id, slug, title, kind, starts_at, ends_at, all_day, location')
      .eq('status', 'draft')
      .eq('created_by', viewerId)
      .lt('starts_at', window.endIso)
      .or(
        `ends_at.gte.${window.startIso},and(ends_at.is.null,starts_at.gte.${window.startIso})`,
      )
      .order('starts_at', { ascending: true })
      .limit(200),
    supabase
      .from('meetings')
      .select('id, title, starts_at, ends_at, status, room_id, join_url')
      .eq('status', 'scheduled')
      .lt('starts_at', window.endIso)
      .gte('ends_at', window.startIso)
      .order('starts_at', { ascending: true })
      .limit(300),
    // The hall is part of centre life: a seminar planner must not have to open a
    // second screen to discover the room is taken. The directory view masks
    // another member's title, so the calendar shows "Hall booked" plus the room
    // and never the record detail (0059).
    supabase
      .from('hall_booking_directory')
      .select('id, requested_by, title, room_id, starts_at, ends_at, status')
      .in('status', ['requested', 'confirmed'])
      .lt('starts_at', window.endIso)
      .gte('ends_at', window.startIso)
      .order('starts_at', { ascending: true })
      .limit(400),
    // Maintenance and institute holds are not bookings and are tagged as such.
    supabase
      .from('room_blocks')
      .select('id, room_id, starts_at, ends_at, reason')
      .lt('starts_at', window.endIso)
      .gte('ends_at', window.startIso)
      .order('starts_at', { ascending: true })
      .limit(200),
    supabase
      .from('academic_calendar_items')
      .select(
        'id, item_type, title, description, starts_on, ends_on, target_group_id, target_roles',
      )
      .lt('starts_on', window.endKey)
      .gte('ends_on', window.startKey)
      .order('starts_on', { ascending: true })
      .limit(300),
    supabase
      .from('office_requests')
      .select('id, ref, title, category, status, needed_by')
      .not('needed_by', 'is', null)
      .gte('needed_by', window.startKey)
      .lt('needed_by', window.endKey)
      .order('needed_by', { ascending: true })
      .limit(300),
    supabase
      .from('workspace_tasks')
      .select(
        'id, title, category, priority, status, due_at, group_id, project_id, assigned_to, created_by',
      )
      .not('due_at', 'is', null)
      .gte('due_at', window.startIso)
      .lt('due_at', window.endIso)
      .neq('status', 'done')
      // A personal todo is not calendar material for anyone but its owner and
      // assignee; the mapping repeats the rule for the rows it keeps.
      .or(sharedOrOwnedTaskFilter(viewerId))
      .order('due_at', { ascending: true })
      .limit(400),
    supabase
      .from('review_cycles')
      .select('id, year, kind, closes_on')
      .gte('closes_on', window.startKey)
      .lt('closes_on', window.endKey)
      .order('closes_on', { ascending: true })
      .limit(20),
    supabase
      .from('claim_cycles')
      .select('id, year, closes_on')
      .gte('closes_on', window.startKey)
      .lt('closes_on', window.endKey)
      .order('closes_on', { ascending: true })
      .limit(20),
  ])

  if (
    projectError ||
    eventError ||
    draftError ||
    meetingError ||
    bookingError ||
    blockError ||
    academicError ||
    requestError ||
    taskError
  ) {
    throw new Error('The calendar could not be loaded. Try again.')
  }

  // Hall bookings on the calendar show who booked the room and why (requested
  // explicitly). The directory view is member-readable but masks other
  // bookings; enrich the visible window with the booking title/purpose and the
  // requester's directory name via the service client, scoped to these IDs.
  const bookingDetails = new Map<
    string,
    { title: string; purpose: string | null; requested_by: string }
  >()
  const requesterNameById = new Map<string, string>()
  const visibleBookings = bookingRows ?? []
  if (visibleBookings.length > 0) {
    const admin = createAdminClient()
    const bookingIds = visibleBookings.map((row) => row.id)
    const { data: detailRows } = await admin
      .from('hall_bookings')
      .select('id, title, purpose, requested_by')
      .in('id', bookingIds)
    for (const row of detailRows ?? []) bookingDetails.set(row.id, row)

    const requesterIds = [
      ...new Set([
        ...visibleBookings.map((row) => row.requested_by),
        ...(detailRows ?? []).map((row) => row.requested_by),
      ]),
    ]
    if (requesterIds.length > 0) {
      const { data: people } = await admin
        .from('profiles')
        .select('id, full_name')
        .in('id', requesterIds)
      for (const person of people ?? []) {
        requesterNameById.set(person.id, person.full_name)
      }
    }
  }

  const groupIds = new Set<string>()
  if (profile?.group_id) groupIds.add(profile.group_id)
  for (const group of advisedGroups ?? []) groupIds.add(group.id)

  const projectIds = new Set<string>()
  for (const project of ledProjects ?? []) projectIds.add(project.id)
  for (const membership of memberships ?? []) projectIds.add(membership.project_id)

  const viewer: CalendarViewer = { id: viewerId, roles, groupIds, projectIds }

  const projectCodeById = new Map(
    (projectRows ?? []).map((project) => [project.id, project.code]),
  )

  const eventItems: CalendarItem[] = [
    ...(eventRows ?? []).map(eventToItem),
    ...(draftRows ?? []).map(eventDraftToItem),
  ]

  const taskItems: CalendarItem[] = []
  for (const row of taskRows ?? []) {
    const source = taskSourceFor(row, viewer)
    if (!source) continue

    const sharedWith =
      source === 'group'
        ? row.group_id
          ? (reference.groupNameById[row.group_id] ?? 'Group')
          : row.project_id
            ? (projectCodeById.get(row.project_id) ?? 'Project')
            : null
        : null

    const item = taskToItem(row, source, sharedWith)
    if (item) taskItems.push(item)
  }

  const items: CalendarItem[] = [
    ...eventItems,
    ...(meetingRows ?? []).map((row) =>
      meetingToItem(
        row,
        row.room_id ? (reference.roomNameById[row.room_id] ?? 'Room') : null,
        row.join_url,
      ),
    ),
    ...visibleBookings.map((row) => {
      const detail = bookingDetails.get(row.id)
      const requesterId = detail?.requested_by ?? row.requested_by
      return bookingToItem(
        {
          ...row,
          title: detail?.title ?? row.title,
          purpose: detail?.purpose ?? null,
          requester_name: requesterNameById.get(requesterId) ?? null,
        },
        reference.roomNameById[row.room_id] ?? 'Room',
        viewer,
      )
    }),
    ...(blockRows ?? []).map((row) =>
      hallBlockToItem(row, reference.roomNameById[row.room_id] ?? 'Room'),
    ),
    ...(academicRows ?? [])
      .filter((row) => isAcademicItemVisibleTo(row, viewer))
      .map(academicToItem),
    ...(requestRows ?? [])
      .map(officeRequestToItem)
      .filter((item): item is CalendarItem => item !== null),
    ...taskItems,
    ...optionalRows(reviewResult, 'review windows').map(reviewCycleToItem),
    ...optionalRows(claimResult, 'claim windows').map(claimCycleToItem),
  ]

  return sortCalendarItems(items)
}
