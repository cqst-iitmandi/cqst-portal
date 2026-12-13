import 'server-only'

import { sortCalendarItems } from '@/components/calendar/aggregate'
import {
  academicToItem,
  claimCycleToItem,
  eventDraftToItem,
  eventToItem,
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
import { createClient } from '@/lib/supabase/server'

/**
 * One window of the unified calendar.
 *
 * Every read runs through the request-scoped user client, so RLS remains the
 * authority. On top of it the mapping applies the two choices the database is
 * not asked to make: academic items are targeted at a group or roles, and a
 * workspace task is personal unless the viewer is on the group or project.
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
  window: CalendarWindow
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
  window,
}: LoadCalendarOptions): Promise<CalendarItem[]> {
  const supabase = await createClient()

  const [
    { data: profile },
    { data: advisedGroups },
    { data: ledProjects },
    { data: memberships },
    { data: groupRows },
    { data: eventRows, error: eventError },
    { data: draftRows, error: draftError },
    { data: meetingRows, error: meetingError },
    { data: roomRows, error: roomError },
    { data: academicRows, error: academicError },
    { data: requestRows, error: requestError },
    { data: taskRows, error: taskError },
    reviewResult,
    claimResult,
  ] = await Promise.all([
    supabase.from('profiles').select('group_id').eq('id', viewerId).maybeSingle(),
    supabase.from('prof_groups').select('id').eq('advisor_id', viewerId),
    supabase.from('projects').select('id').eq('pi_id', viewerId),
    supabase
      .from('project_members')
      .select('project_id')
      .eq('user_id', viewerId)
      .eq('status', 'active'),
    supabase.from('prof_groups').select('id, name').limit(200),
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
    // Drafts are shown only to the person who wrote them, and are labelled as
    // drafts rather than painted like a published event.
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
    supabase.from('rooms').select('id, name'),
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
    eventError ||
    draftError ||
    meetingError ||
    roomError ||
    academicError ||
    requestError ||
    taskError
  ) {
    throw new Error('The calendar could not be loaded. Try again.')
  }

  const groupIds = new Set<string>()
  if (profile?.group_id) groupIds.add(profile.group_id)
  for (const group of advisedGroups ?? []) groupIds.add(group.id)

  const projectIds = new Set<string>()
  for (const project of ledProjects ?? []) projectIds.add(project.id)
  for (const membership of memberships ?? []) projectIds.add(membership.project_id)

  const viewer: CalendarViewer = { id: viewerId, roles, groupIds, projectIds }

  const groupNameById = new Map(
    (groupRows ?? []).map((group) => [group.id, group.name]),
  )

  const roomNameById = new Map((roomRows ?? []).map((room) => [room.id, room.name]))

  const taskRowsSafe = taskRows ?? []
  const taskProjectIds = [
    ...new Set(
      taskRowsSafe
        .map((task) => task.project_id)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ]

  const { data: projectRows } =
    taskProjectIds.length > 0
      ? await supabase.from('projects').select('id, code').in('id', taskProjectIds)
      : { data: [] as Array<{ id: string; code: string }> }

  const projectCodeById = new Map(
    (projectRows ?? []).map((project) => [project.id, project.code]),
  )

  const items: CalendarItem[] = [
    ...(eventRows ?? []).map(eventToItem),
    ...(draftRows ?? []).map(eventDraftToItem),
    ...(meetingRows ?? []).map((row) =>
      meetingToItem(
        row,
        row.room_id ? (roomNameById.get(row.room_id) ?? 'Room') : null,
        row.join_url,
      ),
    ),
    ...(academicRows ?? [])
      .filter((row) => isAcademicItemVisibleTo(row, viewer))
      .map(academicToItem),
    ...(requestRows ?? [])
      .map(officeRequestToItem)
      .filter((item): item is CalendarItem => item !== null),
    ...taskRowsSafe.flatMap((row): CalendarItem[] => {
      const source = taskSourceFor(row, viewer)
      if (!source) return []

      const sharedWith =
        source === 'group'
          ? row.group_id
            ? (groupNameById.get(row.group_id) ?? 'Group')
            : row.project_id
              ? (projectCodeById.get(row.project_id) ?? 'Project')
              : null
          : null

      const item = taskToItem(row, source, sharedWith)
      return item ? [item] : []
    }),
    ...optionalRows(reviewResult, 'review windows').map(reviewCycleToItem),
    ...optionalRows(claimResult, 'claim windows').map(claimCycleToItem),
  ]

  return sortCalendarItems(items)
}
