import type { Metadata } from 'next'
import Link from 'next/link'
import { Boxes, Cpu, HardDrive, KeyRound, ShieldCheck, Terminal } from 'lucide-react'

import { GuideBreadcrumb } from '@/components/guide/guide-breadcrumb'
import { ServerSectionIndex } from '@/components/guide/server-sections'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Server & HPC access' }

const SOFTWARE = [
  [
    'Ubuntu 24.04 packages',
    'tmux, screen',
    'Persistent SSH sessions for long experiments.',
  ],
  [
    'Python 3.12',
    'python3, pip, venv, dev headers',
    'QuTiP, Qiskit, NumPy and local research code.',
  ],
  ['Pueue 3.4.1', 'pueued + pueue client', 'Fair-use queue: 4 CPU slots, 1 GPU slot.'],
  [
    'NAS tools',
    'rsync, acl, quota',
    'Shared storage, group permissions and active per-account quotas.',
  ],
  [
    'Notebooks',
    'JupyterHub 6.2, JupyterLab',
    'Browser notebooks at http://172.18.72.31:8000 for the two shared accounts.',
  ],
  [
    'Utilities',
    'jq, curl, git, gnupg, ca-certificates',
    'Scripting, packages and signed downloads.',
  ],
  [
    'Already present',
    'Docker, Node.js 22, Supabase, nginx, systemd',
    'Portal, database, auth and reverse proxy.',
  ],
] as const

