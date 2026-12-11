import type { Metadata } from 'next'
import Link from 'next/link'

import { GuideCode, GuideNote, GuideSection, GuideTable } from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'House rules' }

export default async function RulesGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/rules"
      title="House rules"
      lede="Short, and not negotiable. The workstation is shared hardware in a shared office; most rules exist because one person’s shortcut costs several people a day."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Treat these as group policy: your project staff and interns inherit your expectations. Escalate repeated violations to the resources manager rather than the group chat.',
        scholar:
          'Run long jobs in tmux or the queue, keep to the caps, stay out of other people’s folders, and keep your own backups.',
        resources:
          'Enforce the rules, keep the whitelist and account list current, and remove access the day someone leaves the group.',
        office:
          'Record access changes and incidents; never store server credentials or research data in the office systems.',
      }}
    >
      <GuideSection
        id="rules"
        title="The rules that carry consequences"
        description="Each row is enforced by the resources manager, and repeated breaches are a matter for the chair."
      >
        <GuideTable
          columns={['Rule', 'Detail']}
          rows={[
            [
              'One GUI user at a time',
              'RustDesk streams the single physical monitor. Request, announce, use, disconnect.',
            ],
            [
              '75 % sustained CPU or RAM',
              'Coordinate with the group and the resources manager before exceeding 96 threads or 22 GiB.',
            ],
            [
              'tmux or screen above 15 minutes',
              'nohup is the minimum fallback. A dropped Wi-Fi must not destroy a run.',
            ],
            [
              'Keep your work in your own folder',
              '/home/<account>/<your-name>/. Nothing loose in the home root.',
            ],
            [
              'Never touch /opt/cqst-services',
              'That is the portal, database and proxy infrastructure for everyone.',
            ],
            [
              'Do not modify other people’s folders',
              'Read-only curiosity included — stay out.',
            ],
            [
              'Keep your own backups',
              'A laptop copy or approved institute storage. This disk is not a backup.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="prohibited"
        title="Prohibited"
        description="These are not grey areas; they are grounds for immediate suspension of access."
      >
        <GuideNote title="Forbidden on this machine" tone="danger">
          <ul className="list-disc space-y-1.5 pl-4">
            <li>
              Public tunnels of any kind — ngrok, Cloudflare tunnels, reverse proxies, or
              any port forward to the internet.
            </li>
            <li>Crypto-mining, whether direct or inside a container.</li>
            <li>
              Unauthorised background web servers or services that outlive a project.
            </li>
            <li>
              Sharing the server password, an SSH private key, the RustDesk key or the
              desktop password outside authorised CQST members.
            </li>
            <li>
              Installing system packages with <code>sudo</code>, or rebooting and shutting
              down the machine.
            </li>
            <li>
              Using the workstation for personal or commercial work unrelated to CQST.
            </li>
          </ul>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="confidentiality"
        title="Confidentiality and research data"
        description="The workstation is not an approved repository for confidential data. Treat it as working space, not as a system of record."
      >
        <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-ink-600">
          <li>
            Do not upload personal data, unpublished third-party data or anything covered
            by an NDA unless the resources manager has confirmed in writing that the
            storage is approved for it.
          </li>
          <li>
            Project folders are readable by others using the same shared account. If a
            dataset must stay private, ask for a per-person account with its own key
            before the data arrives.
          </li>
          <li>
            Copy only what you need, delete working copies when the analysis ends, and
            keep the canonical copy where the project agreement says it lives.
          </li>
          <li>
            Screenshots for the group must not contain tokens, host IDs, passwords, keys
            or confidential data. Crop before you paste.
          </li>
        </ul>
      </GuideSection>

      <GuideSection
        id="accounts"
        title="Account sharing limits"
        description="Group accounts are an onboarding convenience, not a permanent identity."
      >
        <GuideTable
          columns={['Situation', 'What is allowed']}
          rows={[
            [
              'Shared group account',
              'Used only by the role it was issued for, and only until a personal account is provisioned.',
            ],
            [
              'Password handling',
              'Never posted in a public channel or committed to a repository. The overview page is the only portal surface that shows it.',
            ],
            [
              'Personal account and key',
              'One person, one key, one passphrase. Do not create a shared key for a project.',
            ],
            [
              'Someone leaves the group',
              'Tell the resources manager the same week so the account, key and RustDesk whitelist entry are removed.',
            ],
            [
              'A secret is exposed',
              'Report it immediately; rotation is cheap, a silent compromise is not.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="backups"
        title="Backups are your responsibility"
        description="Nothing on the workstation is backed up for you."
      >
        <GuideCode label="A weekly habit">
          {`# pull your folder to your laptop
scp -r cqst_student@172.18.72.31:~/<your-name> ./backup_$(date +%Y-%m-%d)`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Checkpoints are the usual casualty: large, only on this disk, and gone with one{' '}
          <code>rm -rf</code>. Keep the last few on the server, copy the ones you care
          about off it, and use git for code only — never for data or credentials. The{' '}
          <Link
            href="/guide/server/files"
            className="font-medium text-ink underline underline-offset-4"
          >
            files and backups page
          </Link>{' '}
          has the full procedure.
        </p>
      </GuideSection>

      <GuideSection
        id="report"
        title="Reporting a problem or a breach"
        description="A clear report is faster than a guess, and faster still than a silent workaround."
      >
        <GuideTable
          columns={['Situation', 'Who to tell, and what to include']}
          rows={[
            [
              'A job died, the disk is full, the machine is slow',
              'The group chat first, then the resources manager if it is not resolved. Include the command, the exact error, and date, hostname, whoami, uptime.',
            ],
            [
              'A credential may have leaked',
              'The resources manager immediately, privately. Say which credential and where it appeared; do not paste the secret itself into chat.',
            ],
            [
              'Someone is using the machine against these rules',
              'The resources manager or the chair, with evidence rather than speculation.',
            ],
            [
              'A rule needs an exception',
              'Ask the resources manager before the run, not after. Announced exceptions are usually granted.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
