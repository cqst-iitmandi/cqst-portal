import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Lightweight Pueue job-scheduler adapter for the CQST GPU Workstation
 * (172.18.72.31 — AMD EPYC 9534 128 threads, 30 GiB RAM, RTX A1000 8 GB).
 *
 * Enforces the server's 75% fair-use rule (`OMP_NUM_THREADS`, `MKL_NUM_THREADS`,
 * `OPENBLAS_NUM_THREADS`) and separates `gpu` (1 concurrent job) from `cpu`
 * (parallel) Pueue groups.
 */
export interface PueueDispatchInput {
  ref: string
  command: string
  cpuCores: number
  gpuCount: number
  workingDir?: string
}

export async function dispatchToPueue(input: PueueDispatchInput): Promise<{
  dispatched: boolean
  pueueTaskId?: string
  note: string
}> {
  if (process.env.COMPUTE_RUNNER !== 'pueue') {
    return {
      dispatched: false,
      note: 'Queued in portal database (set COMPUTE_RUNNER=pueue on 172.18.72.31 for live execution).',
    }
  }

  const group = input.gpuCount > 0 ? 'gpu' : 'cpu'
  const threads = Math.min(Math.max(1, input.cpuCores), 96) // 75% ceiling on 128-thread EPYC
  const gpuEnv = input.gpuCount > 0 ? 'CUDA_VISIBLE_DEVICES=0 ' : 'CUDA_VISIBLE_DEVICES="" '
  const cdPrefix = input.workingDir ? `cd ${JSON.stringify(input.workingDir)} && ` : ''
  const wrappedCmd =
    `${cdPrefix}OMP_NUM_THREADS=${threads} MKL_NUM_THREADS=${threads} ` +
    `OPENBLAS_NUM_THREADS=${threads} ${gpuEnv}${input.command}`

  try {
    const { stdout } = await execFileAsync('pueue', [
      'add',
      '--group',
      group,
      '--label',
      input.ref,
      '--print-task-id',
      '--',
      'bash',
      '-lc',
      wrappedCmd,
    ])
    return {
      dispatched: true,
      pueueTaskId: stdout.trim(),
      note: `Dispatched to Pueue (${group} queue, task #${stdout.trim()}).`,
    }
  } catch (err) {
    return {
      dispatched: false,
      note: err instanceof Error ? err.message : 'Pueue dispatch failed.',
    }
  }
}

export async function readPueueLog(label: string): Promise<string> {
  if (process.env.COMPUTE_RUNNER !== 'pueue') {
    return 'Live Pueue logs are available once deployed with COMPUTE_RUNNER=pueue on 172.18.72.31.'
  }

  try {
    const { stdout: statusJson } = await execFileAsync('pueue', ['status', '--json'], {
      timeout: 3000,
    })
    const parsed = JSON.parse(statusJson) as {
      tasks?: Record<string, { label?: string }>
    }
    const entry = Object.entries(parsed.tasks ?? {}).find(([, t]) => t.label === label)
    if (!entry) return `No Pueue task found for label ${label}.`

    const { stdout: logOut } = await execFileAsync('pueue', ['log', entry[0], '--lines', '80'], {
      timeout: 3000,
    })
    return logOut || '(empty output)'
  } catch (err) {
    return err instanceof Error ? err.message : 'Could not read Pueue log.'
  }
}

export async function killPueueTask(label: string): Promise<void> {
  if (process.env.COMPUTE_RUNNER !== 'pueue') return
  try {
    const { stdout: statusJson } = await execFileAsync('pueue', ['status', '--json'], {
      timeout: 3000,
    })
    const parsed = JSON.parse(statusJson) as {
      tasks?: Record<string, { label?: string }>
    }
    const entry = Object.entries(parsed.tasks ?? {}).find(([, t]) => t.label === label)
    if (entry) {
      await execFileAsync('pueue', ['kill', entry[0]], { timeout: 3000 })
    }
  } catch {
    // Best-effort kill.
  }
}