export default async function ServerGuidePage() {
  const session = await requirePageAccess('/guide')
  const scholarRoles = [
    'phd',
    'iphd',
    'joint_phd',
    'mtech',
    'mtech_coursework',
    'postdoc',
    'project_staff',
    'intern',
  ] as const
  const isScholar = session.roles.some((role) =>
    (scholarRoles as readonly string[]).includes(role),
  )
  const isProf = session.roles.includes('prof')
  const oversees = session.roles.some((role) =>
    ['resources_manager', 'office', 'chair', 'super_admin'].includes(role),
  )
  const showProf = isProf || oversees
  const showStudent = isScholar || oversees
  const profPassword = process.env.CQST_PROF_SSH_PASSWORD ?? null
  const studentPassword = process.env.CQST_STUDENT_SSH_PASSWORD ?? null

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <GuideBreadcrumb
          items={[{ label: 'Roles & guide', href: '/guide' }, { label: 'Server & HPC' }]}
        />
        <p className="text-stamp mt-4 text-gold-700">Reference</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Server &amp; HPC access
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          How CQST members use the GPU workstation: SSH identities, the Pueue queues, the
          shared NAS, fair-use limits, and who provisions accounts.
        </p>
      </header>

      <Card className="border-gold-300 bg-gold-50/40">
        <CardContent className="flex gap-3 pt-5">
          <ShieldCheck
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0 text-gold-700"
          />
          <div className="text-[13px] leading-relaxed text-ink-600">
            <p className="font-medium text-ink">SSH is required; Pueue is not a login.</p>
            <p className="mt-1">
              Pueue only schedules commands. It has no user authentication, no home
              directory and no file isolation, so every job must run as the person who
              submitted it. An SSH account gives that identity, the home directory, the
              NAS permissions and an audit trail. Removing SSH would make every job run as
              the portal account and mix everyone&apos;s files.
            </p>
          </div>
        </CardContent>
      </Card>

      <section aria-labelledby="sections" className="space-y-4">
        <div>
          <h2 id="sections" className="font-display text-xl text-ink">
            Section index
          </h2>
          <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
            Ten short pages, from the first login to the troubleshooting matrix. Each one
            opens with what the procedure means for your role.
          </p>
        </div>
        <ServerSectionIndex />
      </section>

      {showProf || showStudent ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRound aria-hidden="true" className="size-4 text-gold-700" />
              Shared group accounts
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-[12px] leading-relaxed text-ink-600">
            <p>
              These are <strong>group accounts</strong>, shared by role. Use one only when
              the office has not issued you a personal account. Jobs run as the shared
              account, so keep your work in your own folder under{' '}
              <code>/home/&lt;account&gt;/&lt;your-name&gt;</code> and never share the
              password outside CQST.
            </p>
            <div className="overflow-hidden rounded-sm border border-line">
              <table className="w-full text-left text-[12px]">
                <thead className="bg-paper text-ink-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">For</th>
                    <th className="px-3 py-2 font-medium">Username</th>
                    <th className="px-3 py-2 font-medium">Password</th>
                  </tr>
                </thead>
                <tbody>
                  {showProf ? (
                    <tr className="border-t border-line">
                      <td className="px-3 py-2">Professors / faculty</td>
                      <td className="px-3 py-2 font-mono">cqst_prof</td>
                      <td className="px-3 py-2 font-mono">
                        {profPassword ?? 'Ask the resources manager'}
                      </td>
                    </tr>
                  ) : null}
                  {showStudent ? (
                    <tr className="border-t border-line">
                      <td className="px-3 py-2">
                        Students, postdocs, project staff, interns
                      </td>
                      <td className="px-3 py-2 font-mono">cqst_student</td>
                      <td className="px-3 py-2 font-mono">
                        {studentPassword ?? 'Ask the resources manager'}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-ink-400">
              Group accounts are convenient but shared. The resources manager can replace
              them with a per-person account and your own SSH key on request.
            </p>
          </CardContent>
        </Card>
      ) : null}

      <section className="grid gap-5 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Terminal aria-hidden="true" className="size-4 text-gold-700" />
              Quick start
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-[12px] leading-relaxed text-ink-600">
            <pre className="overflow-x-auto rounded-sm bg-ink px-3 py-3 text-[11px] leading-relaxed text-paper">
              {`ssh <username>@172.18.72.31
pueue status
pueue add --group cpu -- python train.py
pueue add --group gpu -- python gpu_job.py
pueue follow <id>
pueue log <id>`}
            </pre>
            <p>
              The queue is shared. <strong>cpu</strong> runs four jobs at once;{' '}
              <strong>gpu</strong> runs one, for the single RTX A1000.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <HardDrive aria-hidden="true" className="size-4 text-gold-700" />
              Shared storage
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-[12px] leading-relaxed text-ink-600">
            <p>
              Your home is <code>/home/&lt;username&gt;</code>. Group data lives at{' '}
              <code>/srv/cqst/nas/&lt;username&gt;</code>, owned by you and group{' '}
              <code>cqst-nas</code> with the setgid bit, so new files stay shareable.
            </p>
            <p>
              Quotas are active. The professor account has 540 GB soft / 560 GB hard, the
              student account 120 GB soft / 140 GB hard, and the <code>cqst-nas</code>{' '}
              group 700 GB / 720 GB, with a 7-day grace at the soft limit. A 500 GB
              dataset fits, but it uses almost the whole shared professor allowance.
            </p>
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="software" className="space-y-3">
        <h2 id="software" className="font-display text-xl text-ink">
          Software installed on the server
        </h2>
        <div className="overflow-hidden rounded-sm border border-line bg-surface">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-paper text-ink-500">
              <tr>
                <th className="px-3 py-2 font-medium">Component</th>
                <th className="px-3 py-2 font-medium">Packages</th>
                <th className="px-3 py-2 font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              {SOFTWARE.map(([component, packages, why]) => (
                <tr key={component} className="border-t border-line align-top">
                  <td className="px-3 py-2 font-medium text-ink">{component}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-ink-600">
                    {packages}
                  </td>
                  <td className="px-3 py-2 text-ink-600">{why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] leading-relaxed text-ink-500">
          MATLAB, COMSOL, LabVIEW and other licensed tools are installed per licence by
          the resources manager, not system-wide by default. Python packages belong in
          your own <code>venv</code> or conda environment.
        </p>
      </section>

      <section aria-labelledby="roles" className="space-y-4">
        <h2 id="roles" className="font-display text-xl text-ink">
          Who does what
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Boxes aria-hidden="true" className="size-4 text-gold-700" />
                Professors
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-[12px] leading-relaxed text-ink-600">
              <p>
                Sponsor HPC accounts for your group; the office runs the provisioning
                script.
              </p>
              <p>
                Track group jobs with <code>pueue status</code>; review fair-use before
                asking for more.
              </p>
              <p>
                Request new hardware, software or storage through{' '}
                <Link href="/tickets" className="underline underline-offset-4">
                  an IT / Server / HPC Support ticket
                </Link>
                .
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Cpu aria-hidden="true" className="size-4 text-gold-700" />
                Scholars, postdocs, project staff, interns
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-[12px] leading-relaxed text-ink-600">
              <p>
                Use the shared role account assigned to your role; keep your work in your
                own folder and never share the credentials outside CQST.
              </p>
              <p>
                Submit to <code>cpu</code> or <code>gpu</code>; one GPU job at a time, 96
                CPU and 22 GB RAM are the hard caps.
              </p>
              <p>
                Keep data in your home and the CQST NAS, not in another person&apos;s
                directory.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <KeyRound aria-hidden="true" className="size-4 text-gold-700" />
                Resources manager
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-[12px] leading-relaxed text-ink-600">
              <p>
                Operate the <code>cpu</code>/<code>gpu</code> Pueue groups and their
                parallel limits.
              </p>
              <p>
                Provision accounts from the onboarding console
                (<code>/admin/onboarding</code>) or <code>deploy/provision-user.sh</code>{' '}
                after a root review.
              </p>
              <p>
                Manage NAS permissions and turn on quotas; approve resource and compute
                requests.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="rounded-sm border border-line bg-surface p-4 text-[12px] leading-relaxed text-ink-600">
        <div className="flex flex-wrap items-center gap-2">
          <StatusStamp variant="info">Current server accounts</StatusStamp>
          <code>cqst_prof</code> (faculty, office, managers) and <code>cqst_student</code>{' '}
          (scholars, postdocs, project staff) — both active; passwords are in the table
          above.
        </div>
        <p className="mt-3">
          Shared role accounts are the current access model. The resources manager can
          replace them with a per-person account and SSH key on request. The responsibility
          chair account (<code>chaircqst@</code>) is chair-only and cannot guide or use a
          research group.
        </p>
      </section>

      <section className="rounded-sm border border-dashed border-danger/60 bg-danger-soft/20 p-4 text-[12px] leading-relaxed text-ink-600">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-xs border border-danger/50 bg-danger-soft/30 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-danger uppercase">
            <span aria-hidden="true">✕</span>
            <span className="line-through">Temporary</span>
            <span>· will be removed</span>
          </span>
          <span className="font-medium text-ink">
            RustDesk desktop: host ID <code>117448021</code>, password{' '}
            <code>CQST@server12345</code>
          </span>
        </div>
        <p className="mt-2">
          ID/relay server <code>172.18.72.31</code>, key{' '}
          <code>AhVWpOGBMuHb3gN5+QYxiiY6JO+jWjKXFT9O6G1stxI=</code>. These credentials are
          temporary and will be removed; see{' '}
          <Link href="/guide/server/rustdesk" className="underline underline-offset-4">
            GUI access (RustDesk)
          </Link>
          .
        </p>
      </section>
    </div>
  )
}
