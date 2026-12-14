import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { AccountCreatedEmail, preview as accountCreated } from '@/emails/account-created'
import { EventReminderEmail, preview as eventReminder } from '@/emails/event-reminder'
import {
  HallBookingDecisionEmail,
  preview as hallDecision,
} from '@/emails/hall-booking-decision'
import {
  HallBookingRequestEmail,
  preview as hallRequest,
} from '@/emails/hall-booking-request'
import { InvitationEmail, preview as invitation } from '@/emails/invitation'
import { MeetingInvitationEmail, preview as meeting } from '@/emails/meeting-invitation'
import { PasswordResetEmail, preview as passwordReset } from '@/emails/password-reset'
import { ReceiptEmail, preview as receipt } from '@/emails/receipt'
import { emailSubjects } from '@/emails/registry'
import { NAV_SECTIONS, navForRoles } from '@/components/layout/nav-config'
import { renderEmailNow } from '@/server/email/render'

/**
 * White-label sweep for the current feature set.
 *
 * The branding core (`src/lib/branding.ts`) only helps the surfaces that ask it.
 * These tests pin the surfaces that used to hard-code CQST: transactional mail,
 * the authenticated chrome, error/empty copy and the CQST-only server guide.
 * They also guard against a new CQST literal quietly reappearing in `(app)/`.
 */

const repoFile = (relative: string) =>
  readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')

const escaped = (relative: string) =>
  fileURLToPath(new URL(`../../${relative}`, import.meta.url))

/**
 * Comments may name CQST (they explain why there is no default tenant); only
 * shipped strings matter. `//` is left alone when it belongs to a URL.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = `${dir}/${entry}`
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\./.test(entry)) files.push(full)
  }
  return files
}

describe('transactional email subjects carry the org tag', () => {
  it('uses the org code when one is known', () => {
    expect(emailSubjects.invitation('CQST')).toContain('[CQST]')
    expect(emailSubjects.passwordReset('SCEE')).toBe(
      '[SCEE] Reset your SCEE Portal password',
    )
    expect(emailSubjects.accountCreated('SCEE')).toBe(
      '[SCEE] Your SCEE Portal account and first sign-in',
    )
    expect(emailSubjects.eventReminder('Seminar', 'SCEE')).toBe(
      '[SCEE] Reminder: Seminar',
    )
  })

  it('is neutral, not CQST, when no org is known', () => {
    for (const subject of [
      emailSubjects.invitation(),
      emailSubjects.passwordReset(null),
      emailSubjects.accountCreated(undefined),
      emailSubjects.eventReminder('Seminar', null),
    ]) {
      expect(subject).not.toContain('CQST')
      expect(subject).toContain('[Portal]')
    }
  })
})

describe('templates render another org without a CQST leak', () => {
  /**
   * The fixtures keep CQST record references (that is what the database mints
   * for CQST rows); each case overrides the reference/URLs so the only org
   * signal in the message is the one under test.
   */
  function renderForOrg<P extends { orgCode?: string | null }>(
    Component: (props: P) => ReactElement,
    props: P,
  ): { html: string; text: string } {
    return renderEmailNow(createElement(Component, { ...props, orgCode: 'SCEE' }))
  }

  const cases: ReadonlyArray<readonly [string, () => { html: string; text: string }]> = [
    [
      'account created',
      () =>
        renderForOrg(AccountCreatedEmail, {
          ...accountCreated,
          signInUrl: 'https://portal.example.edu/login',
        }),
    ],
    [
      'invitation',
      () =>
        renderForOrg(InvitationEmail, {
          ...invitation,
          acceptUrl: 'https://portal.example.edu/invite/t',
        }),
    ],
    [
      'password reset',
      () =>
        renderForOrg(PasswordResetEmail, {
          ...passwordReset,
          resetUrl: 'https://portal.example.edu/reset?t=1',
        }),
    ],
    [
      'receipt',
      () =>
        renderForOrg(ReceiptEmail, {
          ...receipt,
          reference: 'SCEE/LV/2026/0042',
          portalUrl: 'https://portal.example.edu/leave/SCEE-LV-2026-0042',
        }),
    ],
    [
      'event reminder',
      () =>
        renderForOrg(EventReminderEmail, {
          ...eventReminder,
          portalUrl: 'https://portal.example.edu/calendar/event',
        }),
    ],
    [
      'hall request',
      () =>
        renderForOrg(HallBookingRequestEmail, {
          ...hallRequest,
          reference: 'SCEE/HB/2027/0014',
          roomName: 'Seminar Hall',
          actionUrl: 'https://portal.example.edu/api/action?t=1',
          portalUrl: 'https://portal.example.edu/bookings/SCEE-HB-2027-0014',
        }),
    ],
    [
      'hall decision',
      () =>
        renderForOrg(HallBookingDecisionEmail, {
          ...hallDecision,
          reference: 'SCEE/HB/2027/0014',
          roomName: 'Seminar Hall',
          recordUrl: 'https://portal.example.edu/bookings/SCEE-HB-2027-0014',
          portalUrl: 'https://portal.example.edu/bookings/SCEE-HB-2027-0014',
        }),
    ],
    [
      'meeting invitation',
      () =>
        renderForOrg(MeetingInvitationEmail, {
          ...meeting,
          reference: 'SCEE/MTG/2027/0007',
          actionUrl: 'https://portal.example.edu/meetings/SCEE-MTG-2027-0007',
          portalUrl: 'https://portal.example.edu/meetings/SCEE-MTG-2027-0007',
        }),
    ],
  ]

  for (const [label, sample] of cases) {
    it(`${label} — names SCEE, never CQST`, () => {
      const { html, text } = sample()
      expect(html).not.toContain('CQST')
      expect(text).not.toContain('CQST')
      expect(html).toContain('SCEE')
    })
  }

  it('falls back to the neutral Portal wordmark', () => {
    const { html } = renderEmailNow(
      createElement(InvitationEmail, { ...invitation, orgCode: null }),
    )
    expect(html).toContain('invited you to the Portal')
    expect(html).not.toContain('CQST')
  })
})

