'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { queueAndSendEmail } from '@/server/email/queue'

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

  // Notify assignee or group
  if (parsed.data.assignedTo || parsed.data.groupId) {
    try {
      const admin = createAdminClient()
      const emails: Array<{ email: string; name: string }> = []
      if (parsed.data.assignedTo) {
        const { data: u } = await admin
          .from('profiles')
          .select('email, full_name')
          .eq('id', parsed.data.assignedTo)
          .maybeSingle()
        if (u?.email) emails.push({ email: u.email, name: u.full_name })
      }
      if (parsed.data.groupId) {
        const { data: members } = await admin
          .from('profiles')
          .select('email, full_name')
          .eq('group_id', parsed.data.groupId)
          .eq('status', 'active')
        for (const m of members ?? []) emails.push({ email: m.email, name: m.full_name })
      }
      if (emails.length > 0) {
        await queueAndSendEmail({
          to: emails,
          subject: `[CQST ${parsed.data.category.toUpperCase()}] ${parsed.data.title}`,
          template: 'workspace-task',
          entityType: 'workspace_task',
          entityId: data.id,
          text: `${session.fullName} posted a ${parsed.data.category}: ${parsed.data.title}\n\nOpen Tasks: ${env.appUrl}/tasks`,
          html: `<p><strong>${escapeHtml(session.fullName)}</strong> posted a <strong>${escapeHtml(parsed.data.category)}</strong>: ${escapeHtml(parsed.data.title)}</p><p><a href="${env.appUrl}/tasks">Open Kanban &amp; Todo Board</a></p>`,
        })
      }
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
  const { error } = await supabase
    .from('workspace_tasks')
    .update({
      status: parsed.data.status ?? undefined,
      submission_note: parsed.data.submissionNote ?? undefined,
      submission_url: parsed.data.submissionUrl ?? undefined,
      submitted_at: parsed.data.submissionNote || parsed.data.submissionUrl
        ? new Date().toISOString()
        : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.taskId)

  if (error) return { ok: false, message: error.message }

  revalidatePath('/tasks')
  return { ok: true }
}
