import type { Metadata } from 'next'
import Link from 'next/link'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { orgBranding } from '@/lib/branding'
import { isCqstOrg } from '@/lib/org-features'
import {
  CAPABILITIES,
  ROLE_GUIDES,
  ROLE_ORDER,
  ROLE_SHORT,
  USE_CASES,
} from '@/lib/roles-guide'
import { requirePageAccess } from '@/server/auth/guard'
import { cn } from '@/lib/utils'
import type { RoleKey } from '@/lib/rbac'

export const metadata: Metadata = { title: 'Roles & guide' }

const guideByKey = new Map(ROLE_GUIDES.map((guide) => [guide.key, guide]))

function guidesFor(roles: readonly RoleKey[]) {
  return roles.flatMap((role) => {
    const guide = guideByKey.get(role)
    return guide ? [guide] : []
  })
}

export default async function GuidePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>
}) {
  const session = await requirePageAccess('/guide')
  const { view } = await searchParams
  // The server guide is CQST's own machine; the index card follows the nav gate
  // so another org is never offered a page it cannot read.
  const showServerGuide = isCqstOrg(session.orgCode)
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  // The full reference is a super-admin view; everyone else is scoped to their
  // own grants. Holding several roles shows the union, never someone else's card.
  const isSuperAdmin = session.roles.includes('super_admin')
  const showAll = isSuperAdmin && view === 'all'

  const heldRoles = ROLE_ORDER.filter((role) => session.roles.includes(role))
  const focusRoles = showAll ? [...ROLE_ORDER] : heldRoles
  const cards = guidesFor(focusRoles)

  const matrix = showAll
    ? CAPABILITIES
    : CAPABILITIES.filter((row) => row.roles.some((role) => focusRoles.includes(role)))

  return (
    <div className="space-y-9">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Reference</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Roles and access
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          Who can do what, and where each task happens. Access is enforced on the server;
          a hidden button is not a permission.
        </p>
      </header>

      <section aria-labelledby="guide-index" className="space-y-3">
        <div>
          <h2 id="guide-index" className="font-display text-xl text-ink">
            Guide index
          </h2>
          <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
            {showServerGuide
              ? 'Two references beyond this page: the server and HPC guide, and how to install the portal on your own device.'
              : 'One reference beyond this page: how to install the portal on your own device.'}
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {showServerGuide ? (
            <Link
              href="/guide/server"
              className="flex flex-wrap items-start justify-between gap-3 rounded-sm border border-line bg-surface px-4 py-3 transition-colors hover:border-line-strong hover:bg-paper"
            >
              <div>
                <p className="text-[13px] font-semibold text-ink">
                  Server &amp; HPC access
                </p>
                <p className="mt-0.5 text-[12px] text-ink-500">
                  SSH, Pueue queues, NAS, fair-use limits, installed software and who
                  provisions accounts.
                </p>
              </div>
              <span className="text-[12px] font-medium text-gold-700">Open guide →</span>
            </Link>
          ) : null}

          <Link
            href="/install"
            className="flex flex-wrap items-start justify-between gap-3 rounded-sm border border-line bg-surface px-4 py-3 transition-colors hover:border-line-strong hover:bg-paper"
          >
            <div>
              <p className="text-[13px] font-semibold text-ink">Install the portal</p>
              <p className="mt-0.5 text-[12px] text-ink-500">
                Add the portal to your home screen, or install the Android app from the
                signed APK.
              </p>
            </div>
            <span className="text-[12px] font-medium text-gold-700">Open guide →</span>
          </Link>
        </div>
      </section>

      <section aria-labelledby="your-role" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 id="your-role" className="font-display text-xl text-ink">
              {heldRoles.length > 1 ? 'Your roles' : 'Your role'}
            </h2>
            <StatusStamp variant="info">
              {session.roles.length > 0
                ? session.roles.map((role) => ROLE_SHORT[role]).join(' · ')
                : 'No role assigned'}
            </StatusStamp>
          </div>

          {isSuperAdmin ? (
            <nav
              aria-label="Guide scope"
              className="inline-flex items-center gap-1 rounded-sm border border-line bg-surface p-1"
            >
              <Link
                href="/guide"
                aria-current={showAll ? undefined : 'page'}
                className={cn(
                  'rounded-xs px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                  showAll ? 'text-ink-500 hover:text-ink' : 'bg-ink text-paper',
                )}
              >
                Your roles
              </Link>
              <Link
                href="/guide?view=all"
                aria-current={showAll ? 'page' : undefined}
                className={cn(
                  'rounded-xs px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                  showAll ? 'bg-ink text-paper' : 'text-ink-500 hover:text-ink',
                )}
              >
                All roles
              </Link>
            </nav>
          ) : null}
        </div>

        <p className="text-[12px] text-ink-500">
          You are signed in as{' '}
          <span className="font-mono text-ink">{session.roleLabel}</span>. Roles are
          additive: you receive the union of all held roles.
          {showAll
            ? ' This is the complete reference, shown because you are a super administrator.'
            : isSuperAdmin
              ? ' Switch to All roles for the complete reference.'
              : null}
        </p>

        {cards.length === 0 ? (
          <div className="rounded-sm border border-line bg-surface">
            <p className="px-5 py-6 text-[13px] leading-relaxed text-ink-500">
              No role is granted to this account yet. Once a role is assigned, its guide
              appears here.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {cards.map((guide) => {
              const isMine = session.roles.includes(guide.key)

              return (
                <Card
                  key={guide.key}
                  className={cn(isMine && 'border-gold/60 bg-gold-50/30')}
                >
                  <CardHeader className="flex-row items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base">{guide.title}</CardTitle>
                      <p className="mt-1 text-[11px] text-ink-400">
                        Lands on {guide.landsAt}
                      </p>
                    </div>
                    {isMine ? <StatusStamp variant="pending">You</StatusStamp> : null}
                  </CardHeader>

                  <CardContent className="space-y-3">
                    <p className="text-[12px] leading-relaxed text-ink-600">
                      {guide.purpose}
                    </p>

                    <div>
                      <p className="text-stamp text-ink-400">Can</p>
                      <ul className="mt-1.5 space-y-1 text-[12px] leading-relaxed text-ink-600">
                        {guide.can.map((item) => (
                          <li key={item} className="flex gap-2">
                            <span aria-hidden="true" className="text-success">
                              +
                            </span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <p className="text-stamp text-ink-400">Cannot</p>
                      <ul className="mt-1.5 space-y-1 text-[12px] leading-relaxed text-ink-400">
                        {guide.cannot.map((item) => (
                          <li key={item} className="flex gap-2">
                            <span aria-hidden="true">−</span>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="matrix">
        <h2 id="matrix" className="font-display text-xl text-ink">
          Capability matrix
        </h2>
        <p className="mt-1 text-[12px] text-ink-500">
          {showAll
            ? 'A dot means the role holds that capability. Scope is still enforced per record.'
            : 'Filtered to the roles you hold. A dot means that role holds the capability; scope is still enforced per record.'}
        </p>

        {focusRoles.length === 0 ? (
          <div className="mt-3 rounded-sm border border-line bg-surface">
            <p className="px-5 py-6 text-[13px] leading-relaxed text-ink-500">
              There is no capability to show until a role is granted.
            </p>
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-sm border border-line bg-surface">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  <th
                    scope="col"
                    className="text-stamp px-3 py-2.5 font-normal text-ink-400"
                  >
                    Capability
                  </th>
                  {focusRoles.map((role) => (
                    <th
                      key={role}
                      scope="col"
                      className="text-stamp px-2 py-2.5 text-center font-normal text-ink-400"
                    >
                      {ROLE_SHORT[role]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.map((row) => (
                  <tr
                    key={`${row.area}-${row.capability}`}
                    className="border-b border-line last:border-0"
                  >
                    <td className="px-3 py-2.5">
                      <span className="font-mono text-[10px] tracking-wide text-ink-300 uppercase">
                        {row.area}
                      </span>
                      <span className="block text-[12px] text-ink-700">
                        {row.capability}
                      </span>
                    </td>
                    {focusRoles.map((role) => (
                      <td key={role} className="px-2 py-2.5 text-center">
                        {row.roles.includes(role) ? (
                          <span
                            className="text-success"
                            aria-label={`${ROLE_SHORT[role]} allowed`}
                          >
                            ●
                          </span>
                        ) : (
                          <span className="text-line-strong" aria-hidden="true">
                            ·
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showAll ? null : (
        <section aria-labelledby="other-roles">
          <h2 id="other-roles" className="font-display text-xl text-ink">
            All roles at a glance
          </h2>
          <p className="mt-1 text-[12px] text-ink-500">
            One line per role. Open a role&apos;s full guide only if you hold it.
          </p>

          <div className="mt-3 overflow-x-auto rounded-sm border border-line bg-surface">
            <table className="w-full min-w-[34rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  <th
                    scope="col"
                    className="text-stamp px-3 py-2.5 font-normal text-ink-400"
                  >
                    Role
                  </th>
                  <th
                    scope="col"
                    className="text-stamp px-3 py-2.5 font-normal text-ink-400"
                  >
                    What it is
                  </th>
                  <th
                    scope="col"
                    className="text-stamp px-3 py-2.5 font-normal text-ink-400"
                  >
                    <span className="sr-only">Granted to you</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {ROLE_ORDER.map((role) => {
                  const guide = guideByKey.get(role)
                  if (!guide) return null
                  const isMine = session.roles.includes(role)

                  return (
                    <tr key={role} className="border-b border-line last:border-0">
                      <td className="px-3 py-2.5 text-[12px] whitespace-nowrap text-ink">
                        {ROLE_SHORT[role]}
                      </td>
                      <td className="px-3 py-2.5 text-[12px] leading-relaxed text-ink-500">
                        {guide.summary}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {isMine ? <StatusStamp variant="pending">You</StatusStamp> : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section aria-labelledby="use-cases">
        <h2 id="use-cases" className="font-display text-xl text-ink">
          How it is actually used
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {USE_CASES.map((useCase) => (
            <Card key={useCase.title}>
              <CardHeader>
                <CardTitle className="text-[15px]">{useCase.title}</CardTitle>
                <p className="mt-1 font-mono text-[10px] tracking-wide text-gold-700 uppercase">
                  {useCase.actor}
                </p>
              </CardHeader>
              <CardContent>
                <ol className="space-y-1.5 text-[12px] leading-relaxed text-ink-600">
                  {useCase.steps.map((step, index) => (
                    <li key={step} className="flex gap-2">
                      <span className="font-mono text-[10px] text-ink-300">
                        {index + 1}
                      </span>
                      {step}
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <CircuitRule label={`${org.shortName} · IIT Mandi`} />
    </div>
  )
}
