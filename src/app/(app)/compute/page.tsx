import type { Metadata } from 'next'
import Link from 'next/link'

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
        'id, ref, submitted_by, title, command_summary, working_directory, cpu_cores, gpu_count, memory_gb, estimated_hours, priority, status, scheduled_start, created_at',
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

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-sm border border-line bg-surface p-4">
          <p className="text-stamp text-gold-700">Batch job</p>
          <p className="mt-1 text-[13px] font-medium text-ink">Pueue queue — this form</p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-500">
            Best for training runs, sweeps and anything longer than a few minutes. It
            survives logout, waits for the GPU slot, enforces the fair-use caps and keeps
            a log and audit trail.
          </p>
        </div>
        <div className="rounded-sm border border-line bg-surface p-4">
          <p className="text-stamp text-gold-700">Interactive notebook</p>
          <p className="mt-1 text-[13px] font-medium text-ink">JupyterHub</p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-500">
            Best for exploring data, plotting and short experiments. It runs while the
            browser session is open; it is not queued and does not reserve the GPU.
          </p>
          <a
            href="http://172.18.72.31:8000"
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block text-[12px] font-medium text-ink underline underline-offset-4"
          >
            Open JupyterHub
          </a>
        </div>
        <div className="rounded-sm border border-line bg-surface p-4">
          <p className="text-stamp text-gold-700">Interactive shell</p>
          <p className="mt-1 text-[13px] font-medium text-ink">SSH + tmux</p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-500">
            Full control of the machine under your role account. Use tmux for long work so
            a dropped connection does not kill it.
          </p>
          <Link
            href="/guide/server/ssh"
            className="mt-2 inline-block text-[12px] font-medium text-ink underline underline-offset-4"
          >
            SSH guide
          </Link>
        </div>
      </section>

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
                    <p className="mt-0.5 font-mono text-[11px] text-ink-400">
                      in {job.working_directory ?? 'the role account home'}
                    </p>
                    {job.status === 'completed' && job.working_directory ? (
                      <p className="mt-1 font-mono text-[11px] text-ink-500">
                        Download: rsync -av &lt;account&gt;@172.18.72.31:
                        {job.working_directory}/ ./
                      </p>
                    ) : null}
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
