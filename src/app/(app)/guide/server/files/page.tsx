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

export const metadata: Metadata = { title: 'Files and backups' }

export default async function FilesGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/files"
      title="Files and backups"
      lede="SCP uses the same SSH connection and the same account, so there is nothing new to configure. rsync is better for anything large or repeated — and neither one is a backup."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Decide which group data may leave the machine and where the canonical copy lives; ask the resources manager for quotas before a large campaign, not after.',
        scholar:
          'Keep code and results inside your own folder, sync large trees with rsync, and pull what matters to your laptop or institute storage weekly.',
        resources:
          'Watch free space, keep the NAS group and setgid bit intact, and adjust the active quotas when a project needs more room.',
        office:
          'Share links to the agreed folder rather than attaching research files to mail, and keep personal data out of shared directories.',
      }}
    >
      <GuideSection
        id="layout"
        title="Where files live"
        description="The home directory is shared by everyone using the account. One folder per person keeps that workable."
      >
        <GuideTable
          columns={['Path', 'What it is']}
          rows={[
            [
              <code key="home">/home/&lt;account&gt;</code>,
              'Home of the group account: cqst_prof or cqst_student. Everyone using the account can read it.',
            ],
            [
              <code key="mine">/home/&lt;account&gt;/&lt;your-name&gt;/</code>,
              'Your workspace. Create it on the first login and write nothing loose in the home root.',
            ],
            [
              <code key="code">/home/&lt;account&gt;/&lt;your-name&gt;/code</code>,
              'Scripts and notebooks. Results and logs can sit beside it.',
            ],
            [
              <code key="nas">/srv/cqst/nas/&lt;account&gt;</code>,
              'Shared NAS export, group cqst-nas with the setgid bit, so new files stay shareable.',
            ],
            [
              <code key="opt">/opt/cqst-services</code>,
              'Portal, database and proxy services. Read-only for research accounts; never modify it.',
            ],
          ]}
        />

        <GuideNote title="The NAS is the same machine, not a backup" tone="warn">
          <p>
            <code>/srv/cqst/nas</code> is a convenient shared location, not a second copy
            on different hardware. Quotas are active (professor 540/560 GB, student
            120/140 GB, NAS group 700/720 GB), so a runaway checkpoint folder hits a hard
            limit instead of filling the disk. That limit is shared by everyone on the
            same role account.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="scp"
        title="Copy a file with SCP"
        description="The shape is always scp <source> <destination>. Whichever side is remote is written as account@host:/path, and the order decides the direction."
      >
        <GuideSteps>
          <li>
            Open a terminal in the folder that holds the file, for example{' '}
            <code>cd C:\Users\&lt;you&gt;\demo</code>.
          </li>
          <li>
            Upload it into your personal folder:
            <GuideCode>{`scp script.py cqst_student@172.18.72.31:~/<your-name>/code/`}</GuideCode>
          </li>
          <li>Enter the password when asked. A progress line appears at the end.</li>
        </GuideSteps>

        <GuideFigure
          src="/guide/server/files/upload.png"
          width={2500}
          height={580}
          alt="PowerShell uploading script.py with scp, then verifying the file with ls -l over ssh"
          caption="Uploading a small file and confirming it arrived. Note the trailing slash: it means “inside this directory”."
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          Without the trailing <code>/</code>, <code>scp</code> treats the destination as
          a new filename. That is a common and confusing mistake when the file already
          exists.
        </p>

        <p className="text-[12px] leading-relaxed text-ink-600">
          You can run a short remote command without opening a shell, then copy the result
          back:
        </p>

        <GuideCode label="Run on the server, bring the result home">
          {`ssh cqst_student@172.18.72.31 "cd ~/<your-name>/code && python3 script.py"
scp cqst_student@172.18.72.31:~/<your-name>/code/output.csv ./`}
        </GuideCode>

        <GuideFigure
          src="/guide/server/files/download.png"
          width={2500}
          height={988}
          alt="PowerShell running a Python script remotely, downloading output.csv with scp, and printing it locally"
          caption="The download is the mirror image of the upload: remote path first, local destination second. A single dot means the current folder."
        />
      </GuideSection>

      <GuideSection
        id="rsync"
        title="rsync for folders and repeat transfers"
        description="rsync sends only the differences, so a second sync of a large dataset takes seconds instead of minutes."
      >
        <GuideTable
          columns={['Task', 'Command']}
          rows={[
            [
              'Upload a folder',
              <code key="up">
                scp -r myproject cqst_student@172.18.72.31:~/&lt;your-name&gt;/code/
              </code>,
            ],
            [
              'Upload several files',
              <code key="many">
                scp a.py b.py data.csv cqst_student@172.18.72.31:~/&lt;your-name&gt;/code/
              </code>,
            ],
            [
              'Upload by pattern',
              <code key="glob">
                scp *.csv cqst_student@172.18.72.31:~/&lt;your-name&gt;/data/
              </code>,
            ],
            [
              'Sync a tree, resumable',
              <code key="sync">
                rsync -avz --partial --progress myproject/
                cqst_student@172.18.72.31:~/&lt;your-name&gt;/code/myproject/
              </code>,
            ],
            [
              'Preview before syncing',
              <code key="dry">
                rsync -avzn myproject/
                cqst_student@172.18.72.31:~/&lt;your-name&gt;/code/myproject/
              </code>,
            ],
            [
              'Keep large checkpoints out',
              <code key="exclude">
                rsync -avz --exclude &apos;checkpoints/&apos; ./
                cqst_student@172.18.72.31:~/&lt;your-name&gt;/code/
              </code>,
            ],
            [
              'Path with spaces',
              <code key="spaces">
                scp &quot;my results.csv&quot;
                cqst_student@172.18.72.31:&quot;~/&lt;your-name&gt;/code/&quot;
              </code>,
            ],
          ]}
        />

        <GuideNote title="A trailing slash changes the meaning" tone="neutral">
          <p>
            <code>rsync myproject/</code> copies the <em>contents</em> of the folder;{' '}
            <code>rsync myproject</code> copies the folder itself. The <code>-n</code>{' '}
            flag is a dry run: it prints what would change and writes nothing.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="gui"
        title="If you prefer a window"
        description="WinSCP and FileZilla both give two panes, drag and drop and a progress queue. Use SFTP, never FTP."
      >
        <GuideTable
          columns={['Field', 'Value']}
          rows={[
            ['Protocol', 'SFTP'],
            ['Host name', <code key="host">172.18.72.31</code>],
            ['Port', <code key="port">22</code>],
            ['User name', 'The account issued to you'],
            ['Password', 'The password issued with the account — see the overview'],
            [
              'Start folder',
              <code key="start">/home/&lt;account&gt;/&lt;your-name&gt;</code>,
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="verify"
        title="Check that a file arrived intact"
        description="For anything large or important, compare a hash on both sides. The two hexadecimal strings must match exactly."
      >
        <GuideCode label="Server">{`sha256sum ~/<your-name>/code/data.h5`}</GuideCode>
        <GuideCode label="Your laptop">
          {`# Windows PowerShell
Get-FileHash .\\data.h5 -Algorithm SHA256

# macOS
shasum -a 256 data.h5`}
        </GuideCode>
      </GuideSection>

      <GuideSection
        id="backups"
        title="Backups"
        description="Nothing on the workstation is backed up for you. Checkpoints are large, live only on this disk, and disappear with one rm -rf."
      >
        <GuideCode label="A habit that costs nothing">
          {`# once a week, on your laptop
scp -r cqst_student@172.18.72.31:~/<your-name> ./backup_$(date +%Y-%m-%d)

# keep code in git (never data)
cd ~/<your-name>/code && git add -A && git commit -m "checkpoint" && git push`}
        </GuideCode>

        <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-ink-600">
          <li>
            Copy the checkpoints you care about off the machine; keep only the last few on
            disk.
          </li>
          <li>
            Do not rely on the NAS as the only copy — it is the same machine and the same
            failure domain.
          </li>
          <li>
            Never put personal or confidential data in a git remote that is not approved
            for it.
          </li>
          <li>
            When you finish a project, delete what you no longer need and tell the
            resources manager so the space is reclaimed.
          </li>
        </ul>
      </GuideSection>

      <GuideSection
        id="errors"
        title="Transfer errors"
        description="Five messages account for nearly every failed copy."
      >
        <GuideTable
          columns={['Message', 'Cause and fix']}
          rows={[
            [
              <code key="enoent">No such file or directory</code>,
              'The remote folder does not exist yet. Create it first: ssh … "mkdir -p ~/<your-name>/code".',
            ],
            [
              <code key="denied">Permission denied</code>,
              'Wrong password, or the destination belongs to another person’s folder. Stay inside your own tree.',
            ],
            [
              <code key="dest">scp: dest open … Failure</code>,
              'No write permission in the destination, or the disk is full. Check with df -h.',
            ],
            [
              'Transfer stalls at 0 %',
              'The network dropped. Retry, and use rsync with --partial for anything large.',
            ],
            [
              <code key="regular">not a regular file</code>,
              'You forgot -r when sending a folder.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
