import type { Metadata } from 'next'

import { GuideNote, GuideSection, GuideTable } from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Troubleshooting' }

export default async function TroubleshootingGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/troubleshooting"
      title="Troubleshooting"
      lede="Find your symptom, apply the fix, stop guessing. The exact message matters more than the story about what happened before it."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Ask for the command and the exact error text before escalating; “it does not work” costs a day of round trips.',
        scholar:
          'Read the message, check free -h, df -h, nvidia-smi and pueue status, then report with the evidence. Do not reboot anything to “fix” it.',
        resources:
          'Keep pueued running and its socket permissions correct, and treat recurring symptoms as a configuration problem rather than a user problem.',
        office:
          'Route server reports to the resources manager; do not ask people to send credentials or raw data as attachments.',
      }}
    >
      <GuideSection
        id="connection"
        title="Connection and login"
        description="If you cannot reach the host, nothing else in this guide applies yet."
      >
        <GuideTable
          columns={['Symptom', 'Most likely cause', 'Fix']}
          rows={[
            [
              'Cannot reach 172.18.72.31 at all',
              'Off campus without the VPN',
              'Join campus Wi-Fi or the institute VPN, then retry.',
            ],
            [
              'Connection timed out',
              'Not on an allowed subnet, or the machine is rebooting',
              'Check the subnet; wait two minutes and retry before reporting it.',
            ],
            [
              'Permission denied (publickey,password,…)',
              'Password does not match the account',
              'Retype it carefully. Repeated failures are throttled for a minute; if it still fails, ask for a reset.',
            ],
            [
              'Permission denied (publickey) with no password prompt',
              'A stale key is being offered and the client gives up',
              'Force the password path with -o PreferredAuthentications=password -o PubkeyAuthentication=no.',
            ],
            [
              'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED',
              'The server was reinstalled, or something is impersonating it',
              'Confirm with the resources manager first, then ssh-keygen -R 172.18.72.31.',
            ],
            [
              'Connection reset by peer, or a frozen terminal',
              'Wi-Fi hiccup, or Ctrl+S was pressed',
              'Reconnect; press Ctrl+Q to resume a paused terminal.',
            ],
            [
              'Logged in, but the home directory has other people’s files',
              'Normal for a shared group account',
              'Work only inside ~/<your-name>/ and never modify another folder.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="jupyter"
        title="Jupyter and SSH tunnels"
        description="A tunnel failure is almost always “nothing is listening on the server side” or “the wrong port was forwarded”."
      >
        <GuideTable
          columns={['Symptom', 'Most likely cause', 'Fix']}
          rows={[
            [
              'ssh: channel 2: open failed: connect failed: Connection refused',
              'The tunnel opened, but no notebook server is listening on that port',
              'Start Jupyter with --ip=127.0.0.1 --port=8888, or change both sides to 8890.',
            ],
            [
              'Browser: can’t reach this page',
              'The tunnel window was closed, or the server address was opened instead of localhost',
              'Keep ssh -L 8888:localhost:8888 open and use http://localhost:8888.',
            ],
            [
              'Invalid credentials or a token page',
              'The ?token=… part was dropped, or the server restarted with a new token',
              'Run jupyter notebook list and copy the full URL.',
            ],
            [
              'Port 8888 is already in use',
              'Another session (or an older server of yours) holds it',
              'Use --port=8890 and forward 8890 on both sides.',
            ],
            [
              'jupyter: command not found',
              'The virtual environment is not active in this shell',
              'source ~/venvs/jupyter/bin/activate, then retry.',
            ],
            [
              'The kernel dies as soon as it starts',
              'Out of RAM, or a broken environment',
              'Check free -h, reduce the data per cell, and recreate the venv if imports fail.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="jobs"
        title="Jobs and the Pueue queue"
        description="Pueue schedules; it does not keep a process alive after that process exits, and it cannot fix a job the kernel killed."
      >
        <GuideTable
          columns={['Symptom', 'Most likely cause', 'Fix']}
          rows={[
            [
              'The job vanished after a Wi-Fi drop',
              'It ran in a plain shell without tmux or nohup',
              'Restart it inside tmux, or submit it to the queue.',
            ],
            [
              'The job was killed and the log ends abruptly',
              'Out of memory — the kernel OOM killer',
              'Reduce the batch or dataset size; check free -h and the log tail.',
            ],
            [
              'pueue: Failed to connect to the daemon / Connection refused',
              'pueued is not running, or the socket permissions changed',
              'Report it to the resources manager. Do not start a second daemon on a shared machine.',
            ],
            [
              'pueue status shows the task as failed',
              'The command exited non-zero',
              'pueue log <id> shows stdout, stderr and the exit code.',
            ],
            [
              'A queued task never starts',
              'Its group is full or paused',
              'pueue status shows the group state; ask the resources manager if it is paused.',
            ],
            [
              'A task is running but produces no output',
              'Output is buffered, or the job is waiting on a lock or data',
              'Run Python with -u, and check nvidia-smi, top and the input path.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="resources"
        title="GPU, disk and memory"
        description="These are the failures that affect other people as soon as they happen, so fix them or report them immediately."
      >
        <GuideTable
          columns={['Symptom', 'Most likely cause', 'Fix']}
          rows={[
            [
              'CUDA out of memory',
              '8 GB card, batch too large, or another process holds VRAM',
              'Halve the batch, check nvidia-smi, free the cache, or enable mixed precision.',
            ],
            [
              'GPU idle but the job is slow',
              'CPU-bound or data-starved',
              'Check top, add workers, prefetch the input pipeline.',
            ],
            [
              'Machine slow for everyone',
              'CPU or RAM saturation beyond the fair-use caps',
              'Reduce threads to 16, stop the run, and tell the group.',
            ],
            [
              'Disk full',
              'Checkpoints, logs and package caches',
              'du -sh ~/<your-name>/* | sort -h, delete what you no longer need, then df -h.',
            ],
            [
              'scp: dest open … Failure',
              'No write permission, or no space',
              'Write inside your own folder and check df -h.',
            ],
            [
              'Everything frozen, cannot even type',
              'RAM exhausted and swapping',
              'Kill your job from a second connection and tell the resources manager.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="editor"
        title="VS Code and the desktop"
        description="The editor and the GUI are front ends; when they fail, check the server side first."
      >
        <GuideTable
          columns={['Symptom', 'Most likely cause', 'Fix']}
          rows={[
            [
              'VS Code cannot install its server component',
              'No outbound internet, or no space in the home',
              'Check df -h, remove old checkpoints, retry once.',
            ],
            [
              'Remote-SSH hangs at “Opening Remote…”',
              'A half-open vscode-server from a previous crash',
              'pkill -u cqst_student -f vscode-server, then reconnect.',
            ],
            [
              'RustDesk stays grey or drops immediately',
              'Not whitelisted, wrong server settings, or another user active',
              'Ask the resources manager; see the GUI access page.',
            ],
          ]}
        />
      </GuideSection>

      <GuideNote title="When you report a problem" tone="neutral">
        <p>
          Include the exact command, the exact error text, the output of{' '}
          <code>date; hostname; whoami; uptime</code>, and what you were doing when it
          started. That saves a round of questions — and never include a password, token
          or private key in the report.
        </p>
      </GuideNote>
    </GuidePage>
  )
}
