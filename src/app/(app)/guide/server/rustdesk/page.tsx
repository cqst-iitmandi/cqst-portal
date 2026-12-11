import type { Metadata } from 'next'
import Link from 'next/link'

import {
  GuideFigure,
  GuideNote,
  GuideSection,
  GuideSteps,
  GuideTable,
} from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'GUI access (RustDesk)' }

export default async function RustdeskGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/rustdesk"
      title="GUI access with RustDesk"
      lede="RustDesk streams the single physical monitor of the workstation. That makes it an exclusive resource: one person at a time, always announced, always disconnected when finished."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Confirm that the tool genuinely needs a GUI before asking for a desktop slot; most work, including plotting and notebooks, is better over SSH.',
        scholar:
          'Request a slot from the resources manager, announce when you start, and disconnect the moment you finish. Never leave an idle session open.',
        resources:
          'Whitelist the person’s client, issue the host details privately, keep the whitelist current, and rotate the host password when someone leaves or a laptop is lost.',
        office:
          'Desktop access is not an office-provisioned account; route every request to the resources manager.',
      }}
    >
      <GuideSection
        id="policy"
        title="When GUI access is allowed"
        description="Everything in the rest of this guide works without a desktop. RustDesk exists for the exceptions."
      >
        <GuideTable
          columns={['Allowed', 'Not a reason to ask']}
          rows={[
            [
              'A licensed application that has no command-line equivalent and must run on the workstation.',
              '“It is easier to see the files.” Use SCP, VS Code or the terminal.',
            ],
            [
              'A one-off configuration or diagnostic task that needs the physical desktop.',
              'Running a training job. Use the GPU queue, which is fairer and survives disconnects.',
            ],
            [
              'A supervised session agreed with the person who normally uses the desktop.',
              'Watching video or leaving a browser open on the shared screen.',
            ],
          ]}
        />

        <GuideNote title="Three rules that are enforced" tone="danger">
          <p>
            <strong>1.</strong> Message the CQST group before you start a GUI session.{' '}
            <strong>2.</strong> Never leave an idle session open. <strong>3.</strong>{' '}
            Disconnect the moment you are done — do not minimise the window and walk away.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="request"
        title="How to request GUI access"
        description="The resources manager holds the whitelist and the host credentials. This page deliberately does not publish them."
      >
        <GuideSteps>
          <li>
            Download the RustDesk client from the official site,{' '}
            <code>https://rustdesk.com</code>. The site itself warns about copycat
            domains; use the <strong>Download</strong> button on that page only.
          </li>
          <li>
            Install it with the defaults. On Windows, SmartScreen may say “Windows
            protected your PC” — choose <strong>More info</strong>, then{' '}
            <strong>Run anyway</strong>. That is the normal prompt for a small publisher.
          </li>
          <li>
            Open RustDesk and note the nine-digit <strong>ID</strong> shown for your
            laptop. That is your client identity, not a password.
          </li>
          <li>
            Send the request to the resources manager with your name, roll number or
            email, the ID, the tool you need, and the time window. A short message is
            enough.
          </li>
          <li>
            The resources manager whitelists your ID and gives you the host ID and access
            password privately. Do not post them in a group, a ticket or a screenshot.
          </li>
        </GuideSteps>

        <GuideNote title="Nothing connects until you are whitelisted" tone="warn">
          <p>
            A client that is not on the whitelist is dropped by the server, usually as a
            connection timeout or an immediate disconnect. If your settings look right and
            it still fails, ask the resources manager whether your ID was added — do not
            keep retrying.
          </p>
        </GuideNote>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Passwords are never repeated on this page. The same rule applies to the SSH
          credentials: the{' '}
          <Link
            href="/guide/server"
            className="font-medium text-ink underline underline-offset-4"
          >
            server access overview
          </Link>{' '}
          is the only place the portal shows a credential, and only to the roles allowed
          to use it.
        </p>
      </GuideSection>

      <GuideSection
        id="install"
        title="The two screens you will see"
        description="Both are from the official client and installer; neither contains a CQST host ID or password."
      >
        <GuideFigure
          src="/guide/server/rustdesk/official-site.png"
          width={2880}
          height={1150}
          alt="The official rustdesk.com home page with the Download button, the scam warning banner and the note that rustdesk.com is the only official domain"
          caption="Download only from rustdesk.com. The site itself warns about copycat domains; the vendor’s demo window below this crop is not a CQST machine."
        />

        <GuideFigure
          src="/guide/server/rustdesk/installer.png"
          width={2720}
          height={854}
          alt="Windows SmartScreen prompt for the RustDesk installer beside the RustDesk 1.5.5 setup wizard"
          caption="The two dialogs to expect: SmartScreen on the left, the normal setup wizard on the right. Accept the defaults."
        />
      </GuideSection>

      <GuideSection
        id="session"
        title="During and after the session"
        description="You are driving a physical screen that someone else may need next."
      >
        <GuideTable
          columns={['Behaviour', 'Why']}
          rows={[
            [
              'Announce in the group before connecting',
              'Someone may be mid-task on the physical screen.',
            ],
            [
              'Close heavy GUI applications before disconnecting',
              'They keep running and consuming RAM after you leave.',
            ],
            [
              'Copy files with SCP, not RustDesk file transfer',
              'Faster, verifiable, and it does not disturb the screen.',
            ],
            [
              'Log out of the desktop session when done, if nobody else is using it',
              'A logged-in idle session holds memory and the display.',
            ],
            [
              'Never change network, display or power settings',
              'A resolution, sleep or network change can lock everyone out.',
            ],
          ]}
        />
      </GuideSection>

      <GuideSection
        id="errors"
        title="RustDesk troubleshooting"
        description="The client status tells you whether the problem is local, the whitelist, or the network."
      >
        <GuideTable
          columns={['Symptom', 'Cause and fix']}
          rows={[
            [
              'Status stays grey or “Not ready”',
              'Wrong server settings, or you are not on the campus network. Ask the resources manager to re-check the client configuration.',
            ],
            [
              '“Connection timeout” after clicking Connect',
              'Your ID is not whitelisted yet, or you are off campus without the VPN.',
            ],
            [
              'Black screen after connecting',
              'The physical session is at the login screen, or another person is logged in. Ask the group.',
            ],
            [
              '“Password incorrect”',
              'The desktop password is separate from your SSH password. Request it again rather than guessing.',
            ],
            [
              'Screen freezes while the mouse still moves',
              'Bandwidth. Lower the image quality in the session toolbar.',
            ],
            [
              'Someone connects while you are working',
              'Two people cannot share the screen meaningfully. Coordinate in the group and yield.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
