import 'server-only'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { RoleKey } from '@/types/database'

const execFileAsync = promisify(execFile)

/**
 * Lightweight Pueue job-scheduler adapter for the CQST GPU Workstation
 * (172.18.72.31 — AMD EPYC 9534 128 threads, 30 GiB RAM, RTX A1000 8 GB).
 *
 * Jobs are enqueued through `/usr/local/sbin/cqst-pueue`, a root-owned helper
 * that submits with `runuser -u <account>`. That matters: a Pueue daemon runs
 * jobs as its own user, so a single shared daemon would run every member's job
 * as the web-server account. Per-account daemons keep jobs inside the same
 * shared Linux account the member already uses over SSH.
 *
 * Enforces the server's 75% fair-use rule (`OMP_NUM_THREADS`, `MKL_NUM_THREADS`,
 * `OPENBLAS_NUM_THREADS`) and separates `gpu` (1 concurrent job) from `cpu`
 * (parallel) Pueue groups.
 */
export type RunnerAccount = 'cqst_prof' | 'cqst_student'

const HELPER = '/usr/local/sbin/cqst-pueue'

/** Quote a value for bash as a single argument (POSIX single quotes). */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** Faculty, administration and managers use the professor account. */
export function runnerAccountForRoles(roles: readonly RoleKey[]): RunnerAccount {
  const professorLike = roles.some(
    (role) =>
      role === 'prof' ||
      role === 'chair' ||
      role === 'office' ||
      role === 'super_admin' ||
      role === 'resources_manager',
  )
  return professorLike ? 'cqst_prof' : 'cqst_student'
}

export interface PueueDispatchInput {
  ref: string
  command: string
  cpuCores: number
  gpuCount: number
  /** Login account whose Pueue daemon runs the job. */
  account: RunnerAccount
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
  // Single-quote the path for bash. The working directory is a path, never a
  // command: double quotes would still expand $(...), backticks and ${...}.
  const cdPrefix = input.workingDir
    ? `mkdir -p ${shellQuote(input.workingDir)} && cd ${shellQuote(input.workingDir)} && `
    : ''
  const wrappedCmd =
    `${cdPrefix}OMP_NUM_THREADS=${threads} MKL_NUM_THREADS=${threads} ` +
    `OPENBLAS_NUM_THREADS=${threads} ${gpuEnv}${input.command}`

  try {
    // The helper validates the account, group, label and command length, then
    // runs `pueue add` as that account. The web process never becomes root.
    const { stdout } = await execFileAsync('sudo', [
      '-n',
      HELPER,
      input.account,
      'submit',
      group,
      input.ref,
      String(threads),
      wrappedCmd,
    ])
    const taskId = stdout.trim()
    return {
      dispatched: true,
      pueueTaskId: taskId,
      note: `Dispatched to Pueue (${group} queue, ${input.account}, task #${taskId}).`,
    }
  } catch (err) {
    return {
      dispatched: false,
      note: err instanceof Error ? err.message : 'Pueue dispatch failed.',
    }
  }
}

export async function readPueueLog(label: string, account: RunnerAccount): Promise<string> {
  if (process.env.COMPUTE_RUNNER !== 'pueue') {
    return 'Live Pueue logs are available once deployed with COMPUTE_RUNNER=pueue on 172.18.72.31.'
  }

  try {
    const { stdout: statusJson } = await execFileAsync('sudo', [
      '-n',
      HELPER,
      account,
      'status',
    ])
    const parsed = JSON.parse(statusJson) as {
      tasks?: Record<string, { label?: string }>
    }
    const entry = Object.entries(parsed.tasks ?? {}).find(([, t]) => t.label === label)
    if (!entry) return `No Pueue task found for label ${label}.`

    const { stdout: logOut } = await execFileAsync('sudo', [
      '-n',
      HELPER,
      account,
      'log',
      entry[0],
      '80',
    ], { maxBuffer: 2 * 1024 * 1024 })
    return logOut || '(empty output)'
  } catch (err) {
    return err instanceof Error ? err.message : 'Could not read Pueue log.'
  }
}

export async function killPueueTask(label: string, account: RunnerAccount): Promise<void> {
  if (process.env.COMPUTE_RUNNER !== 'pueue') return
  try {
    const { stdout: statusJson } = await execFileAsync('sudo', [
      '-n',
      HELPER,
      account,
      'status',
    ])
    const parsed = JSON.parse(statusJson) as {
      tasks?: Record<string, { label?: string }>
    }
    const entry = Object.entries(parsed.tasks ?? {}).find(([, t]) => t.label === label)
    if (entry) {
      await execFileAsync('sudo', ['-n', HELPER, account, 'kill', entry[0]])
    }
  } catch {
    // Best-effort kill.
  }
}
