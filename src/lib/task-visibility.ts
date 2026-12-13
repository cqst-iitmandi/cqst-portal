/**
 * Who may see a workspace task on the board.
 *
 * The database policy (`workspace_tasks_select`, 0045) lets office, chair and
 * super_admin select **every** task in their org. That is the right rule for
 * shared work — a class deadline or a group reading list — but it also hands
 * staff another person's private todo ("call the bank", "draft my thesis
 * chapter"), which has no operational purpose. The board therefore narrows the
 * read with one explicit rule:
 *
 *   a shared task (a group or a project) is visible on the board,
 *   a personal task (neither) only to its creator or its assignee.
 *
 * The same rule is expressed twice, deliberately: as a PostgREST filter so the
 * database returns fewer rows, and as a predicate so a row that slipped through
 * (a changed policy, a hand-written query) still cannot render. RLS is
 * unchanged, so this is a narrowing of the screen, not a new authority.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface TaskAudienceFields {
  group_id: string | null
  project_id: string | null
  created_by: string | null
  assigned_to: string | null
}

/** A task is shared when it belongs to a group or a project. */
export function isSharedTask(
  row: Pick<TaskAudienceFields, 'group_id' | 'project_id'>,
): boolean {
  return row.group_id !== null || row.project_id !== null
}

/** Personal rows survive only for their creator and their assignee. */
export function isPersonalTaskVisibleTo(
  row: Pick<TaskAudienceFields, 'group_id' | 'project_id' | 'created_by' | 'assigned_to'>,
  viewerId: string,
): boolean {
  if (isSharedTask(row)) return true
  return row.created_by === viewerId || row.assigned_to === viewerId
}

/**
 * The PostgREST `or` filter for the board read: shared rows plus the viewer's
 * own personal rows. Throws on a non-UUID viewer id rather than interpolating
 * an unchecked value into a filter expression.
 */
export function sharedOrOwnedTaskFilter(viewerId: string): string {
  if (!UUID.test(viewerId)) {
    throw new Error('sharedOrOwnedTaskFilter requires a user id')
  }

  return [
    'group_id.not.is.null',
    'project_id.not.is.null',
    `created_by.eq.${viewerId}`,
    `assigned_to.eq.${viewerId}`,
  ].join(',')
}
