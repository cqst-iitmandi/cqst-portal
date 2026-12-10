import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { ProjectForm, type PiOption } from '@/components/projects/project-form'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New project' }

/** Live professor/chair ids from a role-grant read. Kept out of render for purity. */
function liveProfessorIds(
  grants: ReadonlyArray<{
    user_id: string
    role_key: string
    expires_at: string | null
  }>,
): string[] {
  const cutoff = Date.now()

  return [
    ...new Set(
      grants
        .filter((grant) => {
          if (!grant.expires_at) return true
          const time = Date.parse(grant.expires_at)
          return Number.isNaN(time) || time > cutoff
        })
        .map((grant) => grant.user_id),
    ),
  ]
}

export default async function NewProjectPage() {
  const session = await requirePageAccess('/projects/new')

  // Only the office and the super admin may name someone else as PI; for a
  // professor the creator is the PI by construction. A project always belongs
  // to a professor, so only live faculty grants are offered here.
  const canChoosePi = hasAnyRole(session.roles, ['office', 'super_admin'])

  let piOptions: PiOption[] = []

  if (canChoosePi) {
    // `user_roles_select` excludes the office; this validation read uses the
    // service client and only live professor/chair grants leave it.
    const admin = createAdminClient()
    const { data: grants } = await admin
      .from('user_roles')
      .select('user_id, role_key, expires_at')
      .in('role_key', ['prof', 'chair'])

    const professorIds = liveProfessorIds(grants ?? []).filter(
      (id) => id !== session.id,
    )

    if (professorIds.length > 0) {
      const supabase = await createClient()
      const { data } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('status', 'active')
        .in('id', professorIds)
        .order('full_name', { ascending: true })
        .limit(300)

      piOptions = data ?? []
    }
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
        creatorIsFaculty={hasAnyRole(session.roles, ['prof', 'chair'])}
        creatorName={session.fullName}
        piOptions={piOptions}
      />
    </div>
  )
}
