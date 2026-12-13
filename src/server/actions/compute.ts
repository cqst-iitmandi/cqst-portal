'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { istStamp, parseIstLocalInput } from '@/lib/datetime'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  computeManagerRecipients,
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COMPUTE_MANAGERS = ['resources_manager', 'super_admin'] as const

// Enforces the CQST Workstation 75% fair-use ceiling (128 threads -> 96, 30 GB RAM -> 22 GB, 1x RTX A1000 8 GB)
const submitJobSchema = z.object({
  title: z.string().trim().min(3).max(200),
  commandSummary: z.string().trim().min(3).max(2000),
  resourceId: z.string().regex(UUID).optional(),
  cpuCores: z.coerce
    .number()
    .int()
    .min(1)
    .max(96, 'Max 96 CPU cores (75% fair-use cap on 128 threads).')
    .default(8),
  gpuCount: z.coerce
    .number()
    .int()
    .min(0)
    .max(1, 'This workstation has 1 NVIDIA RTX A1000 (8 GB).')
    .default(0),
  memoryGb: z.coerce
    .number()
    .int()
    .min(1)
    .max(22, 'Max 22 GB RAM (75% fair-use cap on 30 GiB).')
    .default(8),
  estimatedHours: z.coerce.number().positive().max(720).default(2),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
})

const scheduleJobSchema = z.object({
  jobId: z.string().regex(UUID),
  status: z.enum(['queued', 'scheduled', 'running', 'completed', 'failed', 'cancelled']),
  // `datetime-local` values are the centre's wall clock; parse them as IST so a
  // "09:00" schedule dispatches at 09:00 IST (audit 08 §4).
  scheduledStart: z
    .string()
    .refine((v) => parseIstLocalInput(v) !== null, 'Invalid scheduled start.')
    .optional(),
  scheduledEnd: z
    .string()
    .refine((v) => parseIstLocalInput(v) !== null, 'Invalid scheduled end.')
    .optional(),
  managerNote: z.string().trim().max(1000).optional(),
})

export async function submitComputeJobAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = submitJobSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Invalid job parameters.',
    }
  }

  const supabase = await createClient()
  const ref = `JOB-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`

  const { data, error } = await supabase
    .from('compute_jobs')
    .insert({
      ref,
      submitted_by: session.id,
      resource_id: parsed.data.resourceId ?? null,
      title: parsed.data.title,
      command_summary: parsed.data.commandSummary,
      cpu_cores: parsed.data.cpuCores,
      gpu_count: parsed.data.gpuCount,
      memory_gb: parsed.data.memoryGb,
      estimated_hours: parsed.data.estimatedHours,
      priority: parsed.data.priority,
      status: 'queued',
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not submit computation job.' }
  }

  // The compute managers schedule the workstation; they need the queue.
  try {
    const managers = await computeManagerRecipients()
    const submitter = await profileRecipient(session.id)
    await sendPortalEmail({
      to: managers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `[CQST/${ref}] Compute job queued`,
      eyebrow: 'Compute queue',
      reference: ref,
      paragraphs: [
        `${submitter?.name ?? 'A CQST member'} submitted "${parsed.data.title}".`,
        `Requested: ${parsed.data.cpuCores} CPU cores, ${parsed.data.gpuCount} GPU, ${parsed.data.memoryGb} GB RAM, about ${parsed.data.estimatedHours} h.`,
        'It is waiting to be scheduled.',
      ],
      action: { label: 'Open compute queue', path: '/compute' },
      template: 'compute-submitted',
      entityType: 'compute_job',
      entityId: data.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath('/compute')
  return { ok: true, id: data.id }
}

export async function updateComputeJobAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = scheduleJobSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid update.' }
  }

  const isManager = hasAnyRole(session.roles, COMPUTE_MANAGERS)
  if (!isManager && parsed.data.status !== 'cancelled') {
    return {
      ok: false,
      message:
        'Only a Resources Manager or Super Admin can schedule or update compute jobs.',
    }
  }

  const supabase = await createClient()
  const nowIso = new Date().toISOString()
  const scheduledStartIso = parsed.data.scheduledStart
    ? parseIstLocalInput(parsed.data.scheduledStart)
    : null
  const scheduledEndIso = parsed.data.scheduledEnd
    ? parseIstLocalInput(parsed.data.scheduledEnd)
    : null

  const { data: job } = await supabase
    .from('compute_jobs')
    .select('id, ref, title, submitted_by, status')
    .eq('id', parsed.data.jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'That compute job could not be found.' }
  if (!isManager && job.submitted_by !== session.id) {
    return { ok: false, message: 'You can only change your own compute job.' }
  }

  const { data: changed, error } = await supabase
    .from('compute_jobs')
    .update({
      status: parsed.data.status,
      scheduled_start: scheduledStartIso ?? undefined,
      scheduled_end: scheduledEndIso ?? undefined,
      assigned_manager: isManager ? session.id : undefined,
      manager_note: parsed.data.managerNote ?? undefined,
      started_at: parsed.data.status === 'running' ? nowIso : undefined,
      finished_at:
        parsed.data.status === 'completed' || parsed.data.status === 'failed'
          ? nowIso
          : undefined,
      updated_at: nowIso,
    })
    .eq('id', parsed.data.jobId)
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!changed || changed.length === 0) {
    return { ok: false, message: 'The job could not be updated. Reload and retry.' }
  }

  // The submitter hears every scheduling or status change on their job.
  if (job && job.submitted_by !== session.id) {
    try {
      const submitter = await profileRecipient(job.submitted_by)
      const refLabel = job.ref ?? job.id.slice(0, 8).toUpperCase()
      const schedule =
        scheduledStartIso || scheduledEndIso
          ? `Scheduled window: ${
              scheduledStartIso ? istStamp(scheduledStartIso) : 'as set'
            } to ${scheduledEndIso ? istStamp(scheduledEndIso) : 'as set'} IST.`
          : null

      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: `[CQST/${refLabel}] Compute job ${parsed.data.status}`,
        eyebrow: 'Compute job',
        reference: refLabel,
        paragraphs: [
          `Your compute job "${job.title}" is now ${parsed.data.status}.`,
          ...(schedule ? [schedule] : []),
          ...(parsed.data.managerNote
            ? [`Manager note: ${parsed.data.managerNote}`]
            : []),
        ],
        action: { label: 'Open compute queue', path: '/compute' },
        template: 'compute-status',
        entityType: 'compute_job',
        entityId: job.id,
      })
    } catch {
      // Notifications are best-effort.
    }
  }

  if (parsed.data.status === 'running' || parsed.data.status === 'scheduled') {
    const { data: job } = await supabase
      .from('compute_jobs')
      .select('id, ref, command_summary, cpu_cores, gpu_count, submitted_by')
      .eq('id', parsed.data.jobId)
      .maybeSingle()
    if (job) {
      const { dispatchToPueue, runnerAccountForRoles } =
        await import('@/server/services/compute-runner')

      // The runner identity is derived from the submitter's live roles. The
      // stored column is not trusted: a submitter could otherwise edit it and
      // have their command executed as a shared professor account.
      const { data: roles } = await supabase
        .from('user_roles')
        .select('role_key')
        .eq('user_id', job.submitted_by)
      const account = runnerAccountForRoles((roles ?? []).map((row) => row.role_key))

      const dispatch = await dispatchToPueue({
        ref: job.ref ?? parsed.data.jobId.slice(0, 8),
        command: job.command_summary,
        cpuCores: job.cpu_cores,
        gpuCount: job.gpu_count,
        account,
      })

      await supabase
        .from('compute_jobs')
        .update({
          runner_account: account,
          pueue_task_id: dispatch.pueueTaskId ?? null,
          dispatch_error: dispatch.dispatched ? null : dispatch.note,
          status: dispatch.dispatched ? undefined : 'scheduled',
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)

      if (!dispatch.dispatched) {
        revalidatePath('/compute')
        return { ok: false, message: `Job saved but not dispatched: ${dispatch.note}` }
      }
    }
  }

  revalidatePath('/compute')
  return { ok: true }
}

