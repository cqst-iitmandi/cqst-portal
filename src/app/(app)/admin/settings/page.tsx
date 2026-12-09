import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft, SlidersHorizontal } from 'lucide-react'

import { adminCopy } from '@/components/admin/copy'
import { formatDateTime, prettyJson } from '@/components/admin/format'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { titleCase } from '@/lib/utils'
import type { Json } from '@/types/database'
import { requirePageAccess } from '@/server/auth/guard'
import { listSettings, type AdminSetting } from '../_lib/data'

export const metadata: Metadata = {
  title: 'Settings · Administration',
}

function prefixOf(key: string): string {
  const index = key.indexOf('.')
  return index > 0 ? key.slice(0, index) : ''
}

function groupSettings(
  settings: readonly AdminSetting[],
): Array<[string, AdminSetting[]]> {
  const groups = new Map<string, AdminSetting[]>()

  for (const setting of settings) {
    const prefix = prefixOf(setting.key)
    const current = groups.get(prefix) ?? []
    current.push(setting)
    groups.set(prefix, current)
  }

  return [...groups.entries()].sort(([a], [b]) => {
    if (a === b) return 0
    if (a === '') return -1
    if (b === '') return 1
    return a.localeCompare(b)
  })
}

function displayValue(value: Json): string {
  return typeof value === 'string' ? value : prettyJson(value)
}

function groupLabel(prefix: string): string {
  if (!prefix) return adminCopy.settings.general
  if (prefix === 'sla') return 'SLA'
  return titleCase(prefix.replace(/_/g, ' '))
}

export default async function AdminSettingsPage() {
  const session = await requirePageAccess('/admin')

  if (!session.roles.includes('super_admin')) {
    redirect('/admin')
  }

  const settings = await listSettings()
  const groups = groupSettings(settings)

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {adminCopy.common.backToAdmin}
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-stamp text-gold-700">{adminCopy.settings.eyebrow}</p>
            <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
              {adminCopy.settings.title}
            </h1>
            <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
              {adminCopy.settings.description}
            </p>
          </div>

          <StatusStamp variant="neutral">{adminCopy.settings.readOnly}</StatusStamp>
        </div>

        <p className="mt-3 text-[12px] leading-relaxed text-ink-400">
          {adminCopy.settings.readOnlyNote}
        </p>
      </div>

      {groups.length === 0 ? (
        <EmptyState
          icon={<SlidersHorizontal aria-hidden="true" className="size-4" />}
          title={adminCopy.settings.emptyTitle}
          description={adminCopy.settings.emptyDescription}
        />
      ) : (
        <div className="space-y-5">
          {groups.map(([prefix, items]) => (
            <Card key={prefix || 'general'}>
              <CardHeader className="flex-row items-baseline justify-between gap-4">
                <CardTitle>{groupLabel(prefix)}</CardTitle>
                <p className="text-[11px] text-ink-400">
                  {items.length} {adminCopy.settings.itemCount}
                </p>
              </CardHeader>

              <ul className="divide-y divide-line">
                {items.map((setting) => (
                  <li key={setting.key} className="px-5 py-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-mono text-[11px] break-all text-ink-600">
                        {setting.key}
                      </p>
                      <p className="tnum text-[10px] text-ink-400">
                        {adminCopy.settings.updated} {formatDateTime(setting.updatedAt)}
                      </p>
                    </div>

                    {setting.description ? (
                      <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
                        {setting.description}
                      </p>
                    ) : null}

                    <pre className="mt-2 overflow-x-auto rounded-xs border border-line bg-paper px-3 py-2 font-mono text-[12px] leading-relaxed text-ink">
                      {displayValue(setting.value)}
                    </pre>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
