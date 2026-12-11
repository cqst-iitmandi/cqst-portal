import type { Metadata } from 'next'
import Link from 'next/link'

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

export const metadata: Metadata = { title: 'SSH access' }

export default async function SshGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/ssh"
      title="SSH access"
      lede="A full shell on the compute workstation: Python, git, compilers and GPU tools, with several people connected at once and no desktop in the way."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Sponsor the account: confirm the person and their group to the office, and ask the resources manager for the shared folder or key the group needs.',
        scholar:
          'Log in with the account issued to you, create your own folder before you run anything, and never borrow another person’s login.',
        resources:
          'Issue the account, install the person’s public key, and keep the host-key fingerprint and role in the onboarding record; remove access when someone leaves.',
        office:
          'Provision from the onboarding record after a professor’s sponsorship, and never send a password in a ticket, email body or chat.',
      }}
    >
      <GuideSection
        id="before"
        title="Before you connect"
        description="The machine has a private address and is deliberately not exposed to the internet. From home, connect the institute VPN first — without it every command ends in a connection timeout."
      >
        <GuideTable
          columns={['Where you are', 'What to do']}
          rows={[
            [
              'Lab, office or campus Wi-Fi',
              'Nothing — the campus network already routes the private range.',
            ],
            [
              'Home, hostel or a mobile hotspot',
              'Connect the institute VPN first, then run the same commands.',
            ],
            [
              'Another institute subnet',
              'Allowed when your address is inside 172.16.0.0/12, 10.0.0.0/8 or 192.168.0.0/16.',
            ],
          ]}
        />

        <GuideCode label="Prove the server is reachable">
          {`# Windows PowerShell
Test-NetConnection 172.18.72.31 -Port 22

# macOS or Linux
nc -vz 172.18.72.31 22`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-500">
          You want <code>TcpTestSucceeded : True</code> on Windows or{' '}
          <code>succeeded!</code> on macOS and Linux. If it fails while you are on campus,
          the machine may be rebooting — wait two minutes before reporting it.
        </p>
      </GuideSection>

      <GuideSection
        id="username"
        title="Which username is yours"
        description="There are two shared group accounts. Use the one that matches your role unless the office has already issued you a personal account."
      >
        <GuideTable
          columns={['For', 'Username']}
          rows={[
            ['Professors and faculty', <code key="prof">cqst_prof</code>],
            [
              'Students, postdocs, project staff and interns',
              <code key="student">cqst_student</code>,
            ],
          ]}
        />

        <GuideNote title="Credentials live on the overview page only" tone="neutral">
          <p>
            Passwords are not repeated on this page or any other subpage. The{' '}
            <Link
              href="/guide/server"
              className="font-medium text-ink underline underline-offset-4"
            >
              server access overview
            </Link>{' '}
            shows the shared-account card to the roles that may use it. A personal account
            and your own SSH key replace the shared login on request.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="first-login"
        title="First login"
        description="A few commands take you from a closed terminal to a working session with your own folder."
      >
        <GuideSteps>
          <li>
            Open a terminal: <strong>Terminal</strong> or <strong>PowerShell</strong> on
            Windows, <strong>Terminal</strong> on macOS, <code>Ctrl + Alt + T</code> on
            Ubuntu.
          </li>
          <li>
            Connect, replacing the username if you are faculty:
            <GuideCode>{`ssh cqst_student@172.18.72.31`}</GuideCode>
          </li>
          <li>
            The first time only, SSH asks whether you trust this host. Compare the
            fingerprint with the value below, then answer <strong>yes</strong>.
            <GuideFigure
              src="/guide/server/ssh/first-connect.png"
              width={2500}
              height={530}
              alt="PowerShell showing the SSH host-key prompt with the ED25519 fingerprint, then the password prompt"
              caption="First connection: the host-key fingerprint, the question, and the password prompt."
            />
            <GuideNote title="The host key is the machine’s identity" tone="warn">
              <p>
                The CQST host key is <code>ssh-ed25519</code> with fingerprint{' '}
                <code>SHA256:USvM+PA+HHbcECn+VTNreOGSq4komH+ecRkHhrt0FyE</code>. If the
                fingerprint differs, stop: a changed key means the machine was reinstalled
                or something is impersonating it. Confirm with the resources manager
                before accepting.
              </p>
            </GuideNote>
          </li>
          <li>
            Type the password exactly as issued. Nothing appears while you type — no dots,
            no stars. Press Enter once.
          </li>
          <li>
            You should land on the Ubuntu banner, ending in a prompt such as{' '}
            <code>cqst_student@cqst:~$</code>. The <code>~</code> is your home directory.
            <GuideFigure
              src="/guide/server/ssh/login-banner.png"
              width={2500}
              height={1090}
              alt="Ubuntu login banner with pending updates, a restart notice, and the first shell prompt"
              caption="A successful login ends in a ready prompt. The update and restart notices belong to the administrator, not to you."
            />
          </li>
          <li>
            Create your personal folder immediately, so nothing you make collides with
            someone else’s work:
            <GuideCode>{`mkdir -p ~/<your-name>/code
cd ~/<your-name>/code
pwd`}</GuideCode>
            <GuideFigure
              src="/guide/server/ssh/create-folder.png"
              width={2500}
              height={734}
              alt="Terminal creating ~/pavan/code, entering it, printing the working directory and listing it"
              caption="Creating and entering a personal folder. Replace the example name with your own; -p makes the command safe to repeat."
            />
          </li>
          <li>
            Confirm you landed on the right machine. Hostname, kernel, CPU model and GPU
            should all agree:
            <GuideFigure
              src="/guide/server/ssh/verify-host.png"
              width={2500}
              height={836}
              alt="whoami, hostname, kernel version, CPU model and nvidia-smi -L output from the CQST server"
              caption="Four short checks that separate this workstation from any other machine with a similar address."
            />
          </li>
        </GuideSteps>

        <GuideNote title="Never run apt or reboot" tone="warn">
          <p>
            The login banner may say that many updates can be applied and that a restart
            is required. Both are the administrator’s problem. Nobody except the resources
            manager applies system updates or reboots, because a reboot ends everyone’s
            session and every GUI session.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="keys"
        title="Key versus password"
        description="A password gets you in; a key is what makes daily work, automation and per-person accountability possible."
      >
        <GuideTable
          columns={['Method', 'What it is good for', 'What to watch']}
          rows={[
            [
              'Password',
              'First login, a borrowed machine, and the shared group accounts.',
              'Typed for every connection, and everyone who knows it is indistinguishable from you.',
            ],
            [
              'SSH key',
              'A personal account, repeated logins, scp/rsync loops, VS Code Remote-SSH and Pueue.',
              'The private key never leaves your laptop and is protected by a passphrase.',
            ],
          ]}
        />

        <GuideCode label="Create a key on your laptop">
          {`ssh-keygen -t ed25519 -C "your.name@iitmandi"

# creates two files
#   ~/.ssh/id_ed25519      private — never copy, never send
#   ~/.ssh/id_ed25519.pub  public  — send this to the resources manager`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          The resources manager installs the public key in{' '}
          <code>~/.ssh/authorized_keys</code> on your personal account. From then on{' '}
          <code>ssh</code>, <code>scp</code> and <code>rsync</code> use the key without
          asking for a password. Adding a passphrase means a stolen laptop does not hand
          over your account.
        </p>

        <GuideNote title="A private key is not a file to share" tone="danger">
          <p>
            Never email, chat or commit <code>id_ed25519</code>. If it is exposed, tell
            the resources manager immediately so the authorised-keys entry can be removed
            and the account reviewed. The public <code>.pub</code> file is safe to send.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="putty"
        title="Windows alternative: PuTTY and pscp"
        description="Windows 10 and 11 already ship OpenSSH, so PuTTY is optional. Use it if you prefer a saved GUI session or OpenSSH is disabled on your installation."
      >
        <GuideSteps>
          <li>
            Download the 64-bit MSI from <code>https://www.putty.org</code> and run the
            installer with the defaults. It adds PuTTY, PSCP, PSFTP and Plink.
          </li>
          <li>
            Open PuTTY. Set <strong>Host Name</strong> to <code>172.18.72.31</code>,{' '}
            <strong>Port</strong> to <code>22</code> and <strong>Connection type</strong>{' '}
            to <strong>SSH</strong>.
          </li>
          <li>
            Type <code>CQST</code> under <strong>Saved Sessions</strong> and click{' '}
            <strong>Save</strong>, so you never retype the address.
          </li>
          <li>
            Click <strong>Open</strong>. On the first connection PuTTY shows a security
            alert with the host key; it must read <code>ssh-ed25519</code> and{' '}
            <code>SHA256:USvM+PA+HHbcECn+VTNreOGSq4komH+ecRkHhrt0FyE</code>. Accept only
            that one.
          </li>
          <li>
            At <code>login as:</code> enter the username, then the password. Nothing is
            echoed while you type.
          </li>
        </GuideSteps>

        <GuideFigure
          src="/guide/server/ssh/putty-session.png"
          width={2800}
          height={1198}
          alt="PuTTY session configuration with host 172.18.72.31 and port 22, beside the first-connection security alert showing the ED25519 fingerprint"
          caption="PuTTY session settings on the left and the host-key alert on the right. Accept only the fingerprint listed above."
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          <code>pscp</code> is PuTTY’s <code>scp</code> and takes the same arguments. If
          it is not on your PATH, call it by full path from{' '}
          <code>C:\Program Files\PuTTY</code>. For an interactive two-pane session use{' '}
          <strong>PSFTP</strong>.
        </p>

        <GuideCode label="Move files with pscp">
          {`pscp script.py cqst_student@172.18.72.31:/home/cqst_student/<your-name>/code/
pscp -r results cqst_student@172.18.72.31:/home/cqst_student/<your-name>/
pscp cqst_student@172.18.72.31:/home/cqst_student/<your-name>/code/output.csv .`}
        </GuideCode>
      </GuideSection>

      <GuideSection
        id="errors"
        title="Common errors"
        description="Most first-week failures are one of these six. Read the message before changing anything."
      >
        <GuideTable
          columns={['Message', 'Cause and fix']}
          rows={[
            [
              'Connection timed out',
              'You are not on the campus network. Join campus Wi-Fi or the institute VPN and retry.',
            ],
            [
              'Permission denied (publickey,password,keyboard-interactive)',
              'The password does not match the account. Type it carefully; repeated failures are throttled for a minute. If it still fails, ask the resources manager to reset it.',
            ],
            [
              'Permission denied (publickey) — no password prompt',
              'Your client is offering a key the server rejects. Force the password path with -o PreferredAuthentications=password -o PubkeyAuthentication=no.',
            ],
            [
              'Connection reset by peer',
              'Usually a Wi-Fi hiccup. Reconnect and, if a job was running, read the long-jobs page before starting it again.',
            ],
            [
              'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED',
              'The server was reinstalled. Do not delete the old key blindly: confirm with the resources manager, then run ssh-keygen -R 172.18.72.31.',
            ],
            [
              'The terminal freezes but the session is alive',
              'You probably pressed Ctrl+S. Press Ctrl+Q to resume output.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="commands"
        title="The commands you will actually use"
        description="Twelve commands cover almost all shell work on this machine."
      >
        <GuideTable
          columns={['Command', 'What it does']}
          rows={[
            [<code key="pwd">pwd</code>, 'Print the directory you are in.'],
            [
              <code key="ls">ls -la</code>,
              'List everything, including hidden files, with sizes and dates.',
            ],
            [
              <code key="cd">cd ~/&lt;your-name&gt;/code</code>,
              'Change directory; cd alone returns you home.',
            ],
            [<code key="mkdir">mkdir -p a/b</code>, 'Create nested folders safely.'],
            [<code key="cp">cp -r src dst</code>, 'Copy a folder recursively.'],
            [<code key="mv">mv old new</code>, 'Move or rename.'],
            [
              <code key="rm">rm -rf folder</code>,
              'Delete a folder and its contents — no recycle bin, no undo.',
            ],
            [
              <code key="nano">nano file.py</code>,
              'Simple editor: Ctrl+O saves, Ctrl+X exits.',
            ],
            [
              <code key="py">python3 script.py</code>,
              'Run a script with the system Python 3.12.',
            ],
            [<code key="df">df -h</code>, 'Free disk space.'],
            [<code key="free">free -h</code>, 'Free memory.'],
            [<code key="exit">exit</code>, 'Log out, or press Ctrl+D.'],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
