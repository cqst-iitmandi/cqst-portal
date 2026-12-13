import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Flag,
  Megaphone,
  ShieldCheck,
  Users,
} from 'lucide-react'

import { formatDateTime } from '@/components/admin/format'
import { platformCopy } from '@/components/platform/copy'
import { BreakGlassPanel } from '@/components/platform/break-glass-panel'
import { ChangelogForm } from '@/components/platform/changelog-form'
import { FlagToggleButton } from '@/components/platform/flag-toggle-button'
import { OrgLifecycleActions } from '@/components/platform/org-lifecycle-actions'
import { SetupOrgWizard } from '@/components/platform/setup-org-wizard'
import { buttonVariants } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { cn } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { listPlatformFlagsAction } from '@/server/actions/platform'
import {
  listBreakGlassHistory,
  listPlatformOrgs,
  listRecentChangelogs,
  listSetupHolders,
  readBreakGlassState,
  type HolderOption,
  type PlatformChangelog,
  type PlatformFlag,
  type PlatformOrg,
  type PlatformOrgChoice,
} from '@/server/queries/platform'
import { isPlatformFlagKey } from '@/server/services/platform-policy'

export const metadata: Metadata = {
  title: 'Platform console',
}

type Tab = 'organizations' | 'flags' | 'changelog' | 'access'

const TAB_ORDER: readonly Tab[] = ['organizations', 'flags', 'changelog', 'access']

function resolveTab(value: string | string[] | undefined): Tab {
  const raw = Array.isArray(value) ? value[0] : value
  return TAB_ORDER.find((tab) => tab === raw) ?? 'organizations'
}

function tabLabel(tab: Tab): string {
  if (tab === 'flags') return platformCopy.tabs.flags
  if (tab === 'changelog') return platformCopy.tabs.changelog
  if (tab === 'access') return platformCopy.tabs.access
  return platformCopy.tabs.orgs
}

function tabIcon(tab: Tab) {
  if (tab === 'flags') return Flag
  if (tab === 'changelog') return Megaphone
  if (tab === 'access') return ShieldCheck
  return Building2
}

/**
 * Super-administrator platform console. The route rule restricts it to
 * `super_admin`; `requirePageAccess` also enforces AAL2 and the account
 * lifecycle. The database remains the authority for every write.
 */
