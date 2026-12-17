import type { Metadata } from 'next'
import { Suspense } from 'react'
import Link from 'next/link'
import { Users } from 'lucide-react'

import { DirectorySearch } from '@/components/directory/directory-search'
import { PersonCard, type DirectoryPerson } from '@/components/directory/person-card'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { InlineError } from '@/components/ui/inline-error'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Directory' }

const ROW_CAP = 200

/**
 * The `directory` view, not `profiles`: the profile policy is self-or-privileged
 * (0002_rls.sql §identity), so a scholar querying `profiles` would see only
 * themselves. The definer view exposes the safe columns to every member.
 */
function normaliseQuery(raw: string | string[] | undefined): {
  display: string
  term: string
} {
  const first = Array.isArray(raw) ? raw[0] : raw
  const display = (first ?? '').trim().slice(0, 80)
  // PostgREST's `or` grammar treats these as structure; a search term must not
  // be able to open a new filter. `%` goes too, so the pattern stays ours.
  const term = display
    .replace(/[,()*%"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return { display, term }
}

export default async function DirectoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>
}) {
  await requirePageAccess('/directory')

  const { q } = await searchParams
  const { display, term } = normaliseQuery(q)

  const supabase = await createClient()

  let query = supabase
    .from('directory')
    .select('id, full_name, display_name, role_title, department, email, avatar_path')
    .order('full_name', { ascending: true })
    .limit(ROW_CAP)

  if (term) {
    const pattern = `%${term}%`
    query = query.or(
      [
        `full_name.ilike.${pattern}`,
        `display_name.ilike.${pattern}`,
        `role_title.ilike.${pattern}`,
        `department.ilike.${pattern}`,
        `email.ilike.${pattern}`,
      ].join(','),
    )
  }

  const { data, error } = await query
  // An unreadable directory must not render as "The directory is empty": the
  // two states lead to opposite actions (audit 08 §11).
  const readFailed = error !== null
  const people: DirectoryPerson[] = readFailed ? [] : (data ?? [])

  const rolesByUser = new Map<string, RoleKey[]>()
  if (people.length > 0) {
    const ids = people.map((person) => person.id)

    // Role rows are needed to place every member in the right directory
    // section (Professionals/FAs vs students vs office). RLS restricts most
    // readers to their own grant rows, so read the listed ids with the service
    // client; fall back to the caller's client if that read fails.
    try {
      const admin = createAdminClient()
      const { data: roleRows } = await admin
        .from('user_roles')
        .select('user_id, role_key')
        .in('user_id', ids)
      for (const row of roleRows ?? []) {
        if (!isRoleKey(row.role_key)) continue
        const held = rolesByUser.get(row.user_id) ?? []
        if (!held.includes(row.role_key)) held.push(row.role_key)
        rolesByUser.set(row.user_id, held)
      }
    } catch {
      // Fall through to the caller-scoped read below.
    }

    if (rolesByUser.size === 0) {
      const { data: roleRows } = await supabase
        .from('user_roles')
        .select('user_id, role_key')
        .in('user_id', ids)
      for (const row of roleRows ?? []) {
        if (!isRoleKey(row.role_key)) continue
        const held = rolesByUser.get(row.user_id) ?? []
        if (!held.includes(row.role_key)) held.push(row.role_key)
        rolesByUser.set(row.user_id, held)
      }
    }

    for (const held of rolesByUser.values()) {
      held.sort((a, b) => ROLES[b].rank - ROLES[a].rank)
    }
  }

  // Research group and guide: the directory view omits interior profile fields,
  // so this narrow service read resolves group names and current advisors for
  // the listed people only.
  const groupsByUser = new Map<string, string>()
  const advisorByUser = new Map<string, string>()
  if (people.length > 0) {
    try {
      const admin = createAdminClient()
      const ids = people.map((person) => person.id)
      const today = new Date().toISOString().slice(0, 10)
      const [{ data: profileGroups }, { data: assignments }] = await Promise.all([
        admin.from('profiles').select('id, group_id').in('id', ids),
        admin
          .from('advisor_assignments')
          .select('student_id, advisor_id')
          .in('student_id', ids)
          .eq('status', 'accepted')
          .eq('is_primary', true)
          .lte('effective_from', today)
          .or(`effective_to.is.null,effective_to.gte.${today}`),
      ])
      const direct = new Map(
        (profileGroups ?? []).map((row) => [row.id, row.group_id] as const),
      )
      const advisorIds = [
        ...new Set((assignments ?? []).map((row) => row.advisor_id)),
      ]
      const { data: advisorProfiles } = advisorIds.length
        ? await admin
            .from('profiles')
            .select('id, full_name, group_id')
            .in('id', advisorIds)
        : { data: [] as Array<{ id: string; full_name: string; group_id: string | null }> }
      const advisorMap = new Map(
        (advisorProfiles ?? []).map((row) => [row.id, row] as const),
      )
      const groupIds = [
        ...new Set(
          [
            ...direct.values(),
            ...(advisorProfiles ?? []).map((row) => row.group_id),
          ].filter((value): value is string => Boolean(value)),
        ),
      ]
      const { data: groups } = groupIds.length
        ? await admin
            .from('prof_groups')
            .select('id, name, code')
            .in('id', groupIds)
        : { data: [] as Array<{ id: string; name: string; code: string | null }> }
      const groupLabel = new Map(
        (groups ?? []).map((group) => [
          group.id,
          group.code ? `${group.name} (${group.code})` : group.name,
        ]),
      )
      const assignmentByStudent = new Map(
        (assignments ?? []).map((row) => [row.student_id, row.advisor_id] as const),
      )
      for (const person of people) {
        let groupId = direct.get(person.id) ?? null
        const advisorId = assignmentByStudent.get(person.id)
        if (advisorId) {
          const advisor = advisorMap.get(advisorId)
          if (advisor) {
            advisorByUser.set(person.id, advisor.full_name)
            if (!groupId && advisor.group_id) groupId = advisor.group_id
          }
        }
        if (groupId) {
          const label = groupLabel.get(groupId)
          if (label) groupsByUser.set(person.id, label)
        }
      }
    } catch {
      // Group/guide enrichment is optional; the directory itself still renders.
    }
  }

  type DirectorySectionKey = 'chair' | 'prof' | 'students' | 'staff' | 'office'
  const STUDENT_ROLE_KEYS: readonly RoleKey[] = [
    'phd',
    'iphd',
    'joint_phd',
    'mtech',
    'mtech_coursework',
    'msc',
    'btech',
    'intern',
  ]
  const STAFF_ROLE_KEYS: readonly RoleKey[] = ['postdoc', 'project_staff']
  function sectionOf(roles: readonly RoleKey[]): DirectorySectionKey {
    if (roles.includes('chair')) return 'chair'
    if (roles.includes('prof')) return 'prof'
    if (roles.some((role) => STUDENT_ROLE_KEYS.includes(role))) return 'students'
    if (roles.some((role) => STAFF_ROLE_KEYS.includes(role))) return 'staff'
    return 'office'
  }
  const SECTIONS: readonly {
    key: DirectorySectionKey
    title: string
    description: string
  }[] = [
    {
      key: 'chair',
      title: 'Chairperson',
      description: 'Head of the centre.',
    },
    {
      key: 'prof',
      title: 'Professors / Faculty Advisors (FA)',
      description: 'Faculty members, with their research group.',
    },
    {
      key: 'students',
      title: 'Students',
      description: 'Scholars grouped by their research group and guide / FA.',
    },
    {
      key: 'staff',
      title: 'Research staff',
      description: 'Postdoctoral fellows and project staff.',
    },
    {
      key: 'office',
      title: 'Office & administration',
      description: 'Office staff, resources managers and platform administration.',
    },
  ]
  const peopleBySection = new Map<DirectorySectionKey, DirectoryPerson[]>()
  for (const person of people) {
    const key = sectionOf(rolesByUser.get(person.id) ?? [])
    const list = peopleBySection.get(key) ?? []
    list.push(person)
    peopleBySection.set(key, list)
  }
  const groupedByResearchGroup = (rows: readonly DirectoryPerson[]) => {
    const groups = new Map<string, DirectoryPerson[]>()
    for (const person of rows) {
      const group = groupsByUser.get(person.id) ?? 'Research group not assigned'
      const list = groups.get(group) ?? []
      list.push(person)
      groups.set(group, list)
    }
    return [...groups.entries()].sort(([a], [b]) => {
      if (a.startsWith('Research group not assigned')) return 1
      if (b.startsWith('Research group not assigned')) return -1
      return a.localeCompare(b, 'en')
    })
  }

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Centre directory</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">People</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            Faculty, scholars, project staff and the office. Institutional email addresses
            only; personal contact details are never listed.
          </p>
        </div>

        <p className="text-[11px] leading-relaxed text-ink-400 sm:text-right">
          {readFailed
            ? 'Directory unavailable'
            : pluralise(people.length, 'person', 'people')}
          {!readFailed && people.length === ROW_CAP
            ? ` · first ${ROW_CAP} shown`
            : null}
        </p>
      </header>

      <div className="max-w-xl">
        <Suspense
          fallback={
            <div
              aria-hidden="true"
              className="h-10 rounded-xs border border-line bg-surface"
            />
          }
        >
          <DirectorySearch initialQuery={display} />
        </Suspense>
      </div>

      {readFailed ? (
        <InlineError
          title="The directory could not be loaded"
          description="No records have been changed. Try the same search again."
          retryHref={term ? `/directory?q=${encodeURIComponent(display)}` : '/directory'}
        />
      ) : people.length === 0 ? (
        <EmptyState
          icon={<Users aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title={term ? `No match for “${display}”` : 'The directory is empty'}
          description={
            term
              ? 'Try a name, a department, a role title or an email address.'
              : 'Members appear here once their account is active.'
          }
          action={
            term ? (
              <Link
                href="/directory"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                Clear the search
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-9">
          {SECTIONS.map((section) => {
            const rows = peopleBySection.get(section.key)
            if (!rows || rows.length === 0) return null
            const grouped = section.key === 'students' || section.key === 'staff'
            return (
              <section key={section.key} className="space-y-4">
                <div className="border-b border-line pb-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="font-display text-xl leading-tight text-ink">
                      {section.title}
                    </h2>
                    <span className="font-mono text-[11px] text-ink-400">
                      {pluralise(rows.length, 'person', 'people')}
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] text-ink-500">{section.description}</p>
                </div>
                {grouped ? (
                  <div className="space-y-6">
                    {groupedByResearchGroup(rows).map(([groupName, members]) => (
                      <div key={groupName} className="space-y-2">
                        <h3 className="text-stamp text-gold-700">{groupName}</h3>
                        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          {members.map((person) => (
                            <li key={person.id} className="min-w-0">
                              <PersonCard
                                person={person}
                                roles={rolesByUser.get(person.id) ?? []}
                                researchGroup={groupsByUser.get(person.id) ?? null}
                                advisorName={advisorByUser.get(person.id) ?? null}
                              />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {rows.map((person) => (
                      <li key={person.id} className="min-w-0">
                        <PersonCard
                          person={person}
                          roles={rolesByUser.get(person.id) ?? []}
                          researchGroup={groupsByUser.get(person.id) ?? null}
                          advisorName={advisorByUser.get(person.id) ?? null}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
