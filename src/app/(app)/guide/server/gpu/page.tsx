import type { Metadata } from 'next'

import {
  GuideCode,
  GuideFigure,
  GuideNote,
  GuideSection,
  GuideTable,
} from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'GPU and fair use' }

export default async function GpuGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/gpu"
      title="GPU and fair use"
      lede="One NVIDIA RTX A1000 with 8 GB, shared by everyone. Two processes fit only when their combined VRAM does, which is rare for real training. Look before you launch, and free the card when you finish."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Set expectations for your group: one GPU job at a time, announced, and no idle kernel holding the card overnight. Raise a hardware case through office requests if the work outgrows 8 GB.',
        scholar:
          'Submit GPU work to the gpu queue or check nvidia-smi first, keep to 96 threads and 22 GiB, and shut down kernels and notebooks before you leave.',
        resources:
          'Operate the cpu and gpu Pueue groups and their parallel limits, and arbitrate when two groups need the card at the same time.',
        office:
          'Hardware upgrades and licensed software start as an office request; the resources manager then schedules the change.',
      }}
    >
      <GuideSection
        id="card"
        title="Read the card"
        description="nvidia-smi is the first command before any GPU work, and the last one before you log out."
      >
        <GuideFigure
          src="/guide/server/gpu/nvidia-smi.png"
          width={2500}
          height={1294}
          alt="nvidia-smi output showing an NVIDIA RTX A1000 with 8188 MiB, driver 615.71.09, CUDA UMD 13.4, 292 MiB used, and two desktop processes"
          caption="The RTX A1000 as the server reports it: 8,188 MiB total, a small desktop footprint, driver 615.71.09 and CUDA 13.4."
        />

        <GuideTable
          columns={['Field', 'What it tells you']}
          rows={[
            [
              <code key="mem">Memory-Usage</code>,
              'How much VRAM is taken. Above roughly 7,500 MiB, your next job will fail with CUDA out of memory.',
            ],
            [
              <code key="util">GPU-Util</code>,
              'Percent of compute in use. Zero percent with a large footprint means someone left an idle kernel — tell them.',
            ],
            [
              'Processes',
              'The PIDs holding memory. ps -p <pid> -o user,cmd tells you whose they are.',
            ],
            [
              'Temp and power',
              'Thermals and draw. Persistently above 80 °C is worth reporting.',
            ],
          ]}
        />

        <GuideCode label="Two shortcuts">
          {`nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv
watch -n 2 nvidia-smi          # refresh every 2 s; Ctrl+C to stop`}
        </GuideCode>
      </GuideSection>

      <GuideSection
        id="load"
        title="Check CPU and RAM before a heavy run"
        description="The GPU is not the only shared resource. A job that saturates all 128 threads makes the desktop unusable for everyone."
      >
        <GuideFigure
          src="/guide/server/gpu/load-check.png"
          width={2500}
          height={886}
          alt="uptime and top showing load average 0.15 on an idle machine, 99.6 percent CPU idle and about 12 GB of RAM free"
          caption="An idle machine: load average 0.15, 99.6 % CPU idle. A good moment to start."
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          <code>htop</code> is installed and is easier to watch: <strong>F6</strong> sorts
          by CPU or memory, <strong>q</strong> quits. <code>free -h</code> and{' '}
          <code>df -h</code> answer the other two questions.
        </p>
      </GuideSection>

      <GuideSection
        id="caps"
        title="Fair-use caps"
        description="Usage is capped at about 75 % of CPU or RAM without prior coordination. On this machine the arithmetic is simple."
      >
        <GuideTable
          columns={['Resource', 'Ceiling', 'How to stay under it']}
          rows={[
            [
              'CPU — 128 threads',
              '96 threads busy',
              'OMP_NUM_THREADS=16, torch.set_num_threads(16), n_jobs=16',
            ],
            [
              'RAM — 30 GiB',
              '22 GiB used',
              'Load with chunksize, stream from disk, delete intermediate arrays',
            ],
            [
              'GPU — 8 GB',
              'One job at a time',
              'Coordinate in the group chat before starting a training run',
            ],
          ]}
        />

        <GuideCode label="Cap your own job before it starts">
          {`export OMP_NUM_THREADS=16
export MKL_NUM_THREADS=16
python3 train.py`}
        </GuideCode>

        <GuideNote title="Coordinate, do not gamble" tone="warn">
          <p>
            If a job genuinely needs more than 75 % for more than a few minutes — a large
            sweep, a benchmark — announce it in the CQST group first. Nobody objects to a
            heavy run that was announced; everybody objects to a machine that becomes
            unusable without warning.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="pueue"
        title="Batch work: the Pueue queues"
        description="Pueue schedules commands for the shared machine so two people do not start the same heavy job at the same moment. It is not a login: a queued job runs as the account that submitted it, with that account’s files and permissions."
      >
        <GuideTable
          columns={['Queue', 'Parallel slots', 'Use for']}
          rows={[
            [
              <code key="cpu">cpu</code>,
              '4',
              'CPU-heavy sweeps, preprocessing, simulations.',
            ],
            [
              <code key="gpu">gpu</code>,
              '1',
              'Anything that allocates VRAM. One job holds the card.',
            ],
            [
              <code key="default">default</code>,
              '1',
              'Small housekeeping commands; keep it free for interactive work.',
            ],
          ]}
        />

        <GuideCode label="Submit, watch and clean up">
          {`pueue status
pueue add --group cpu -- python train.py
pueue add --group gpu -- python gpu_job.py
pueue log <id>
pueue follow <id>
pueue remove <id>`}
        </GuideCode>

        <GuideTable
          columns={['Command', 'What it does']}
          rows={[
            [
              <code key="add">pueue add</code>,
              'Queue a command. The reply prints the task id.',
            ],
            [
              <code key="status">pueue status</code>,
              'Every task, its queue, state and exit code.',
            ],
            [
              <code key="log">pueue log &lt;id&gt;</code>,
              'Captured stdout and stderr after the task ends.',
            ],
            [
              <code key="follow">pueue follow &lt;id&gt;</code>,
              'Stream the output live; Ctrl+C stops watching only.',
            ],
            [
              <code key="remove">pueue remove &lt;id&gt;</code>,
              'Forget a finished or cancelled task. It does not delete any files.',
            ],
          ]}
        />

        <GuideNote title="Queued is not detached from your identity" tone="neutral">
          <p>
            Pueue has no user authentication, no home directory and no file isolation. The
            queue is safe only because every job runs as the person who submitted it. Keep
            your work in your own folder and never submit a command on someone else’s
            behalf.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="launch"
        title="Running a GPU job correctly"
        description="Four steps, in this order, every time."
      >
        <GuideCode label="Before and during a run">
          {`nvidia-smi                             # 1. is the card free?
tmux new -s job                        # 2. survive disconnects
python3 train.py 2>&1 | tee train.log  # 3. log everything
# 4. Ctrl+B then D to detach; re-attach with tmux attach -t job`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          For a batch run, replace steps 2 and 3 with{' '}
          <code>pueue add --group gpu -- python3 train.py</code> and read the output with{' '}
          <code>pueue follow</code>. Pin the process to the card explicitly with{' '}
          <code>CUDA_VISIBLE_DEVICES=0</code> if a second GPU is ever added.
        </p>
      </GuideSection>

      <GuideSection
        id="oom"
        title="When it says CUDA out of memory"
        description="The card has 8 GB, not 12. These fixes are ordered by how often they are enough."
      >
        <GuideTable
          columns={['Fix', 'Why it helps']}
          rows={[
            [
              'Halve the batch size',
              'Activations dominate VRAM in most models; this is usually enough.',
            ],
            [
              'Check nobody else is running',
              'nvidia-smi may show another person’s multi-gigabyte process.',
            ],
            [
              'Enable mixed precision',
              'torch.cuda.amp.autocast() roughly halves activation memory.',
            ],
            ['Free the cache', 'torch.cuda.empty_cache() after deleting large tensors.'],
            [
              'Accumulate gradients',
              'Small batch, several steps before each optimiser update.',
            ],
            [
              'Move an occasional layer to CPU',
              'Cheaper than shrinking the whole model when only one head is large.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
