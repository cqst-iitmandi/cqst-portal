import type { Metadata } from 'next'

import {
  KanbanBoard,
  NewTaskForm,
  type TaskCardItem,
} from '@/components/tasks/kanban-board'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import {
  isPersonalTaskVisibleTo,
  isSharedTask,
  sharedOrOwnedTaskFilter,
} from '@/lib/task-visibility'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Tasks & Kanban' }

export default async function TasksPage() {
  const session = await requirePageAccess('/tasks')
  const supabase = await createClient()
  const canAssign = hasAnyRole(session.roles, ['prof', 'office', 'chair', 'super_admin'])

  const [{ data: tasks }, { data: groups }, { data: projects }, { data: people }] =
    await Promise.all([
      supabase
        .from('workspace_tasks')
        .select(
          'id, title, description, category, status, priority, due_at, submission_note, submission_url, group_id, project_id, created_by, assigned_to',
        )
        // Office, chair and super_admin may select every task in the org, but
        // the board is not a place to read someone else's private todo: a
        // personal row is shown only to its creator or assignee (audit 08 §19
        // and the personal-task rule in `lib/task-visibility`).
        .or(sharedOrOwnedTaskFilter(session.id))
        .order('created_at', { ascending: false })
        .limit(200),
      canAssign
        ? supabase
            .from('prof_groups')
            .select('id, name')
            .order('name', { ascending: true })
        : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
      canAssign
        ? supabase
            .from('projects')
            .select('id, code, title')
            .order('code', { ascending: true })
        : Promise.resolve({
            data: [] as Array<{ id: string; code: string; title: string }>,
          }),
      canAssign
        ? supabase
            .from('directory')
            .select('id, full_name')
            .order('full_name', { ascending: true })
        : Promise.resolve({ data: [] as Array<{ id: string; full_name: string }> }),
    ])

  // Second gate: the filter already narrowed the read, and the predicate keeps
  // the rendered set correct even if a policy or a filter expression changes.
  const board: TaskCardItem[] = (tasks ?? [])
    .filter((task) => isPersonalTaskVisibleTo(task, session.id))
    .map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      category: task.category,
      status: task.status,
      priority: task.priority,
      due_at: task.due_at,
      submission_note: task.submission_note,
      submission_url: task.submission_url,
      personal: !isSharedTask(task),
    }))

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Research &amp; group management</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Todo &amp; Kanban Board
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Shared todo list and Kanban board for professors, research groups, projects, and
          office deadlines — tracking tasks, submissions, readings, and assignments.
        </p>
      </header>

      {session.status === 'active' ? (
        <NewTaskForm
          groups={groups ?? []}
          projects={projects ?? []}
          people={people ?? []}
          canAssign={canAssign}
        />
      ) : null}

      <KanbanBoard tasks={board} />
    </div>
  )
}
