import type { Metadata } from 'next'

import { AcademicCalendarForm } from '@/components/calendar/academic-calendar-form'
import { StatusStamp } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Academic Calendar' }

export default async function AcademicCalendarPage() {
  const session = await requirePageAccess('/calendar/academic')
  const supabase = await createClient()
  const canManage = hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const [{ data: items }, { data: groups }] = await Promise.all([
    supabase
      .from('academic_calendar_items')
      .select('id, item_type, title, description, starts_on, ends_on, target_roles')
      .order('starts_on', { ascending: true })
      .limit(200),
    canManage
      ? supabase.from('prof_groups').select('id, name').order('name', { ascending: true })
      : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
  ])

  const rows = items ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">IIT Mandi · {org.shortName}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Academic Calendar &amp; Deadlines
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Public holidays (used for consecutive weekend/holiday bridge leave
          exemptions) and group-targeted academic deadlines.
        </p>
      </header>

      {canManage ? <AcademicCalendarForm groups={groups ?? []} /> : null}

      <div className="divide-y divide-line rounded-sm border border-line bg-surface">
        {rows.length === 0 ? (
          <p className="p-6 text-[13px] text-ink-400">No academic calendar items yet.</p>
        ) : (
          rows.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div>
                <p className="font-mono text-[11px] text-ink-400">
                  {item.starts_on}
                  {item.ends_on !== item.starts_on ? ` → ${item.ends_on}` : ''}
                </p>
                <p className="mt-0.5 text-[14px] font-medium text-ink">{item.title}</p>
                {item.description ? (
                  <p className="mt-0.5 text-[12px] text-ink-500">{item.description}</p>
                ) : null}
              </div>
              <StatusStamp
                variant={
                  item.item_type === 'holiday'
                    ? 'approved'
                    : item.item_type === 'deadline'
                      ? 'pending'
                      : 'info'
                }
              >
                {item.item_type}
              </StatusStamp>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
