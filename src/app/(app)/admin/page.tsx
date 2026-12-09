import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Settings, Users } from 'lucide-react'

import { adminCopy } from '@/components/admin/copy'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = {
  title: 'Administration',
}

export default async function AdminOverviewPage() {
  const session = await requirePageAccess('/admin')
  const supabase = await createClient()

  const [total, active, onHold, blocked] = await Promise.all([
    supabase.from('profiles').select('id', { count: 'exact', head: true }),
    supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'active'),
    supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'on_hold'),
    supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'blocked'),
  ])

  const counts = [
    { label: adminCopy.overview.total, value: total.count ?? 0 },
    { label: adminCopy.overview.active, value: active.count ?? 0 },
    { label: adminCopy.overview.onHold, value: onHold.count ?? 0 },
    { label: adminCopy.overview.blocked, value: blocked.count ?? 0 },
  ]

  const canSettings = session.roles.includes('super_admin')

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{adminCopy.overview.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          {adminCopy.overview.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {adminCopy.overview.description}
        </p>
      </header>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {counts.map((item) => (
          <div
            key={item.label}
            className="rounded-sm border border-line bg-surface px-4 py-3"
          >
            <dt className="text-stamp text-ink-400">{item.label}</dt>
            <dd className="tnum mt-1 font-mono text-[22px] leading-none text-ink">
              {item.value}
            </dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="management-heading" className="space-y-3">
        <div>
          <h2
            id="management-heading"
            className="font-display text-xl leading-tight text-ink"
          >
            {adminCopy.overview.management}
          </h2>
          <p className="mt-1 text-[12px] text-ink-500">
            {adminCopy.overview.managementDescription}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Card className="flex flex-col">
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <CardTitle>{adminCopy.overview.usersTitle}</CardTitle>
                <Users
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="mt-0.5 size-4 text-ink-300"
                />
              </div>
              <p className="text-[12px] leading-relaxed text-ink-500">
                {adminCopy.overview.usersDescription}
              </p>
            </CardHeader>
            <CardContent className="mt-auto">
              <Link
                href="/admin/users"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {adminCopy.overview.usersAction}
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              </Link>
            </CardContent>
          </Card>

          <Card className="flex flex-col">
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <CardTitle>{adminCopy.overview.settingsTitle}</CardTitle>
                <Settings
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="mt-0.5 size-4 text-ink-300"
                />
              </div>
              <p className="text-[12px] leading-relaxed text-ink-500">
                {adminCopy.overview.settingsDescription}
              </p>
            </CardHeader>
            <CardContent className="mt-auto">
              {canSettings ? (
                <Link
                  href="/admin/settings"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  {adminCopy.overview.settingsAction}
                  <ArrowRight
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="size-3.5"
                  />
                </Link>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusStamp variant="neutral">
                    {adminCopy.common.restricted}
                  </StatusStamp>
                  <p className="text-[11px] text-ink-400">
                    {adminCopy.overview.settingsRestricted}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>

      <section aria-labelledby="rules-heading">
        <Card>
          <CardHeader>
            <CardTitle id="rules-heading">{adminCopy.overview.rulesTitle}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2.5">
              {adminCopy.overview.rules.map((rule) => (
                <li key={rule} className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-2 h-px w-3 shrink-0 bg-gold" />
                  <span className="text-[12px] leading-relaxed text-ink-600">{rule}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </section>
    </div>
  )
}
