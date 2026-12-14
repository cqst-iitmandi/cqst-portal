'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { istStamp, parseIstLocalInput } from '@/lib/datetime'
import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasStrictAal2, AAL2_DENIAL } from '@/lib/authority'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  roleRecipients,
  sendPortalEmail,
} from '@/server/email/notify'
import { runnerAccountForRoles } from '@/server/services/compute-runner'

import { actionEmailOrg, actionSubjectTag } from './email-org'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COMPUTE_MANAGERS = ['resources_manager', 'super_admin'] as const

/** Rows one org's team scan may page through. */
const ORG_MEMBER_SCAN = 500

interface ManagerRecipient {
  id: string
  email: string
  name: string
}

/**
 * The compute managers who work one org's queue.
 *
 * `resources_manager` is a global secondary role, so membership of the org is
 * what scopes it; the platform super admin is kept because the compute policies
 * grant it global visibility (and it owns the workstation). Reading the role
 * table alone mailed every tenant's managers (audit 09 F2).
 */
async function computeManagersForOrg(orgId: string | null): Promise<ManagerRecipient[]> {
  const recipients = new Map<string, ManagerRecipient>()

  for (const person of await roleRecipients(['super_admin'])) {
    recipients.set(person.id, person)
  }

  if (!orgId) return [...recipients.values()]

  const admin = createAdminClient()
  const { data: members } = await admin
    .from('org_memberships')
    .select('user_id')
    .eq('org_id', orgId)
    .eq('status', 'active')
    .limit(ORG_MEMBER_SCAN)

  const memberIds = new Set((members ?? []).map((row) => row.user_id))
  if (memberIds.size === 0) return [...recipients.values()]

  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .eq('role_key', 'resources_manager')
    .limit(ORG_MEMBER_SCAN * 4)

  const now = Date.now()
  const managerIds = [
    ...new Set(
      (grants ?? [])
        .filter((grant) => grant.expires_at === null || Date.parse(grant.expires_at) > now)
        .map((grant) => grant.user_id)
        .filter((id) => memberIds.has(id)),
    ),
  ]

  if (managerIds.length === 0) return [...recipients.values()]

  const { data: profiles } = await admin
    .from('profiles')
    .select('id, email, full_name')
    .in('id', managerIds)
    .eq('status', 'active')

  for (const profile of profiles ?? []) {
    recipients.set(profile.id, {
      id: profile.id,
      email: profile.email,
      name: profile.full_name,
    })
  }

  return [...recipients.values()]
}

