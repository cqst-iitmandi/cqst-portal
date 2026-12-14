'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  cancelComputeJobAction,
  readComputeJobLogAction,
  submitComputeJobAction,
  updateComputeJobAction,
} from '@/server/actions/compute'

const PRESETS = [
  {
    label: 'GPU Training / QML (RTX A1000 8 GB)',
    cpuCores: 8,
    gpuCount: 1,
    memoryGb: 12,
    estimatedHours: 4,
    command: '~/miniconda3/bin/python train.py',
  },
  {
    label: 'CPU Parallel Sweep (OpenMP/MPI)',
    cpuCores: 32,
    gpuCount: 0,
    memoryGb: 16,
    estimatedHours: 6,
    command: '~/miniconda3/bin/python sweep.py',
  },
  {
    label: 'Light Post-Processing',
    cpuCores: 4,
    gpuCount: 0,
    memoryGb: 4,
    estimatedHours: 1,
    command: 'python3 analyze.py',
  },
] as const

export function SubmitComputeJobForm() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [title, setTitle] = useState('')
  const [commandSummary, setCommandSummary] = useState('')
  const [workingDirectory, setWorkingDirectory] = useState('')
  const [cpuCores, setCpuCores] = useState(8)
  const [gpuCount, setGpuCount] = useState(0)
  const [memoryGb, setMemoryGb] = useState(8)
  const [estimatedHours, setEstimatedHours] = useState(2)
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal')
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  )

  function applyPreset(preset: (typeof PRESETS)[number]) {
    setCpuCores(preset.cpuCores)
    setGpuCount(preset.gpuCount)
    setMemoryGb(preset.memoryGb)
    setEstimatedHours(preset.estimatedHours)
    if (!commandSummary) setCommandSummary(preset.command)
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setNotice(null)
    startTransition(async () => {
      const res = await submitComputeJobAction({
        title,
        commandSummary,
        workingDirectory,
        cpuCores,
        gpuCount,
        memoryGb,
        estimatedHours,
        priority,
      })
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message })
        return
      }
      setTitle('')
      setCommandSummary('')
      setWorkingDirectory('')
      setNotice({
        tone: 'ok',
        text: 'Job queued for the resources manager. Once scheduled it runs under your role account in Pueue.',
      })
      router.refresh()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg text-ink">Submit HPC computation job</h2>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => applyPreset(p)}
              className="rounded-xs border border-line bg-paper px-2.5 py-1 text-[11px] text-ink hover:bg-gold-100"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Job title (e.g. VQE Circuit Simulation)"
          aria-label="Job title"
        />
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as typeof priority)}
          aria-label="Job priority"
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="low">Low priority</option>
          <option value="normal">Normal priority</option>
          <option value="high">High priority</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label htmlFor="compute-cpu" className="mb-1 block text-[11px] text-ink-500">CPU cores (max 96)</label>
          <Input
            id="compute-cpu"
            type="number"
            min={1}
            max={96}
            value={cpuCores}
            onChange={(e) => setCpuCores(Number(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor="compute-gpu" className="mb-1 block text-[11px] text-ink-500">GPUs (0 or 1 · 8 GB)</label>
          <Input
            id="compute-gpu"
            type="number"
            min={0}
            max={1}
            value={gpuCount}
            onChange={(e) => setGpuCount(Number(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor="compute-ram" className="mb-1 block text-[11px] text-ink-500">RAM GB (max 22)</label>
          <Input
            id="compute-ram"
            type="number"
            min={1}
            max={22}
            value={memoryGb}
            onChange={(e) => setMemoryGb(Number(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor="compute-hours" className="mb-1 block text-[11px] text-ink-500">Est. hours</label>
          <Input
            id="compute-hours"
            type="number"
            min={0.5}
            step={0.5}
            max={720}
            value={estimatedHours}
            onChange={(e) => setEstimatedHours(Number(e.target.value))}
          />
        </div>
      </div>
      <Input
        value={workingDirectory}
        onChange={(e) => setWorkingDirectory(e.target.value)}
        placeholder="Working directory (optional): /srv/cqst/jobs/cqst_student/project"
        aria-label="Working directory"
      />
      <Textarea
        required
        rows={3}
        value={commandSummary}
        onChange={(e) => setCommandSummary(e.target.value)}
        placeholder="Command to run, for example: python train.py --epochs 50"
        aria-label="Command to run"
      />
      <p className="text-[11px] text-ink-400">
        Leave the directory blank to use a per-job scratch folder under{' '}
        <code>/srv/cqst/jobs/</code>. Scratch data is removed seven days after the job
        finishes; copy results to the NAS before then. Download from your computer with{' '}
        <code>rsync -av &lt;account&gt;@172.18.72.31:&lt;job-folder&gt;/ ./</code>. The
        path must be under your role account&rsquo;s home, NAS or jobs tree. Fair-use caps
        (96/128 threads, 22/30 GiB, one GPU job) are applied automatically.
      </p>
      {notice ? (
        <p
          role={notice.tone === 'ok' ? 'status' : 'alert'}
          className={`text-[12px] ${
            notice.tone === 'ok' ? 'text-ink-600' : 'text-danger'
          }`}
        >
          {notice.text}
        </p>
      ) : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Submitting…' : 'Queue HPC job'}
      </Button>
    </form>
  )
}

export function ComputeJobActions({
  jobId,
  canCancel,
}: {
  jobId: string
  canCancel: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [logText, setLogText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function onViewLog() {
    startTransition(async () => {
      const res = await readComputeJobLogAction(jobId)
      setLogText(res.ok ? res.log : res.message)
    })
  }

  function onCancel() {
    setError(null)
    startTransition(async () => {
      const result = await cancelComputeJobAction(jobId)
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onViewLog}>
          View log
        </Button>
        {canCancel ? (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>
            Cancel / Kill
          </Button>
        ) : null}
      </div>
      {logText !== null ? (
        <pre
          aria-label="Job log"
          className="max-h-48 overflow-auto rounded-xs border border-line bg-paper p-2.5 font-mono text-[11px] whitespace-pre-wrap text-ink"
        >
          {logText}
        </pre>
      ) : null}
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function ComputeManagerControls({
  jobId,
  currentStatus,
}: {
  jobId: string
  currentStatus: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [status, setStatus] = useState(currentStatus)
  const [scheduledStart, setScheduledStart] = useState('')
  const [error, setError] = useState<string | null>(null)

  function onUpdate() {
    setError(null)
    startTransition(async () => {
      const result = await updateComputeJobAction({
        jobId,
        status,
        scheduledStart: scheduledStart || undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field id="compute-scheduled-start" label="Scheduled start">
          <Input
            id="compute-scheduled-start"
            type="datetime-local"
            value={scheduledStart}
            onChange={(e) => setScheduledStart(e.target.value)}
            className="w-44 text-[12px]"
          />
        </Field>
        <Field id="compute-status" label="Status">
          <Select
            id="compute-status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-36 text-[12px]"
          >
            <option value="queued">Queued</option>
            <option value="scheduled">Scheduled</option>
            <option value="running">Running</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </Field>
        <Button size="sm" variant="outline" disabled={pending} onClick={onUpdate}>
          Update
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
