import type { Metadata } from 'next'

import {
  GuideCode,
  GuideFigure,
  GuideNote,
  GuideSection,
  GuideSteps,
  GuideTable,
} from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'VS Code Remote-SSH' }

export default async function VscodeGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/vscode"
      title="VS Code Remote-SSH"
      lede="Remote-SSH runs a small server component on the workstation and connects your local VS Code to it. Files, terminals, debuggers and notebooks behave as if the code were local, while every byte of execution happens on the CQST hardware."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Remote-SSH is the most comfortable way for your group to work, but it is still an SSH account: the person, not the editor, owns the files and the audit trail.',
        scholar:
          'Connect with your own account, open /home/<account>/<your-name>, and remember that closing the window ends the connection — long runs still need tmux or Pueue.',
        resources:
          'The server needs outbound access the first time VS Code installs its server component, and home space for ~/.vscode-server; check both before blaming the client.',
        office:
          'No separate provisioning: Remote-SSH uses the same SSH account and password already issued.',
      }}
    >
      <GuideSection
        id="install"
        title="Install the extension"
        description="One extension covers both the client and the SSH configuration helper."
      >
        <GuideSteps>
          <li>Open VS Code on your laptop.</li>
          <li>
            Press <strong>Ctrl+Shift+X</strong> (macOS: <strong>Cmd+Shift+X</strong>) to
            open Extensions.
          </li>
          <li>
            Search for <strong>Remote - SSH</strong>, publisher <em>Microsoft</em>, and
            install it.
          </li>
          <li>
            VS Code may also offer{' '}
            <strong>Remote - SSH: Editing Configuration Files</strong>; accept it, it is
            the same extension family.
          </li>
        </GuideSteps>
      </GuideSection>

      <GuideSection
        id="connect"
        title="Connect"
        description="The first connection asks for the host once, writes an SSH config entry, and then only needs the password or your key."
      >
        <GuideSteps>
          <li>
            Press <strong>F1</strong> (or <strong>Ctrl+Shift+P</strong>) and run{' '}
            <strong>Remote-SSH: Connect to Host…</strong>.
          </li>
          <li>
            Choose <strong>Add New SSH Host…</strong> the first time and paste:
            <GuideCode>{`ssh cqst_student@172.18.72.31`}</GuideCode>
          </li>
          <li>
            Pick your SSH config file — <code>C:\Users\&lt;you&gt;\.ssh\config</code> on
            Windows, <code>~/.ssh/config</code> on macOS and Linux — and confirm.
          </li>
          <li>
            Connect again. VS Code asks for the password (or uses your key) and opens a
            new window titled <code>SSH: 172.18.72.31</code>.
          </li>
          <li>
            When the dialog offers <strong>Open Folder</strong>, choose{' '}
            <code>/home/&lt;account&gt;/&lt;your-name&gt;</code>. Never open the home root
            as your workspace: it contains everyone else’s folders.
          </li>
        </GuideSteps>

        <GuideFigure
          src="/guide/server/vscode/remote-ssh.png"
          width={2360}
          height={1156}
          alt="VS Code connected over Remote-SSH, showing the remote file tree for the pavan folder, the host picker, and a remote terminal running python3 script.py"
          caption="VS Code after connecting: the remote file tree, the host picker, and a remote integrated terminal — note the SSH indicator in the status bar."
        />
      </GuideSection>

      <GuideSection
        id="config"
        title="The config entry it writes"
        description="Adding the keep-alive line by hand is worthwhile on campus Wi-Fi, which drops idle connections."
      >
        <GuideCode label="~/.ssh/config on your laptop">
          {`Host cqst
    HostName 172.18.72.31
    User cqst_student
    ServerAliveInterval 60
    ServerAliveCountMax 3`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          With that entry, <code>ssh cqst</code> and the VS Code host picker both use the
          short name. Keep the file private: on Windows,{' '}
          <code>%USERPROFILE%\.ssh\config</code> is readable by your account only.
        </p>
      </GuideSection>

      <GuideSection
        id="work"
        title="Working effectively"
        description="The editor is a front end; the terminal, the kernel and the ports all live on the server."
      >
        <GuideTable
          columns={['Task', 'How']}
          rows={[
            [
              'Terminal on the server',
              'Ctrl+` — the prompt shows the remote account and host.',
            ],
            [
              'Edit a remote file',
              'Click it in the Explorer; saving writes to the server.',
            ],
            [
              'Run a notebook remotely',
              'Open the .ipynb, choose Select Kernel, and pick the Python from your own venv or ~/miniconda3/bin/python.',
            ],
            [
              'Upload by drag and drop',
              'Drag files from your desktop into the Explorer pane.',
            ],
            [
              'Open a port',
              'VS Code forwards ports automatically and lists them in the Ports tab; the manual tunnel is unnecessary here.',
            ],
            [
              'Disconnect safely',
              'File → Close Remote Connection. Long jobs must still be in tmux or Pueue.',
            ],
          ]}
        />
      </GuideSection>

      <GuideNote title="Remote-SSH is not a session manager" tone="warn">
        <p>
          Closing the VS Code window ends the SSH connection. A script running in its
          terminal dies with it. Start long jobs inside tmux, or submit them to the Pueue
          queues, even when you are editing in VS Code.
        </p>
      </GuideNote>

      <GuideSection
        id="errors"
        title="Troubleshooting"
        description="Most failures are space, password or a stale server process in your home."
      >
        <GuideTable
          columns={['Symptom', 'Fix']}
          rows={[
            [
              '“Setting up SSH host… Downloading VS Code Server” then fails',
              'No outbound internet from the server, or no space in your home. Check df -h and retry once.',
            ],
            [
              'Password prompt loops',
              'Wrong password, or a stale key is being offered. Remove the host from known_hosts only after confirming with the resources manager.',
            ],
            [
              'Connection hangs at “Opening Remote…”',
              'Often a half-open session from a previous crash. pkill -u cqst_student -f vscode-server kills only your own.',
            ],
            [
              'Kernel not found in a notebook',
              'Point VS Code at the Python inside your venv, or run python -m ipykernel install --user --name cqst.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