// Enforces the CQST Workstation 75% fair-use ceiling (128 threads -> 96, 30 GB RAM -> 22 GB, 1x RTX A1000 8 GB)
const submitJobSchema = z.object({
  title: z.string().trim().min(3).max(200),
  // The helper rejects a wrapped command over 2000 characters, and dispatch
  // prepends the cd/env prefix (~250 characters). Keep the user command under
  // 1700 so the prefix can never push a valid submission over the limit.
  commandSummary: z.string().trim().min(3).max(1700),
  workingDirectory: z.string().trim().max(300).optional(),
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

  // The job runs as the shared account matching the submitter's role. The
  // working directory is pinned to that account's home or NAS tree; a path from
  // another account would either fail or read files the caller cannot see.
  const account = runnerAccountForRoles(session.roles)
  const requestedDir =
    parsed.data.workingDirectory?.trim() || `/srv/cqst/jobs/${account}/${ref}`
  const workingDirectory = requestedDir.replace(/\/+$/, '')
  const allowedDir =
    workingDirectory === `/home/${account}` ||
    workingDirectory.startsWith(`/home/${account}/`) ||
    workingDirectory === `/srv/cqst/nas/${account}` ||
    workingDirectory.startsWith(`/srv/cqst/nas/${account}/`) ||
    workingDirectory === `/srv/cqst/jobs/${account}` ||
    workingDirectory.startsWith(`/srv/cqst/jobs/${account}/`)
  if (!allowedDir || workingDirectory.includes('..')) {
    return {
      ok: false,
      message: `Working directory must be under /home/${account}, /srv/cqst/nas/${account} or /srv/cqst/jobs/${account}.`,
    }
  }

  // A named resource must be one the submitter can actually see: `resource_id`
  // is a free UUID in the body and nothing in the insert policy ties it to the
  // caller's org (audit 09 F12).
  if (parsed.data.resourceId) {
    const { data: resource } = await supabase
      .from('resources')
      .select('id, active')
      .eq('id', parsed.data.resourceId)
      .maybeSingle()

    if (!resource || !resource.active) {
      return { ok: false, message: 'That resource is not available to you.' }
    }
  }

  const { data, error } = await supabase
    .from('compute_jobs')
    .insert({
      ref,
      submitted_by: session.id,
      resource_id: parsed.data.resourceId ?? null,
      title: parsed.data.title,
      command_summary: parsed.data.commandSummary,
      working_directory: workingDirectory,
      cpu_cores: parsed.data.cpuCores,
      gpu_count: parsed.data.gpuCount,
      memory_gb: parsed.data.memoryGb,
      estimated_hours: parsed.data.estimatedHours,
      priority: parsed.data.priority,
      status: 'queued',
    })
    .select('id, org_id')
    .single()

  if (error || !data) {
    if (error) {
      console.error('compute job insert failed:', error.code ?? 'unknown', error.message)
    }
    return { ok: false, message: 'Could not submit the computation job. Please try again.' }
  }

  // The compute managers schedule the workstation; they need the queue.
  try {
    const mail = await actionEmailOrg({ orgId: data.org_id ?? session.orgId })
    const managers = await computeManagersForOrg(mail.orgId)
    const submitter = await profileRecipient(session.id)
    await sendPortalEmail({
      to: managers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `${actionSubjectTag(mail.org, ref)} Compute job queued`,
      eyebrow: 'Compute queue',
      reference: ref,
      paragraphs: [
        `${submitter?.name ?? `A ${mail.memberLabel}`} submitted "${parsed.data.title}".`,
        `Requested: ${parsed.data.cpuCores} CPU cores, ${parsed.data.gpuCount} GPU, ${parsed.data.memoryGb} GB RAM, about ${parsed.data.estimatedHours} h.`,
        'It is waiting to be scheduled.',
      ],
      action: { label: 'Open compute queue', path: '/compute' },
      orgId: mail.orgId,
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

  // Scheduling or starting a job executes the submitter's command on the
  // workstation. `resources_manager` is not a "privileged" role for
  // `mfaRequired`, so an AAL1 password-only session would otherwise be enough
  // (audit 09 F6).
  if (isManager && !hasStrictAal2(session)) {
    return { ok: false, message: AAL2_DENIAL }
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
    .select('id, ref, title, submitted_by, status, org_id')
    .eq('id', parsed.data.jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'That compute job could not be found.' }
  if (!isManager && job.submitted_by !== session.id) {
    return { ok: false, message: 'You can only change your own compute job.' }
  }
  if (isManager && job.submitted_by !== session.id) {
    if (!job.org_id || !session.orgs.some((org) => org.id === job.org_id)) {
      return { ok: false, message: 'That job belongs to another organisation.' }
    }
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

  if (error) {
    console.error('compute job update failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The job could not be updated. Reload and try again.' }
  }
  if (!changed || changed.length === 0) {
    return { ok: false, message: 'The job could not be updated. Reload and retry.' }
  }

  // The submitter hears every scheduling or status change on their job.
  if (job && job.submitted_by !== session.id) {
    try {
      const submitter = await profileRecipient(job.submitted_by)
      const refLabel = job.ref ?? job.id.slice(0, 8).toUpperCase()
      const mail = await actionEmailOrg({ orgId: job.org_id ?? session.orgId })
      const schedule =
        scheduledStartIso || scheduledEndIso
          ? `Scheduled window: ${
              scheduledStartIso ? istStamp(scheduledStartIso) : 'as set'
            } to ${scheduledEndIso ? istStamp(scheduledEndIso) : 'as set'} IST.`
          : null

      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: `${actionSubjectTag(mail.org, refLabel)} Compute job ${parsed.data.status}`,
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
        orgId: mail.orgId,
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
      .select(
        'id, ref, command_summary, working_directory, cpu_cores, gpu_count, submitted_by',
      )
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
        workingDir: job.working_directory ?? undefined,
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
    .select('id, ref, submitted_by, status, runner_account, org_id')
    .eq('id', jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'Job not found.' }
  const isManager = hasAnyRole(session.roles, COMPUTE_MANAGERS)
  if (job.submitted_by !== session.id && !isManager) {
    return { ok: false, message: 'You can only cancel your own jobs.' }
  }
  if (isManager && job.submitted_by !== session.id) {
    // Stopping somebody else's job kills a running process on the workstation.
    if (!hasStrictAal2(session)) {
      return { ok: false, message: AAL2_DENIAL }
    }
    if (!job.org_id || !session.orgs.some((org) => org.id === job.org_id)) {
      return { ok: false, message: 'That job belongs to another organisation.' }
    }
  }

  const { error } = await supabase
    .from('compute_jobs')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', job.id)

  if (error) {
    console.error('compute job cancel failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The job could not be cancelled. Reload and try again.' }
  }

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
      const mail = await actionEmailOrg({ orgId: job.org_id ?? session.orgId })
      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: `${actionSubjectTag(mail.org, refLabel)} Compute job cancelled`,
        eyebrow: 'Compute job',
        reference: refLabel,
        paragraphs: ['Your compute job was cancelled by a compute manager.'],
        action: { label: 'Open compute queue', path: '/compute' },
        orgId: mail.orgId,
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
    .select('id, ref, manager_note, submitted_by, runner_account, org_id')
    .eq('id', jobId)
    .maybeSingle()

  if (!job) return { ok: false, message: 'Job not found.' }

  const isManager = hasAnyRole(session.roles, COMPUTE_MANAGERS)
  if (job.submitted_by !== session.id && !isManager) {
    return { ok: false, message: 'You can only read the log of your own job.' }
  }
  if (isManager && job.submitted_by !== session.id) {
    // A job log is the submitter's output; a manager reading it is a privileged
    // read of somebody else's work.
    if (!hasStrictAal2(session)) {
      return { ok: false, message: AAL2_DENIAL }
    }
    if (!job.org_id || !session.orgs.some((org) => org.id === job.org_id)) {
      return { ok: false, message: 'That job belongs to another organisation.' }
    }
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
