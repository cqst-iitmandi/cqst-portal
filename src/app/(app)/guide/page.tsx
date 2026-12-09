import type { Metadata } from 'next'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { CircuitRule } from '@/components/ui/circuit-rule'
import {
  CAPABILITIES,
  ROLE_GUIDES,
  ROLE_ORDER,
  ROLE_SHORT,
  USE_CASES,
} from '@/lib/roles-guide'
import { requirePageAccess } from '@/server/auth/guard'
import { cn } from '@/lib/utils'

export const metadata: Metadata = { title: 'Roles & guide' }

export default async function GuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <div className="space-y-9">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Reference</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Roles and access
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          Who can do what, and where each task happens. Access is enforced on the
          server; a hidden button is not a permission.
        </p>
      </header>

      <section aria-labelledby="your-role">
        <div className="flex items-center gap-3">
          <h2 id="your-role" className="font-display text-xl text-ink">
            Your role
          </h2>
          <StatusStamp variant="info">
            {session.roles.length > 0
              ? session.roles.map((role) => ROLE_SHORT[role]).join(' · ')
              : 'No role assigned'}
          </StatusStamp>
        </div>
        <p className="mt-1.5 text-[12px] text-ink-500">
          You are signed in as{' '}
          <span className="font-mono text-ink">{session.roleLabel}</span>. Roles
          are additive: the highest one decides what the shell shows.
        </p>
      </section>

      <section aria-labelledby="roles" className="space-y-4">
        <h2 id="roles" className="font-display text-xl text-ink">
          The six roles
        </h2>

        <div className="grid gap-4 md:grid-cols-2">
          {ROLE_ORDER.map((key) => {
            const guide = ROLE_GUIDES.find((entry) => entry.key === key)
            if (!guide) return null
            const isMine = session.roles.includes(key)

            return (
              <Card
                key={key}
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
      </section>

      <section aria-labelledby="matrix">
        <h2 id="matrix" className="font-display text-xl text-ink">
          Capability matrix
        </h2>
        <p className="mt-1 text-[12px] text-ink-500">
          A dot means the role holds that capability. Scope is still enforced per
          record.
        </p>

        <div className="mt-3 overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                <th scope="col" className="px-3 py-2.5 text-stamp font-normal text-ink-400">
                  Capability
                </th>
                {ROLE_ORDER.map((role) => (
                  <th
                    key={role}
                    scope="col"
                    className="px-2 py-2.5 text-center text-stamp font-normal text-ink-400"
                  >
                    {ROLE_SHORT[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CAPABILITIES.map((row) => (
                <tr key={`${row.area}-${row.capability}`} className="border-b border-line last:border-0">
                  <td className="px-3 py-2.5">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-ink-300">
                      {row.area}
                    </span>
                    <span className="block text-[12px] text-ink-700">{row.capability}</span>
                  </td>
                  {ROLE_ORDER.map((role) => (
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
      </section>

      <section aria-labelledby="use-cases">
        <h2 id="use-cases" className="font-display text-xl text-ink">
          How it is actually used
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {USE_CASES.map((useCase) => (
            <Card key={useCase.title}>
              <CardHeader>
                <CardTitle className="text-[15px]">{useCase.title}</CardTitle>
                <p className="mt-1 font-mono text-[10px] uppercase tracking-wide text-gold-700">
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

      <CircuitRule label="CQST · IIT Mandi" />
    </div>
  )
}
