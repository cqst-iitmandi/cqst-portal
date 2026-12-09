import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { ProjectForm, type PiOption } from '@/components/projects/project-form'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New project' }

export default async function NewProjectPage() {
  const session = await requirePageAccess('/projects/new')

  // Only the office and the super admin may name someone else as PI; for a
  // professor the creator is the PI by construction.
  const canChoosePi = hasAnyRole(session.roles, ['office', 'super_admin'])

  let piOptions: PiOption[] = []

  if (canChoosePi) {
    const supabase = await createClient()
    const { data } = await supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('status', 'active')
      .neq('id', session.id)
      .order('full_name', { ascending: true })
      .limit(300)

    piOptions = data ?? []
  }

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All projects
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">New project</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Record the sanction first. Members and stipends are appointed from the project
          page once it exists.
        </p>
      </div>

      <ProjectForm
        canChoosePi={canChoosePi}
        creatorName={session.fullName}
        piOptions={piOptions}
      />
    </div>
  )
}
