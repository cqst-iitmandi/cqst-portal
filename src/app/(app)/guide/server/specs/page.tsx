import type { Metadata } from 'next'

import { GuideCode, GuideSection, GuideTable } from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Server specifications' }

export default async function SpecsGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/specs"
      title="Server specifications"
      lede="Read from the machine itself, not from a specification sheet. If a value here disagrees with what you see, the machine is right and this page needs updating."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Use these numbers when you size a project or write a hardware case; the 8 GB GPU is the binding constraint for most group work.',
        scholar:
          'Size batch and dataset for 8 GB of VRAM, 22 GiB of usable RAM and 96 threads, and check the live values before a long run.',
        resources:
          'Keep this page in step with the host after upgrades, and re-verify the tables when a driver, kernel or queue limit changes.',
        office:
          'Quote these values in purchase and licence discussions; version numbers change, so confirm with the resources manager first.',
      }}
    >
      <GuideSection
        id="machine"
        title="Hardware and operating system"
        description="Host 172.18.72.31/22, reachable from the IIT Mandi campus network or the institute VPN only."
      >
        <GuideTable
          columns={['Item', 'Value']}
          rows={[
            [
              'Hostname',
              <span key="host">
                <code>cqst</code> — Tyrone Systems SSA200C3R-48L, desktop chassis
              </span>,
            ],
            [
              'CPU',
              'AMD EPYC 9534 64-Core Processor — 64 cores, 2 threads per core, 128 logical CPUs, 256 MiB L3 cache',
            ],
            ['Memory', '30 GiB usable RAM + 14 GiB swap'],
            [
              'Storage',
              'Samsung SSD 990 PRO 1 TB NVMe — 899 GB root partition, about 825 GB free',
            ],
            [
              'GPU',
              'NVIDIA RTX A1000, 8 GB (8,188 MiB) VRAM, driver 615.71.09, CUDA UMD 13.4',
            ],
            ['Operating system', 'Ubuntu 24.04.4 LTS, kernel 6.17.0-14-generic, x86-64'],
            [
              'Network',
              'eno1 — 172.18.72.31/22, mask 255.255.252.0, gateway 172.18.72.1',
            ],
            [
              'Reachability',
              'Campus subnets 172.16.0.0/12, 10.0.0.0/8 and 192.168.0.0/16; nowhere else',
            ],
            ['Node.js', '22.24 — runs the portal'],
            ['Python', '3.12.3 system, with pip and venv'],
          ]}
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          Thirty gigabytes of RAM sounds generous until a single-cell matrix or an MD
          trajectory arrives. Swap is small, so a RAM overshoot makes the machine crawl
          for everyone; watch <code>free -h</code> rather than assuming.
        </p>

        <p className="text-[11px] text-ink-400">
          Last verified against the host on 10 December 2026.
        </p>
      </GuideSection>

      <GuideSection
        id="storage"
        title="Storage and the shared NAS"
        description="One NVMe disk holds the operating system, every home directory, the portal and its database."
      >
        <GuideTable
          columns={['Path', 'Purpose', 'Notes']}
          rows={[
            [
              <code key="home">/home/&lt;account&gt;</code>,
              'Home of the group accounts',
              'Shared by role; each person keeps a subfolder.',
            ],
            [
              <code key="nas">/srv/cqst/nas/&lt;account&gt;</code>,
              'NAS export for shared project data',
              'Group cqst-nas with the setgid bit, so new files stay shareable.',
            ],
            [
              <code key="services">/opt/cqst-services</code>,
              'Portal, database, proxy and their configuration',
              'Read-only for research accounts; never modify.',
            ],
            [
              'Quotas',
              'Installed as a package, not enabled on the current ext4 mount',
              'The resources manager enables usrquota and sets limits when the mount is next maintained.',
            ],
          ]}
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          The NAS is a directory on the same disk, not a second copy on different
          hardware. It is convenient for sharing, and useless as a backup: a disk failure
          takes both copies. Keep your own copy elsewhere.
        </p>
      </GuideSection>

      <GuideSection
        id="software"
        title="Installed software, and why"
        description="Everything below is on the machine. Anything else is either licensed, optional, or belongs in your own environment."
      >
        <GuideTable
          columns={['Component', 'Version', 'Why it is installed']}
          rows={[
            [
              'Ubuntu',
              '24.04.4 LTS',
              'Long-term support base; security updates are applied by the resources manager.',
            ],
            [
              'Kernel',
              <code key="kernel">6.17.0-14-generic</code>,
              'Hardware support for the EPYC platform and the NVIDIA driver.',
            ],
            [
              'Pueue',
              '3.4.1',
              'Shared scheduler: cpu and gpu queues with fixed parallel slots.',
            ],
            [
              'Python',
              '3.12.3 (python3, pip, venv)',
              'Runs scripts and lets each person build an isolated environment.',
            ],
            [
              'tmux, screen',
              'Distribution packages',
              'Persistent sessions, so a dropped connection does not kill a run.',
            ],
            [
              'rsync, acl, quota',
              'Distribution packages',
              'File sync, group permissions and the (not yet enabled) per-user quotas.',
            ],
            [
              'jq, curl, git, gnupg',
              'Distribution packages',
              'Scripting, downloads, version control and signed packages.',
            ],
            [
              'Docker',
              '29.1.3',
              'Runs the portal’s supporting services; research accounts have no docker permission.',
            ],
            [
              'nginx',
              'Distribution package',
              'TLS termination and reverse proxy in front of the portal.',
            ],
            [
              'PM2',
              'Node process manager',
              'Keeps the portal process alive and restarts it after a failure.',
            ],
            [
              'Supabase',
              'Self-hosted stack',
              'Postgres, auth and storage for the portal.',
            ],
            ['Node.js', '22.24', 'Runtime for the portal and its build.'],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="queues"
        title="Pueue queues"
        description="The only shared scheduler on the machine. It runs commands; it is not a login and has no file isolation."
      >
        <GuideTable
          columns={['Group', 'Parallel slots', 'Intended work']}
          rows={[
            [<code key="cpu">cpu</code>, '4', 'CPU-heavy batch work.'],
            [<code key="gpu">gpu</code>, '1', 'Anything that allocates VRAM.'],
            [<code key="default">default</code>, '1', 'Small housekeeping commands.'],
          ]}
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          Slots are counts, not reservations of specific cores. Four parallel CPU jobs can
          still saturate the machine if each one ignores the thread cap; set{' '}
          <code>OMP_NUM_THREADS</code> in the job itself.
        </p>
      </GuideSection>

      <GuideSection
        id="missing"
        title="What is not installed"
        description="No sudo, no system-wide Jupyter, and no licensed applications. This is deliberate, not an oversight."
      >
        <GuideTable
          columns={['Not present', 'Why', 'What to do instead']}
          rows={[
            [
              'MATLAB, COMSOL, LabVIEW and other licensed tools',
              'Licences are per person or per institute and cannot be assumed for a shared account.',
              'Ask the resources manager through an office request; a licence or a module is installed only when the entitlement is confirmed.',
            ],
            [
              'JupyterHub',
              'It is a multi-user service with its own authentication and resource policy, and the portal already provides identity.',
              'Run your own notebook server on 127.0.0.1 and reach it through an SSH tunnel.',
            ],
            [
              'A system-wide scientific Python stack',
              'One shared upgrade breaks everyone’s environment at once.',
              'Create ~/venvs/<name> or ~/miniconda3 and pip install there.',
            ],
            [
              'A system CUDA toolkit for compiling',
              'The driver is present; the compiler is not needed by most users and is large.',
              'Prebuilt wheels such as PyTorch’s CUDA build carry their own runtime; ask before installing a toolkit system-wide.',
            ],
            [
              'Per-user quotas (enabled)',
              'The package is installed but the mount does not enforce it yet.',
              'Delete what you no longer need and tell the resources manager before a large campaign.',
            ],
          ]}
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          Research accounts have no <code>sudo</code>. That is why the reference material
          installs Python and tmux in the home directory rather than with <code>apt</code>
          . On the current image tmux, screen, pip and venv are already system packages,
          so most of that work is unnecessary — but the rule still holds: never install
          into the system Python.
        </p>
      </GuideSection>

      <GuideSection
        id="verify"
        title="Verify it yourself"
        description="Every value on this page came from one of these commands. Run them after an upgrade before trusting an old note."
      >
        <GuideCode label="On the server">
          {`hostnamectl                  # OS, kernel, chassis
lscpu | grep -E 'Model name|^CPU\\(s\\)'
free -h
df -h /
nvidia-smi
python3 --version
node --version
pueue --version
pueue status`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-500">
          If a value differs, the machine is right. Tell the resources manager so this
          page can be corrected for everyone.
        </p>
      </GuideSection>
    </GuidePage>
  )
}
