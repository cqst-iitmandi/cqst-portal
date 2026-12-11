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

export const metadata: Metadata = { title: 'Long jobs' }

export default async function TmuxGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/tmux"
      title="Long jobs: tmux, screen and nohup"
      lede="A program started in a normal SSH session is a child of your shell. Close the window, lose Wi-Fi, or let the laptop sleep, and the job dies at whatever hour it had reached."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Make the fifteen-minute rule explicit in group meetings; a lost GPU run costs the whole group, not only the person who started it.',
        scholar:
          'Any run longer than fifteen minutes starts inside tmux or screen. For a batch job, submit it to Pueue and use tmux only to watch it.',
        resources:
          'Check that tmux and screen stay installed after OS updates, and that the portal’s guidance matches the current package set.',
        office:
          'No action beyond pointing people here; nothing about session management needs a provisioning step.',
      }}
    >
      <GuideSection
        id="rule"
        title="The rule, in one sentence"
        description="This is not bureaucratic. Losing the shell ends the process tree, and an eight-hour run cannot be resumed from where it stopped."
      >
        <GuideNote title="Mandatory above fifteen minutes" tone="danger">
          <p>
            Any simulation, training or processing job that runs longer than{' '}
            <strong>15 minutes</strong> must start inside <code>tmux</code>,{' '}
            <code>screen</code>, or at minimum <code>nohup … &amp;</code>. tmux and screen
            are installed on the server; check with <code>tmux -V</code>.
          </p>
        </GuideNote>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Use tmux when you want to come back to an interactive prompt. Use nohup when the
          job is one script that writes a log and you will not touch it again.
        </p>
      </GuideSection>

      <GuideSection
        id="commands"
        title="The five tmux commands you need"
        description="Create the session first, then start the job inside it. You cannot move a running process into a session after the fact."
      >
        <GuideTable
          columns={['Action', 'Command or keys']}
          rows={[
            ['Start a named session', <code key="new">tmux new -s train</code>],
            ['Detach and leave it running', 'Ctrl+B, release, then D'],
            ['List your sessions', <code key="ls">tmux ls</code>],
            ['Re-attach', <code key="attach">tmux attach -t train</code>],
            [
              'Kill a finished session',
              <code key="kill">tmux kill-session -t train</code>,
            ],
          ]}
        />

        <GuideFigure
          src="/guide/server/tmux/tmux-session.png"
          width={2500}
          height={784}
          alt="Terminal starting a tmux session named train, running a Python training script, detaching, listing the session and re-attaching"
          caption="Start the job inside the session, detach with Ctrl+B then D, confirm with tmux ls, and re-attach later."
        />

        <GuideNote title="One session per job" tone="neutral">
          <p>
            Name sessions after the job (<code>train</code>, <code>sweep</code>) rather
            than reusing one. On a shared account, a session named after you is the
            fastest way for everyone to see who is running what.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="nohup"
        title="Fallback: nohup"
        description="nohup detaches a single command from your shell and writes its output to a file. The connection can close completely and the process keeps running."
      >
        <GuideCode label="The pattern is always the same">
          {`nohup python3 train.py > train.log 2>&1 &
echo $!                      # note the PID
tail -f train.log            # Ctrl+C stops watching, not the job`}
        </GuideCode>

        <GuideFigure
          src="/guide/server/tmux/nohup-survives-disconnect.png"
          width={2500}
          height={938}
          alt="A nohup job started over SSH, the connection dropped, then after reconnecting the same PID is alive and the log has advanced from step 1 to step 9"
          caption="Proof from the live server: after a full disconnect, the process is still alive and the log has moved on."
        />

        <GuideTable
          columns={['Need', 'nohup', 'tmux']}
          rows={[
            ['Survives a disconnect', 'Yes', 'Yes'],
            [
              'Return to an interactive prompt',
              'No — you only get the log file',
              'Yes, exactly where you left it',
            ],
            [
              'Several jobs in one place',
              'One process per command',
              'Many windows and panes',
            ],
            [
              'Best for',
              'One long script you will not touch',
              'Real work, debugging, monitoring',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="running"
        title="What is running right now?"
        description="On a shared account, check before you start something heavy and before you blame the machine."
      >
        <GuideCode label="On the server">
          {`tmux ls                  # your sessions
ps -u cqst_student -o pid,etime,%cpu,%mem,cmd --sort=-%cpu | head
pueue status             # queued and running batch jobs`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          <code>etime</code> is elapsed time, so a job that has been running for three
          days is obvious at a glance. GPU work also belongs in the GPU queue, where{' '}
          <code>pueue status</code> shows it next to everyone else’s.
        </p>
      </GuideSection>

      <GuideSection
        id="died"
        title="If your job died anyway"
        description="The log usually says which of these four happened."
      >
        <GuideTable
          columns={['Symptom', 'What happened']}
          rows={[
            [
              'The log stops at the same line and the process is gone',
              'It ran without tmux or nohup and the session closed. Restart it inside tmux.',
            ],
            [
              'The process was killed and the log ends abruptly',
              'Out of memory — the kernel OOM killer. Reduce the batch or dataset size, then retry.',
            ],
            [
              'The log is fine but the GPU is idle',
              'The job is CPU-bound or waiting on data. Check nvidia-smi, top and your input pipeline.',
            ],
            [
              'Everything is frozen for everyone',
              'CPU or RAM saturation. Kill your job from a second connection and tell the group immediately.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
