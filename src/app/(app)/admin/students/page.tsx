import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import {
  AssignmentControls,
  NewInternshipForm,
  NewMtpForm,
  type FacultyOption,
} from '@/components/admin/student-access-forms'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Student access · Administration' }

const MTP_COLUMNS =
  'id, student_id, guide_id, term, title, starts_on, ends_on, status' as const
const INTERNSHIP_COLUMNS =
  'id, person_id, kind, supervisor_id, title, starts_on, ends_on, status, stipend_amount' as const

function stampVariant(status: string): 'approved' | 'neutral' | 'rejected' {
  if (status === 'active') return 'approved'
  if (status === 'cancelled') return 'rejected'
  return 'neutral'
}

/**
 * Office counter for the course-based student boundary (0049).
 *
 * An MTP still needs an existing account with the btech/msc role (created under
 * Administration → New account). An external internship is the one path that
 * creates an account from a non-institute address: the office supplies the name
 * and the institution, the action creates the identity, the intern role, the
 * dated membership and the internship in one go, and no mailbox exists.
 */
export default async function AdminStudentAccessPage() {
  const session = await requirePageAccess('/admin/students')

  if (session.status !== 'active') redirect('/dashboard?denied=/admin/students')

  const supabase = await createClient()
  const admin = createAdminClient()

  const now = new Date().toISOString()
  const { data: facultyGrants } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('role_key', ['prof', 'chair'])

  const facultyIds = [
    ...new Set(
      (facultyGrants ?? [])
        .filter((row) => row.expires_at === null || row.expires_at > now)
        .map((row) => row.user_id),
    ),
  ]

  const [facultyProfiles, mtpResult, internshipResult] = await Promise.all([
    facultyIds.length > 0
      ? admin
          .from('profiles')
          .select('id, full_name, email, display_name')
          .in('id', facultyIds)
          .eq('status', 'active')
          .order('full_name')
      : Promise.resolve({
          data: [] as {
            id: string
            full_name: string
            email: string
            display_name: string | null
          }[],
        }),
    supabase
      .from('mtp_students')
      .select(MTP_COLUMNS)
      .order('starts_on', { ascending: false })
      .limit(200),
    supabase
      .from('internships')
      .select(INTERNSHIP_COLUMNS)
      .order('starts_on', { ascending: false })
      .limit(200),
  ])

  const faculty: FacultyOption[] = (facultyProfiles.data ?? []).map((row) => ({
    id: row.id,
    name: row.display_name ?? row.full_name,
    email: row.email,
  }))

  const mtp = mtpResult.data ?? []
  const internships = internshipResult.data ?? []

  const peopleIds = [
    ...new Set(
      [
        ...mtp.flatMap((row) => [row.student_id, row.guide_id]),
        ...internships.flatMap((row) => [row.person_id, row.supervisor_id]),
      ].filter((id): id is string => id !== null),
    ),
  ]

  const nameById = new Map<string, string>()
  if (peopleIds.length > 0) {
    const { data: people } = await supabase
      .from('directory')
      .select('id, full_name, display_name')
      .in('id', peopleIds)
    for (const person of people ?? []) {
      nameById.set(person.id, person.display_name ?? person.full_name)
    }
  }

  const nameOf = (id: string | null) => (id ? (nameById.get(id) ?? 'Unknown') : '—')

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Administration</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Student access
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          B.Tech, M.Sc. and intern accounts reach the portal only while an MTP or
          internship is active. Ending an assignment ends access at the end date; the
          account and its records stay. An external intern without an institute address
          gets an account here with a name, an institution and an end date — never a
          mailbox.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <NewMtpForm faculty={faculty} />
        <NewInternshipForm faculty={faculty} />
      </div>

      {faculty.length === 0 ? (
        <p className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] text-ink">
          No active professor account was found, so an assignment cannot be recorded yet.
        </p>
      ) : null}

      <section className="space-y-3" aria-labelledby="mtp-heading">
        <h2 id="mtp-heading" className="font-display text-xl text-ink">
          MTP assignments
        </h2>
        {mtp.length === 0 ? (
          <EmptyState
            title="No MTP recorded"
            description="Create one above when a student starts."
          />
        ) : (
          <div className="space-y-3">
            {mtp.map((row) => (
              <Card key={row.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle>{row.title}</CardTitle>
                    <StatusStamp variant={stampVariant(row.status)}>
                      {row.status}
                    </StatusStamp>
                  </div>
                  <p className="text-[12px] text-ink-500">
                    {nameOf(row.student_id)} · guided by {nameOf(row.guide_id)} ·{' '}
                    {row.term}
                  </p>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-[11px] text-ink-400">
                    {row.starts_on} → {row.ends_on}
                  </p>
                  {row.status === 'active' ? (
                    <AssignmentControls kind="mtp" id={row.id} currentEnd={row.ends_on} />
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="internship-heading">
        <h2 id="internship-heading" className="font-display text-xl text-ink">
          Internships
        </h2>
        {internships.length === 0 ? (
          <EmptyState
            title="No internship recorded"
            description="External interns need an end date; no mailbox is created."
          />
        ) : (
          <div className="space-y-3">
            {internships.map((row) => (
              <Card key={row.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle>{row.title}</CardTitle>
                    <StatusStamp variant={stampVariant(row.status)}>
                      {row.status}
                    </StatusStamp>
                  </div>
                  <p className="text-[12px] text-ink-500">
                    {nameOf(row.person_id)} · {row.kind} · supervised by{' '}
                    {nameOf(row.supervisor_id)}
                    {row.stipend_amount !== null
                      ? ` · stipend ${Number(row.stipend_amount).toLocaleString('en-IN')}`
                      : ''}
                  </p>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-[11px] text-ink-400">
                    {row.starts_on} → {row.ends_on ?? 'open-ended'}
                  </p>
                  {row.status === 'active' ? (
                    <AssignmentControls
                      kind="internship"
                      id={row.id}
                      currentEnd={row.ends_on ?? row.starts_on}
                    />
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
