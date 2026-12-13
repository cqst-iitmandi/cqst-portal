import type { Metadata } from 'next'
import { Suspense } from 'react'
import Link from 'next/link'
import { Users } from 'lucide-react'

import { DirectorySearch } from '@/components/directory/directory-search'
import { PersonCard, type DirectoryPerson } from '@/components/directory/person-card'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { InlineError } from '@/components/ui/inline-error'
import { createClient } from '@/lib/supabase/server'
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

    // RLS lets a person read their own role rows (plus the chair and the super
    // admin reading everyone's). Chips therefore appear where the policy
    // permits; the post and department stay the primary identification.
    const { data: roleRows } = await supabase
      .from('user_roles')
      .select('user_id, role_key')
      .in('user_id', ids)

    for (const row of roleRows ?? []) {
      if (!isRoleKey(row.role_key)) continue
      const held = rolesByUser.get(row.user_id) ?? []
      held.push(row.role_key)
      rolesByUser.set(row.user_id, held)
    }

    for (const held of rolesByUser.values()) {
      held.sort((a, b) => ROLES[b].rank - ROLES[a].rank)
    }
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
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {people.map((person) => (
            <li key={person.id} className="min-w-0">
              <PersonCard person={person} roles={rolesByUser.get(person.id) ?? []} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