export default async function PlatformConsolePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>
}) {
  const session = await requirePageAccess('/admin/platform')
  const params = await searchParams
  const tab = resolveTab(params.tab)

  const [orgs, holders, flagsResult, changelogs, breakGlass, breakGlassHistory] =
    await Promise.all([
      listPlatformOrgs(),
      listSetupHolders(),
      listPlatformFlagsAction(),
      listRecentChangelogs(),
      readBreakGlassState(session.id),
      listBreakGlassHistory(session.id),
    ])

  const orgChoices: PlatformOrgChoice[] = orgs
    .filter((org) => org.active)
    .map((org) => ({ id: org.id, code: org.code, name: org.name }))

  const flags = flagsResult.ok ? flagsResult.flags : []
  const flagsError = flagsResult.ok ? null : flagsResult.message

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{platformCopy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {platformCopy.title}
          </h1>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-ink-500">
            {platformCopy.description}
          </p>
          <p className="mt-2 font-mono text-[11px] text-ink-400">
            {session.fullName} · {session.email}
          </p>
        </div>
        <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {platformCopy.backToAdmin}
        </Link>
      </header>

      <nav aria-label="Platform console sections" className="-mb-2 flex flex-wrap gap-1">
        {TAB_ORDER.map((entry) => {
          const Icon = tabIcon(entry)
          const active = entry === tab
          return (
            <Link
              key={entry}
              href={`/admin/platform?tab=${entry}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12px] font-medium transition-colors duration-150',
                active
                  ? 'border-gold text-ink'
                  : 'border-transparent text-ink-500 hover:text-ink',
              )}
            >
              <Icon aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {tabLabel(entry)}
            </Link>
          )
        })}
      </nav>

      {breakGlass.active ? (
        <div className="border-l-2 border-gold bg-gold-50/50 px-4 py-3">
          <p className="text-[12px] leading-relaxed text-ink-600">
            <ShieldCheck
              aria-hidden="true"
              strokeWidth={1.75}
              className="mr-1.5 inline size-3.5 text-gold-700"
            />
            {platformCopy.access.activeTitle} · {platformCopy.access.expires}{' '}
            {formatDateTime(breakGlass.expiresAt)} ·{' '}
            <Link
              href="/admin/platform?tab=access"
              className="font-medium underline underline-offset-2"
            >
              {platformCopy.access.end}
            </Link>
          </p>
        </div>
      ) : null}

      {tab === 'organizations' ? (
        <OrganizationsTab
          orgs={orgs}
          orgChoices={orgChoices}
          officeCandidates={holders.office}
          chairCandidates={holders.chair}
        />
      ) : null}

      {tab === 'flags' ? <FlagsTab flags={flags} error={flagsError} /> : null}

      {tab === 'changelog' ? <ChangelogTab changelogs={changelogs} /> : null}

      {tab === 'access' ? (
        <BreakGlassPanel state={breakGlass} history={breakGlassHistory} />
      ) : null}
    </div>
  )
}

function OrganizationsTab({
  orgs,
  orgChoices,
  officeCandidates,
  chairCandidates,
}: {
  orgs: PlatformOrg[]
  orgChoices: PlatformOrgChoice[]
  officeCandidates: HolderOption[]
  chairCandidates: HolderOption[]
}) {
  return (
    <div className="space-y-6">
      <div className="border-l-2 border-gold bg-gold-50/40 px-4 py-3">
        <p className="text-[12px] leading-relaxed text-ink-600">
          {platformCopy.orgs.boundary}
        </p>
        <p className="mt-1.5 text-[11px] leading-relaxed text-ink-500">
          {platformCopy.orgs.lifecycleNote}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.orgs.title}</CardTitle>
          <CardDescription>{platformCopy.orgs.description}</CardDescription>
        </CardHeader>
        <CardContent className="px-0 py-0">
          {orgs.length === 0 ? (
            <div className="px-5 py-5">
              <EmptyState
                icon={<Building2 aria-hidden="true" className="size-4" />}
                title={platformCopy.orgs.empty}
                description={platformCopy.orgs.emptyHint}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[56rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {[
                      platformCopy.orgs.columns.code,
                      platformCopy.orgs.columns.name,
                      platformCopy.orgs.columns.kind,
                      platformCopy.orgs.columns.status,
                      platformCopy.orgs.columns.setup,
                      platformCopy.orgs.columns.created,
                      platformCopy.orgs.columns.actions,
                    ].map((heading) => (
                      <th
                        key={heading}
                        scope="col"
                        className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orgs.map((org) => {
                    const complete = org.setupCompletedAt !== null
                    const isHome = org.code.toUpperCase() === 'CQST'
                    return (
                      <tr
                        key={org.id}
                        className="border-b border-line align-top last:border-0"
                      >
                        <td className="px-4 py-3 font-mono text-[11px] text-ink">
                          {org.code}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {org.name}
                          {isHome ? (
                            <span className="mt-1 block max-w-xs text-[11px] leading-relaxed text-ink-400">
                              {platformCopy.orgs.seededNote}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-500 capitalize">
                          {org.kind}
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp variant={org.active ? 'approved' : 'neutral'}>
                            {org.active
                              ? platformCopy.orgs.active
                              : platformCopy.orgs.inactive}
                          </StatusStamp>
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp variant={complete ? 'approved' : 'pending'}>
                            {complete
                              ? platformCopy.orgs.setupComplete
                              : platformCopy.orgs.setupIncomplete}
                          </StatusStamp>
                          {complete ? (
                            <p className="mt-1 text-[11px] text-ink-400">
                              {org.setupByName ?? '—'} ·{' '}
                              {formatDateTime(org.setupCompletedAt)}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-500">
                          {formatDateTime(org.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col items-start gap-2">
                            <OrgLifecycleActions
                              orgId={org.id}
                              orgCode={org.code}
                              active={org.active}
                              isHome={isHome}
                            />
                            <Link
                              href={`/admin/org?org=${org.id}`}
                              className="text-[11px] font-medium text-ink-500 underline-offset-2 hover:text-ink hover:underline"
                            >
                              {platformCopy.accounts.seats}
                            </Link>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.orgs.wizardTitle}</CardTitle>
          <CardDescription>{platformCopy.orgs.wizardDescription}</CardDescription>
        </CardHeader>
        <CardContent>
          <SetupOrgWizard
            orgChoices={orgChoices}
            officeCandidates={officeCandidates}
            chairCandidates={chairCandidates}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.accounts.title}</CardTitle>
          <CardDescription>{platformCopy.accounts.description}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/admin/users"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Users aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {platformCopy.accounts.action}
              <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            </Link>
            <Link
              href="/admin/org"
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              <Building2 aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {platformCopy.accounts.seats}
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

function FlagsTab({ flags, error }: { flags: PlatformFlag[]; error: string | null }) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.flags.title}</CardTitle>
          <CardDescription>{platformCopy.flags.description}</CardDescription>
        </CardHeader>
        <CardContent className="px-0 py-0">
          {error ? (
            <p role="status" className="px-5 py-4 text-[12px] text-danger">
              {error}
            </p>
          ) : flags.length === 0 ? (
            <div className="px-5 py-5">
              <EmptyState
                icon={<Flag aria-hidden="true" className="size-4" />}
                title={platformCopy.flags.empty}
                description={platformCopy.flags.emptyHint}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[44rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {[
                      platformCopy.flags.columns.key,
                      platformCopy.flags.columns.state,
                      platformCopy.flags.columns.description,
                      platformCopy.flags.columns.updated,
                      '',
                    ].map((heading, index) => (
                      <th
                        key={heading || `action-${index}`}
                        scope="col"
                        className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {flags.map((flag) => (
                    <tr
                      key={flag.key}
                      className="border-b border-line align-top last:border-0"
                    >
                      <td className="px-4 py-3 font-mono text-[11px] break-all text-ink">
                        {flag.key}
                      </td>
                      <td className="px-4 py-3">
                        <StatusStamp variant={flag.enabled ? 'approved' : 'neutral'}>
                          {flag.enabled ? platformCopy.flags.on : platformCopy.flags.off}
                        </StatusStamp>
                      </td>
                      <td className="max-w-sm px-4 py-3 text-[12px] leading-relaxed text-ink-500">
                        {flag.description ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-ink-400">
                        {flag.updatedByName ?? platformCopy.flags.noUpdater}
                        <span className="mt-0.5 block">
                          {formatDateTime(flag.updatedAt)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <FlagToggleButton
                          flagKey={flag.key}
                          enabled={flag.enabled}
                          editable={isPlatformFlagKey(flag.key)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-[11px] leading-relaxed text-ink-400">
        {platformCopy.flags.readonlyNote}
      </p>
    </div>
  )
}

function ChangelogTab({ changelogs }: { changelogs: PlatformChangelog[] }) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.changelog.formTitle}</CardTitle>
          <CardDescription>{platformCopy.changelog.description}</CardDescription>
        </CardHeader>
        <CardContent>
          <ChangelogForm />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{platformCopy.changelog.recentTitle}</CardTitle>
        </CardHeader>
        <CardContent className="px-0 py-0">
          {changelogs.length === 0 ? (
            <div className="px-5 py-5">
              <EmptyState
                icon={<Megaphone aria-hidden="true" className="size-4" />}
                title={platformCopy.changelog.recentEmpty}
                description={platformCopy.changelog.description}
              />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {changelogs.map((entry) => (
                <li key={entry.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-[13px] font-medium text-ink">{entry.title}</p>
                    <StatusStamp variant="info">
                      {entry.publishedAt ? formatDateTime(entry.publishedAt) : 'Draft'}
                    </StatusStamp>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-ink-400">
                    {entry.slug ?? entry.id.slice(0, 8)}
                    {entry.authorName
                      ? ` · ${platformCopy.changelog.by} ${entry.authorName}`
                      : ''}
                  </p>
                  <p className="mt-1.5 line-clamp-3 text-[12px] leading-relaxed whitespace-pre-wrap text-ink-500">
                    {entry.bodyMd}
                  </p>
                  <Link
                    href={`/announcements/${entry.id}`}
                    className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-ink-600 hover:text-ink"
                  >
                    {platformCopy.changelog.view}
                    <ArrowRight
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className="size-3"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
