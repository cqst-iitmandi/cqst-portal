import 'server-only'

import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ServerTelemetry {
  host: string
  platform: string
  onTargetServer: boolean
  cpuCount: number
  loadAvg1m: number
  memTotalGb: number
  memFreeGb: number
  gpu: {
    available: boolean
    name: string
    vramUsedMb: number
    vramTotalMb: number
    utilizationPct: number
  }
  pueue: {
    running: boolean
    tasksCount: number
  }
  capturedAt: string
}

export async function readServerTelemetry(): Promise<ServerTelemetry> {
  const cpuCount = os.cpus().length
  const loadAvg1m = Math.round((os.loadavg()[0] ?? 0) * 100) / 100
  const memTotalGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10
  const memFreeGb = Math.round((os.freemem() / 1024 ** 3) * 10) / 10
  const host = os.hostname()
  const onTargetServer = process.env.COMPUTE_RUNNER === 'pueue' || host === 'cqst'

  let gpu = {
    available: false,
    name: 'NVIDIA RTX A1000 (8 GB)',
    vramUsedMb: 0,
    vramTotalMb: 8188,
    utilizationPct: 0,
  }

  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'],
      { timeout: 2500 },
    )
    const first = stdout.trim().split('\n')[0]
    if (first) {
      const [name, used, total, util] = first.split(',').map((s) => s.trim())
      gpu = {
        available: true,
        name: name || gpu.name,
        vramUsedMb: Number(used) || 0,
        vramTotalMb: Number(total) || 8188,
        utilizationPct: Number(util) || 0,
      }
    }
  } catch {
    // Not on GPU host or nvidia-smi unavailable.
  }

  let pueue = { running: false, tasksCount: 0 }
  if (process.env.COMPUTE_RUNNER === 'pueue') {
    try {
      const { stdout } = await execFileAsync('pueue', ['status', '--json'], { timeout: 2500 })
      const parsed = JSON.parse(stdout) as { tasks?: Record<string, unknown> }
      pueue = {
        running: true,
        tasksCount: parsed.tasks ? Object.keys(parsed.tasks).length : 0,
      }
    } catch {
      pueue = { running: false, tasksCount: 0 }
    }
  }

  return {
    host,
    platform: `${os.type()} ${os.release()}`,
    onTargetServer,
    cpuCount,
    loadAvg1m,
    memTotalGb,
    memFreeGb,
    gpu,
    pueue,
    capturedAt: new Date().toISOString(),
  }
}
