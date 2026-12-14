import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'

import { describe, expect, it } from 'vitest'

import { exportFilename } from '@/app/api/export/_filename'
import { sanctioningAuthorityLabel, sanctioningStampText } from '@/components/leave/copy'
import {
  TimelineRail,
  type TimelineStep,
} from '@/components/leave/timeline-rail'
import { operationsCopy, orgCopy } from '@/components/operations/copy'
import { PROFILE_COPY } from '@/components/profile/copy'
import { InstituteRecord } from '@/components/profile/institute-record'
import { NOTIFICATION_CATEGORIES } from '@/components/profile/options'
import { REQUEST_COPY } from '@/components/requests/copy'

/**
 * White-label sweep for the UI/API layer.
 *
 * `src/lib/branding.ts` only brands the surfaces that ask it. This suite pins
 * the two layers that still carried CQST copy: the component tree and the API
 * routes (error pages, tokens, exports, probe mail). Anything user-visible must
 * name the active/record org or use neutral wording; only a functional
 * identifier, a stored enum value or a CQST-gated branch may keep the literal,
 * and each of those is listed once below.
 */

const render = ((): typeof import('react-dom/server') => {
  // Same loader as `src/server/email/render.ts`: react-dom/server is loaded at
  // runtime so a bundler never sees a static import of it.
  const nodeRequire = createRequire(import.meta.url)
  return nodeRequire('react-dom/server')
})()

function repoFile(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')
}

function repoDir(relative: string): string {
  return fileURLToPath(new URL(`../../${relative}`, import.meta.url))
}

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

/**
 * Every CQST literal still allowed in the swept paths, with the reason it is
 * functional rather than user-facing copy. A stale entry fails the suite, so
 * removing a gate or renaming a key shrinks this list instead of leaving a
 * hole behind it.
 */
const CQST_ALLOWLIST = [
  {
    file: 'src/components/layout/nav-config.ts',
    literal: "'cqst-server'",
    why: 'Nav condition key; the only branch it selects is gated by isCqstOrg().',
  },
  {
    file: 'src/components/layout/sidebar.tsx',
    literal: "'cqst.nav.collapsed.v1'",
    why: 'localStorage key for the collapsed rail; renaming it logs every user out of their preference.',
  },
  {
    file: 'src/components/notifications/notification-list.tsx',
    literal: 'cqst:notifications-changed',
    why: 'Window event name between the bell and the list, not a string a person reads.',
  },
  {
    file: 'src/components/notifications/notification-bell.tsx',
    literal: 'cqst:notifications-changed',
    why: 'Same window event, subscribed here.',
  },
  {
    file: 'src/components/pwa/install-banner.tsx',
    literal: "'cqst:install-banner-seen'",
    why: 'Dismissal key; it already exists in every installed browser, so renaming it would re-show the banner.',
  },
  {
    file: 'src/components/onboarding/onboarding-form.tsx',
    literal: "affiliation: 'cqst'",
    why: 'Default value of the stored `profiles.affiliation` enum, not a label.',
  },
  {
    file: 'src/components/profile/institute-record.tsx',
    literal: "cqst: 'CQST'",
    why: 'Display name for the stored affiliation enum value `cqst` (see the comment above it).',
  },
  {
    file: 'src/components/leave/data.ts',
    literal: 'CQST/LV/%/',
    why: 'Record-reference prefix used to resolve a serial number; the reference itself is minted per org.',
  },
  {
    file: 'src/app/api/join/options/route.ts',
    literal: "'affiliation', 'cqst'",
    why: 'Query value for the onboarding affiliation enum; no copy involved.',
  },
  {
    file: 'src/app/api/email-preview/[template]/route.ts',
    literal: "'x-cqst-preview'",
    why: 'Response header that names the previewed template; tooling reads it.',
  },
] as const

/** Token pages that must use the deployment label rather than a literal. */
const DEPLOYMENT_LABELLED_ROUTES = [
  'src/app/api/action/route.ts',
  'src/app/api/unsubscribe/route.ts',
  'src/app/api/checkin/route.ts',
] as const

interface SourceLiteral {
  file: string
  line: number
  snippet: string
}

function sweep(): { offenders: SourceLiteral[]; seen: Set<string> } {
  const allowlistByFile = new Map<string, string[]>()
  for (const rule of CQST_ALLOWLIST) {
    allowlistByFile.set(rule.file, [...(allowlistByFile.get(rule.file) ?? []), rule.literal])
  }

  const offenders: SourceLiteral[] = []
  const seen = new Set<string>()

  for (const dir of ['src/components', 'src/app/api'] as const) {
    const root = repoDir(dir)
    for (const absolute of sourceFiles(root)) {
      const file = `${dir}/${absolute
        .slice(root.length + 1)
        .replaceAll('\\', '/')}`

      let text = stripComments(readFileSync(absolute, 'utf8'))
      for (const literal of allowlistByFile.get(file) ?? []) {
        if (text.includes(literal)) seen.add(`${file}::${literal}`)
        text = text.split(literal).join('')
      }

      text.split('\n').forEach((line, index) => {
        if (line.includes('CQST')) {
          offenders.push({ file, line: index + 1, snippet: line.trim().slice(0, 120) })
        }
      })
    }
  }

  return { offenders, seen }
}