describe('CQST-only server guide is resolved from the active org', () => {
  const allRoles = [
    ...new Set(NAV_SECTIONS.flatMap((section) => section.items.flatMap((item) => item.roles))),
  ]
  const hrefs = (sections: ReturnType<typeof navForRoles>) =>
    sections.flatMap((section) => section.items.map((item) => item.href))

  it('shows the nav item for CQST and hides it elsewhere', () => {
    expect(hrefs(navForRoles(allRoles, { orgCode: 'CQST' }))).toContain('/guide/server')
    expect(hrefs(navForRoles(allRoles, { orgCode: 'SCEE' }))).not.toContain('/guide/server')
    expect(hrefs(navForRoles(allRoles, { orgCode: null }))).not.toContain('/guide/server')
  })

  it('preserves every other group, item and their order', () => {
    const cqst = navForRoles(allRoles, { orgCode: 'CQST' })
    const other = navForRoles(allRoles, { orgCode: 'SCEE' })

    expect(other.map((section) => section.id)).toEqual(cqst.map((section) => section.id))
    expect(hrefs(other)).toEqual(hrefs(cqst).filter((href) => href !== '/guide/server'))
  })

  it('gates the guide index card on the same condition', () => {
    const guide = stripComments(repoFile('src/app/(app)/guide/page.tsx'))
    expect(guide).toContain('showServerGuide')
    expect(guide).toContain('isCqstOrg')
  })

  it('renders a neutral state instead of the CQST machine', () => {
    const layout = repoFile('src/app/(app)/guide/server/layout.tsx')
    expect(layout).toContain('isCqstOrg')
    expect(layout).toContain('Not available for this organisation')
  })
})

describe('source contracts — no CQST literal in generic copy', () => {
  const genericSources = [
    'src/app/error.tsx',
    'src/app/(app)/error.tsx',
    'src/app/(app)/not-found.tsx',
    'src/app/(app)/layout.tsx',
    'src/app/(app)/dashboard/page.tsx',
    'src/app/(app)/announcements/page.tsx',
    'src/app/(app)/announcements/[id]/page.tsx',
    'src/app/(app)/calendar/page.tsx',
    'src/app/(app)/calendar/[slug]/page.tsx',
    'src/app/(app)/calendar/academic/page.tsx',
    'src/app/(app)/claims/new/page.tsx',
    'src/app/(app)/compute/page.tsx',
    'src/app/(app)/tickets/page.tsx',
    'src/app/(app)/guide/page.tsx',
    'src/app/join/page.tsx',
    'src/app/join/verify/page.tsx',
    'src/app/join/guide/[token]/page.tsx',
    'src/components/ui/inline-error.tsx',
    'src/server/email/brand.ts',
    'src/server/email/digest.ts',
    'src/server/email/notify.ts',
    'src/server/email/queue.ts',
    'src/server/email/org-brand.ts',
    'src/server/actions/auth.ts',
  ] as const

  for (const relative of genericSources) {
    it(`${relative} names the active org, never CQST`, () => {
      expect(stripComments(repoFile(relative))).not.toMatch(/CQST/)
    })
  }

  it('accounts mail uses the account org rather than a compiled-in label', () => {
    const accounts = stripComments(repoFile('src/server/actions/accounts.ts'))
    expect(accounts).toContain('resolveEmailOrg')
    expect(accounts).not.toMatch(/CQST (Portal|office)/)
  })

  it('sweeps every other (app) page, with the CQST-only exceptions listed', () => {
    // A CQST literal is legitimate only here:
    //   guide/server/**          — the CQST-only guide's own content
    //   admin/org/page.tsx       — the seeded-org DB fallback for the console
    //   admin/platform/page.tsx  — labels the seeded home org in the platform list
    //   resources/page.tsx       — the gated CQST workstation block
    const allowed = [
      '/guide/server/',
      '/admin/org/page.tsx',
      '/admin/platform/page.tsx',
      '/resources/page.tsx',
    ]
    const root = escaped('src/app/(app)')

    const offenders = sourceFiles(root)
      .filter((file) => {
        const relative = file.slice(root.length + 1).replaceAll('\\', '/')
        return !allowed.some((suffix) =>
          suffix.endsWith('/') ? `/${relative}`.includes(suffix) : `/${relative}`.endsWith(suffix),
        )
      })
      .filter((file) => /CQST/.test(stripComments(readFileSync(file, 'utf8'))))
      .map((file) => file.slice(root.length + 1).replaceAll('\\', '/'))

    expect(offenders).toEqual([])
  })

  it('keeps the CQST-only exceptions genuinely gated', () => {
    expect(repoFile('src/app/(app)/resources/page.tsx')).toContain('isCqstOrg')
    expect(repoFile('src/app/(app)/resources/page.tsx')).toContain('showCqstWorkstation')
  })
})
