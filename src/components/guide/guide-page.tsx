import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowLeft, ShieldCheck } from 'lucide-react'

import { Card, CardContent } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { ServerSectionFooter } from '@/components/guide/server-sections'
import type { RoleKey } from '@/lib/rbac'

export type GuideAudience = 'professor' | 'scholar' | 'resources' | 'office'

/**
 * One sentence per audience. Every page must say what its own procedure means
 * for each role, so the page stays useful for whoever opens it, not only for
 * the account that happens to hold the usual role.
 */
export type GuideRoleNotes = Record<GuideAudience, string>

const AUDIENCES: readonly { key: GuideAudience; label: string }[] = [
  { key: 'professor', label: 'Professor' },
  { key: 'scholar', label: 'Scholar' },
  { key: 'resources', label: 'Resources manager' },
  { key: 'office', label: 'Administration' },
]

const SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
  'project_staff',
  'intern',
]

/** Mirrors the portal's role groups; the union of held roles applies. */
function audiencesFor(roles: readonly RoleKey[]): GuideAudience[] {
  const held = new Set<GuideAudience>()

  if (roles.includes('prof')) held.add('professor')
  if (roles.some((role) => SCHOLAR_ROLES.includes(role))) held.add('scholar')
  if (roles.includes('resources_manager')) held.add('resources')
  if (
    roles.some((role) => role === 'office' || role === 'chair' || role === 'super_admin')
  ) {
    held.add('office')
  }

  return AUDIENCES.filter((audience) => held.has(audience.key)).map(
    (audience) => audience.key,
  )
}

export interface GuidePageProps {
  /** Canonical href of this page, used for the previous/next footer. */
  section: string
  title: string
  lede: string
  roles: readonly RoleKey[]
  roleLabel: string
  roleNotes: GuideRoleNotes
  children: ReactNode
}

/**
 * Shell for every server-guide subpage: breadcrumb, title, the role callout and
 * the section footer. Shared content stays shared; only the callout narrows to
 * the reader's own role.
 */
export function GuidePage({
  section,
  title,
  lede,
  roles,
  roleLabel,
  roleNotes,
  children,
}: GuidePageProps) {
  const audiences = audiencesFor(roles)
  const labels = new Map(AUDIENCES.map((audience) => [audience.key, audience.label]))

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <Link
          href="/guide/server"
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-500 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          Server &amp; HPC access
        </Link>
        <p className="text-stamp mt-4 text-gold-700">Server guide</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">{title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {lede}
        </p>
      </header>

      <Card className="border-gold-300 bg-gold-50/40">
        <CardContent className="space-y-3 py-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <ShieldCheck
              aria-hidden="true"
              className="size-4 shrink-0 text-gold-700"
              strokeWidth={1.75}
            />
            <p className="text-[12px] font-semibold text-ink">
              What this means for your role
            </p>
            <StatusStamp variant="info">{roleLabel}</StatusStamp>
          </div>

          {audiences.length > 0 ? (
            <ul className="space-y-2.5">
              {audiences.map((audience) => (
                <li
                  key={audience}
                  className="grid gap-1 sm:grid-cols-[9.5rem_1fr] sm:gap-3"
                >
                  <span className="text-stamp pt-0.5 text-gold-700">
                    {labels.get(audience)}
                  </span>
                  <span className="text-[12px] leading-relaxed text-ink-600">
                    {roleNotes[audience]}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] leading-relaxed text-ink-600">
              No server-facing role is attached to this account, so this page is reference
              only. The resources manager grants server access; nothing here provisions an
              account by itself.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="space-y-9">{children}</div>

      <ServerSectionFooter current={section} />
    </div>
  )
}