describe('no CQST literal in components or API routes', () => {
  it('is neutral or org-resolved everywhere outside the allowlist', () => {
    expect(sweep().offenders).toEqual([])
  })

  it('keeps every allowlist entry live', () => {
    const { seen } = sweep()
    const stale = CQST_ALLOWLIST.filter(
      (rule) => !seen.has(`${rule.file}::${rule.literal}`),
    ).map((rule) => `${rule.file} — ${rule.literal}`)

    expect(stale).toEqual([])
  })

  it('serves the public token pages under the deployment name', () => {
    for (const file of DEPLOYMENT_LABELLED_ROUTES) {
      const source = stripComments(repoFile(file))
      expect(source).toContain('appDisplayName')
      expect(source).not.toContain('Open the CQST')
    }
  })
})

describe('requests surface', () => {
  it('addresses the office and its members, not CQST', () => {
    const strings = [
      REQUEST_COPY.eyebrow,
      REQUEST_COPY.intro,
      REQUEST_COPY.supportNote,
      REQUEST_COPY.detail.unknownMember,
      REQUEST_COPY.detail.cancelHint,
      REQUEST_COPY.queue.intro,
      REQUEST_COPY.queue.unknownMember,
    ]
    for (const value of strings) expect(value).not.toContain('CQST')
    expect(REQUEST_COPY.eyebrow).toBe('To the office')
    expect(REQUEST_COPY.detail.unknownMember).toBe('Member')
  })
})

describe('leave surface', () => {
  it('prints the seat, not the tenant, on authority and stamp lines', () => {
    expect(sanctioningAuthorityLabel('chair')).toBe('Chairperson')
    expect(sanctioningStampText('chair')).toBe('Sanctioned by Chairperson')
    expect(sanctioningAuthorityLabel('dean_academics')).not.toContain('CQST')
    expect(sanctioningStampText('dean_academics')).not.toContain('CQST')
  })

  it('renders a decision step without a tenant suffix', () => {
    const steps: TimelineStep[] = [
      {
        id: 'chair',
        label: sanctioningAuthorityLabel('chair'),
        actorRole: 'Chair',
        state: 'current',
      },
    ]
    const html = render.renderToStaticMarkup(createElement(TimelineRail, { steps }))
    expect(html).toContain('Chairperson')
    expect(html).not.toContain('CQST')
  })
})

describe('operations surface', () => {
  it('describes the seats and freezes for the active organisation', () => {
    for (const value of [
      operationsCopy.freeze.description,
      operationsCopy.freeze.scopeOrg,
      orgCopy.description,
      orgCopy.chairTransferNote,
    ]) {
      expect(value).not.toContain('CQST')
    }
    expect(operationsCopy.freeze.scopeOrg).toBe('Whole organisation')
  })
})

describe('profile surface', () => {
  it('renders another affiliation without naming this tenant', () => {
    const html = render.renderToStaticMarkup(
      createElement(InstituteRecord, {
        data: {
          personalEmail: null,
          employeeId: null,
          academicRank: 'Professor',
          affiliation: 'sps',
          affiliationOther: null,
          researchDomains: [],
          officeLocation: null,
          webpage: null,
          groupCode: null,
          linuxUsername: null,
          computeTier: null,
          tools: [],
          labDesk: null,
          priorInstitution: null,
          highestDegree: null,
          orcid: null,
          googleScholar: null,
          softwareOther: null,
          tenureEnd: null,
          groupAdmin: false,
          currentResidence: null,
          taGuideName: null,
        },
      }),
    )
    expect(html).toContain('School of Physical Sciences')
    expect(html).not.toContain('CQST')
  })

  it('points office-owned corrections and notices at the office', () => {
    expect(PROFILE_COPY.identityHint).toBe('Held by the office. Contact them to correct these entries.')
    expect(PROFILE_COPY.guidesHint).not.toContain('CQST')
    expect(PROFILE_COPY.rolesHint).not.toContain('CQST')

    const notices = NOTIFICATION_CATEGORIES.find((category) => category.key === 'announcements')
    expect(notices?.hint).toBe('Notices published by the office.')
  })
})

describe('register exports are filed under the exported org', () => {
  it('uses the org code, and a neutral prefix when none is known', () => {
    expect(exportFilename('SCEE', 'leave', 'Q1-2026')).toBe('scee-leave-Q1-2026.xls')
    expect(exportFilename('CQST', 'claims', 'Q1-2026')).toBe('cqst-claims-Q1-2026.xls')
    expect(exportFilename('', 'claims', 'Q1-2026')).toBe('portal-claims-Q1-2026.xls')
  })
})