export async function cancelComputeJobAction(
  jobId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!UUID.test(jobId)) {
    return { ok: false, message: 'Invalid job ID.' }
  }

  const supabase = await createClient()
  const { data: job } = await supabase
    .from('compute_jobs')
    .select('id, ref, submitted_by, status, runner_account')
    .eq('id', jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'Job not found.' }
  const isManager = hasAnyRole(session.roles, COMPUTE_MANAGERS)
  if (job.submitted_by !== session.id && !isManager) {
    return { ok: false, message: 'You can only cancel your own jobs.' }
  }

  const { error } = await supabase
    .from('compute_jobs')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', job.id)

  if (error) return { ok: false, message: error.message }

  if (job.ref) {
    const { killPueueTask, runnerAccountForRoles } =
      await import('@/server/services/compute-runner')
    const { data: roles } = await supabase
      .from('user_roles')
      .select('role_key')
      .eq('user_id', job.submitted_by)
    const account = runnerAccountForRoles((roles ?? []).map((row) => row.role_key))
    await killPueueTask(job.ref, account).catch(() => {})
  }

  // A manager cancelling somebody else's job must tell the submitter.
  if (job.submitted_by !== session.id) {
    try {
      const submitter = await profileRecipient(job.submitted_by)
      const refLabel = job.ref ?? job.id.slice(0, 8).toUpperCase()
      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: `[CQST/${refLabel}] Compute job cancelled`,
        eyebrow: 'Compute job',
        reference: refLabel,
        paragraphs: ['Your compute job was cancelled by a compute manager.'],
        action: { label: 'Open compute queue', path: '/compute' },
        template: 'compute-status',
        entityType: 'compute_job',
        entityId: job.id,
      })
    } catch {
      // Notifications are best-effort.
    }
  }

  revalidatePath('/compute')
  return { ok: true }
}

export async function readComputeJobLogAction(
  jobId: string,
): Promise<{ ok: true; log: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!UUID.test(jobId)) {
    return { ok: false, message: 'Invalid job ID.' }
  }

  const supabase = await createClient()
  const { data: job } = await supabase
    .from('compute_jobs')
    .select('id, ref, manager_note, submitted_by, runner_account')
    .eq('id', jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'Job not found.' }

  const isManager = hasAnyRole(session.roles, COMPUTE_MANAGERS)
  if (job.submitted_by !== session.id && !isManager) {
    return { ok: false, message: 'You can only read the log of your own job.' }
  }

  const { readPueueLog, runnerAccountForRoles } =
    await import('@/server/services/compute-runner')
  const { data: roles } = await supabase
    .from('user_roles')
    .select('role_key')
    .eq('user_id', job.submitted_by)
  const account = runnerAccountForRoles((roles ?? []).map((row) => row.role_key))
  const pueueLog = await readPueueLog(job.ref ?? job.id.slice(0, 8), account)
  return {
    ok: true,
    log: job.manager_note ? `Manager note: ${job.manager_note}\n\n${pueueLog}` : pueueLog,
  }
}
