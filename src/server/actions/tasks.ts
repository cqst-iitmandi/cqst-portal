'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { istStamp, parseIstLocalInput } from '@/lib/datetime'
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

import { actionEmailOrg, actionSubjectTag } from './email-org'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const createTaskSchema = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(4000).optional(),
  category: z
    .enum(['task', 'deadline', 'submission', 'reading', 'assignment'])
    .default('task'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  // A `datetime-local` value is the centre's wall clock: read it as IST, never
  // in the server's zone (audit 05 P1-1 / audit 08 §4).
  dueAt: z
    .string()
    .trim()
    .refine((value) => parseIstLocalInput(value) !== null, 'Enter a valid due date.')
    .optional(),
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

  // A scholar may only create a task for themselves. Group/project-wide
  // assignments are staff operations, and the database policy now checks that
  // the group/project is actually theirs.
  const isStaff = hasAnyRole(session.roles, ['prof', 'office', 'chair', 'super_admin'])
  if (!isStaff) {
    if (parsed.data.groupId || parsed.data.projectId) {
      return {
        ok: false,
        message: 'Only faculty, office, or chair can post a task to a group or project.',
      }
    }
    if (parsed.data.assignedTo && parsed.data.assignedTo !== session.id) {
      return { ok: false, message: 'You can only assign a task to yourself.' }
    }
  }

  const dueIso = parsed.data.dueAt ? parseIstLocalInput(parsed.data.dueAt) : null

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('workspace_tasks')
    .insert({
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      category: parsed.data.category,
      priority: parsed.data.priority,
      status: 'todo',
      due_at: dueIso,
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
        profileRecipients(parsed.data.assignedTo ? [parsed.data.assignedTo] : []),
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
      // A new task is written into the caller's active org (the `org_id`
      // default), so that org is the record's org for its first message.
      const mail = await actionEmailOrg({ orgId: session.orgId })

      await sendPortalEmail({
        to: recipients.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `${actionSubjectTag(mail.org, null)} Task: ${parsed.data.title}`,
        eyebrow: `New ${parsed.data.category}`,
        paragraphs: [
          `${session.fullName} posted a ${parsed.data.category}: "${parsed.data.title}".`,
          `Priority: ${parsed.data.priority}.`,
          ...(dueIso ? [`Due: ${istStamp(dueIso)} IST.`] : []),
          ...(parsed.data.description ? [`Details: ${parsed.data.description}`] : []),
        ],
        action: { label: 'Open task board', path: '/tasks' },
        orgId: mail.orgId,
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

  const isStaff = hasAnyRole(session.roles, ['prof', 'office', 'chair', 'super_admin'])
  if (task.created_by !== session.id && task.assigned_to !== session.id && !isStaff) {
    return { ok: false, message: 'You can only update a task that is yours.' }
  }

  const submitted =
    Boolean(parsed.data.submissionNote) || Boolean(parsed.data.submissionUrl)

  const { data: updated, error } = await supabase
    .from('workspace_tasks')
    .update({
      status: parsed.data.status ?? undefined,
      submission_note: parsed.data.submissionNote ?? undefined,
      submission_url: parsed.data.submissionUrl ?? undefined,
      submitted_at: submitted ? new Date().toISOString() : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.taskId)
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'The task could not be updated. Reload and retry.' }
  }

  // The person who set the task hears a status change or a submission.
  try {
    // `org_id` is not in the generated row type yet, so it is read separately
    // rather than widening the shared type file.
    const { data: orgRows } = await supabase
      .from('workspace_tasks')
      .select('id, org_id')
      .eq('id', task.id)
      .limit(1)
      .overrideTypes<{ id: string; org_id: string | null }[], { merge: false }>()
    const mail = await actionEmailOrg({ orgId: orgRows?.[0]?.org_id ?? session.orgId })
    const statusChanged =
      parsed.data.status !== undefined && parsed.data.status !== task.status
    if ((statusChanged || submitted) && task.created_by !== session.id) {
      const creator = await profileRecipient(task.created_by)
      await sendPortalEmail({
        to: creator ? [{ email: creator.email, name: creator.name }] : [],
        subject: `${actionSubjectTag(mail.org, null)} Task: ${task.title}`,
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
        orgId: mail.orgId,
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
