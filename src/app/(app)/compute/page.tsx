import type { Metadata } from 'next'

import {
  ComputeJobActions,
  ComputeManagerControls,
  SubmitComputeJobForm,
} from '@/components/compute/compute-client'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { readServerTelemetry } from '@/server/services/compute-telemetry'

export const metadata: Metadata = { title: 'HPC Compute Jobs' }

export default async function ComputePage() {
  const session = await requirePageAccess('/compute')
  const supabase = await createClient()
  const isManager = hasAnyRole(session.roles, ['resources_manager', 'super_admin'])

  const [{ data: jobs }, telemetry] = await Promise.all([
    supabase
      .from('compute_jobs')
      .select(
        'id, ref, submitted_by, title, command_summary, cpu_cores, gpu_count, memory_gb, estimated_hours, priority, status, scheduled_start, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(100),
    readServerTelemetry(),
  ])

  const rows = jobs ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Shared GPU Workstation</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          HPC Computation Jobs
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Submit, schedule, and monitor CPU/GPU workloads on the shared compute server
          (AMD EPYC 9534 128 threads, 30 GiB RAM, NVIDIA RTX A1000 8 GB) via Pueue
          fair-use queues.
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-sm border border-line bg-surface p-3.5">
          <p className="text-stamp text-ink-400">Host</p>
          <p className="mt-1 font-mono text-[13px] text-ink">
            {telemetry.host} ({telemetry.onTargetServer ? 'Live' : 'Remote'})
          </p>
        </div>
        <div className="rounded-sm border border-line bg-surface p-3.5">
          <p className="text-stamp text-ink-400">CPU Load (1m)</p>
          <p className="tnum mt-1 font-mono text-[13px] text-ink">
            {telemetry.loadAvg1m} / {telemetry.cpuCount} threads
          </p>
        </div>
        <div className="rounded-sm border border-line bg-surface p-3.5">
          <p className="text-stamp text-ink-400">RAM Free</p>
          <p className="tnum mt-1 font-mono text-[13px] text-ink">
            {telemetry.memFreeGb} / {telemetry.memTotalGb} GB
          </p>
        </div>
        <div className="rounded-sm border border-line bg-surface p-3.5">
          <p className="text-stamp text-ink-400">GPU (RTX A1000)</p>
          <p className="tnum mt-1 font-mono text-[13px] text-ink">
            {telemetry.gpu.available
              ? `${telemetry.gpu.vramUsedMb}/${telemetry.gpu.vramTotalMb} MiB (${telemetry.gpu.utilizationPct}%)`
              : '8188 MiB · Ready'}
          </p>
        </div>
      </section>

      {session.status === 'active' ? <SubmitComputeJobForm /> : null}

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">Job queue ({rows.length})</h2>
        <div className="divide-y divide-line rounded-sm border border-line bg-surface">
          {rows.map((job) => {
            const canCancel =
              (job.submitted_by === session.id || isManager) &&
              (job.status === 'queued' || job.status === 'scheduled' || job.status === 'running')

            return (
              <div key={job.id} className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] text-ink-400">
                      {job.ref ?? job.id.slice(0, 8)} · {job.cpu_cores} CPU · {job.gpu_count} GPU ·{' '}
                      {job.memory_gb} GB · {job.estimated_hours} h ({job.priority})
                    </p>
                    <p className="mt-0.5 text-[14px] font-medium text-ink">{job.title}</p>
                    <p className="mt-0.5 font-mono text-[12px] text-ink-500">
                      {job.command_summary}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {isManager ? (
                      <ComputeManagerControls jobId={job.id} currentStatus={job.status} />
                    ) : null}
                    <StatusStamp
                      variant={
                        job.status === 'completed'
                          ? 'approved'
                          : job.status === 'failed' || job.status === 'cancelled'
                            ? 'rejected'
                            : job.status === 'running' || job.status === 'scheduled'
                              ? 'info'
                              : 'pending'
                      }
                    >
                      {job.status}
                    </StatusStamp>
                  </div>
                </div>
                <ComputeJobActions jobId={job.id} canCancel={canCancel} />
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
