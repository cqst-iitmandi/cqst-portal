'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  groupMemberRecipients,
  profileRecipient,
  profileRecipients,
  projectMemberRecipients,
  sendPortalEmail,
  type PortalRecipient,
} from '@/server/email/notify'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const createTaskSchema = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(4000).optional(),
  category: z.enum(['task', 'deadline', 'submission', 'reading', 'assignment']).default('task'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  dueAt: z.string().optional(),
  groupId: z.string().regex(UUID).optional(),
  projectId: z.string().regex(UUID).optional(),
  assignedTo: z.string().regex(UUID).optional(),
})

const updateTaskSchema = z.object({
  taskId: z.string().regex(UUID),
  status: z.enum(['todo', 'in_progress', 'review', 'done']).optional(),
  submissionNote: z.string().trim().max(2000).optional(),
  submissionUrl: z.string().trim().max(1000).optional(),
})

export async function createWorkspaceTaskAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = createTaskSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid task.' }
  }

  // Only prof/office/chair/super_admin can assign group/project-wide deadlines
  const isStaff = hasAnyRole(session.roles, ['prof', 'office', 'chair', 'super_admin'])
  if ((parsed.data.groupId || parsed.data.projectId || parsed.data.assignedTo) && !isStaff) {
    // Allow assigning to self
    if (parsed.data.assignedTo !== session.id) {
      return { ok: false, message: 'Only faculty, office, or chair can assign tasks to groups or others.' }
    }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('workspace_tasks')
    .insert({
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      category: parsed.data.category,
      priority: parsed.data.priority,
      status: 'todo',
      due_at: parsed.data.dueAt ? new Date(parsed.data.dueAt).toISOString() : null,
      group_id: parsed.data.groupId ?? null,
      project_id: parsed.data.projectId ?? null,
      assigned_to: parsed.data.assignedTo ?? null,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not create task.' }
  }

  // Notify the assignee, the group, or the project team. A task assigned to
  // yourself needs no mail.
  if (parsed.data.assignedTo || parsed.data.groupId || parsed.data.projectId) {
    try {
      const [direct, group, project] = await Promise.all([
        profileRecipients(
          parsed.data.assignedTo ? [parsed.data.assignedTo] : [],
        ),
        parsed.data.groupId
          ? groupMemberRecipients(parsed.data.groupId)
          : Promise.resolve<PortalRecipient[]>([]),
        parsed.data.projectId
          ? projectMemberRecipients(parsed.data.projectId)
          : Promise.resolve<PortalRecipient[]>([]),
      ])

      const recipients = [...direct, ...group, ...project].filter(
        (recipient) => recipient.id !== session.id,
      )

      await sendPortalEmail({
        to: recipients.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `[CQST Task] ${parsed.data.title}`,
        eyebrow: `New ${parsed.data.category}`,
        paragraphs: [
          `${session.fullName} posted a ${parsed.data.category}: "${parsed.data.title}".`,
          `Priority: ${parsed.data.priority}.`,
          ...(parsed.data.dueAt
            ? [`Due: ${new Date(parsed.data.dueAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST.`]
            : []),
          ...(parsed.data.description ? [`Details: ${parsed.data.description}`] : []),
        ],
        action: { label: 'Open task board', path: '/tasks' },
        template: 'workspace-task',
        entityType: 'workspace_task',
        entityId: data.id,
      })
    } catch {
      // Best-effort email.
    }
  }

  revalidatePath('/tasks')
  return { ok: true, id: data.id }
}

export async function updateWorkspaceTaskAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = updateTaskSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid update.' }
  }

  const supabase = await createClient()
  const { data: task } = await supabase
    .from('workspace_tasks')
    .select('id, title, status, created_by, assigned_to')
    .eq('id', parsed.data.taskId)
    .maybeSingle()

  if (!task) return { ok: false, message: 'That task could not be found.' }

  const submitted =
    Boolean(parsed.data.submissionNote) || Boolean(parsed.data.submissionUrl)

  const { error } = await supabase
    .from('workspace_tasks')
    .update({
      status: parsed.data.status ?? undefined,
      submission_note: parsed.data.submissionNote ?? undefined,
      submission_url: parsed.data.submissionUrl ?? undefined,
      submitted_at: submitted ? new Date().toISOString() : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.taskId)

  if (error) return { ok: false, message: error.message }

  // The person who set the task hears a status change or a submission.
  try {
    const statusChanged = parsed.data.status !== undefined && parsed.data.status !== task.status
    if ((statusChanged || submitted) && task.created_by !== session.id) {
      const creator = await profileRecipient(task.created_by)
      await sendPortalEmail({
        to: creator ? [{ email: creator.email, name: creator.name }] : [],
        subject: `[CQST Task] ${task.title}`,
        eyebrow: submitted ? 'Task submission' : 'Task status',
        paragraphs: [
          submitted
            ? `A submission was added to the task "${task.title}".`
            : `The task "${task.title}" moved to ${parsed.data.status?.replace('_', ' ') ?? task.status}.`,
          ...(statusChanged && submitted
            ? [`New status: ${parsed.data.status?.replace('_', ' ') ?? task.status}.`]
            : []),
        ],
        action: { label: 'Open task board', path: '/tasks' },
        template: 'workspace-task-update',
        entityType: 'workspace_task',
        entityId: task.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath('/tasks')
  return { ok: true }
}
