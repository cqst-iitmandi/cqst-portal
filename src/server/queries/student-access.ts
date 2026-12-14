import 'server-only'

import { cache } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { AssignmentRecord } from '@/lib/assignments'
import { createClient } from '@/lib/supabase/server'
import type {
  Database,
  InternshipKind,
  InternshipStatus,
  MtpStatus,
} from '@/types/database'

/**
 * Read-only MTP / internship views (0049).
 *
 * Every query uses the caller's own client, so the select policies in 0049 are
 * the authority: a student reads their rows, a guide/supervisor reads the rows
 * they carry, and the office/chair read the org. Nothing here widens that.
 */

const MTP_COLUMNS =
  'id, student_id, guide_id, org_id, term, title, starts_on, ends_on, status' as const
const INTERNSHIP_COLUMNS =
  'id, person_id, kind, supervisor_id, org_id, title, starts_on, ends_on, status, stipend_amount' as const

type Client = SupabaseClient<Database>

type RawMtp = {
  id: string
  student_id: string
  guide_id: string | null
  org_id: string
  term: string
  title: string
  starts_on: string
  ends_on: string
  status: MtpStatus
}

type RawInternship = {
  id: string
  person_id: string
  kind: InternshipKind
  supervisor_id: string | null
  org_id: string
  title: string
  starts_on: string
  ends_on: string | null
  status: InternshipStatus
  stipend_amount: number | null
}

/** One assignment, reduced to the fields a read-only view shows. */
export interface AssignmentView extends AssignmentRecord {
  personId: string
  /** Guide (MTP) or supervisor (internship). */
  leadId: string | null
  orgId: string
}

function fromMtp(row: RawMtp): AssignmentView {
  return {
    id: row.id,
    kind: 'mtp',
    internshipKind: null,
    title: row.title,
    term: row.term,
    personId: row.student_id,
    personName: '',
    leadId: row.guide_id,
    leadName: null,
    orgId: row.org_id,
    orgName: '',
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    status: row.status,
    stipendAmount: null,
  }
}

function fromInternship(row: RawInternship): AssignmentView {
  return {
    id: row.id,
    kind: 'internship',
    internshipKind: row.kind,
    title: row.title,
    term: null,
    personId: row.person_id,
    personName: '',
    leadId: row.supervisor_id,
    leadName: null,
    orgId: row.org_id,
    orgName: '',
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    status: row.status,
    stipendAmount: row.stipend_amount,
  }
}

/** Resolve the people and org names the assignment row only stores as ids. */
async function decorate(
  client: Client,
  views: readonly AssignmentView[],
): Promise<AssignmentView[]> {
  if (views.length === 0) return []

  const personIds = [
    ...new Set(
      views.flatMap((view) => [view.personId, view.leadId]),
    ),
  ].filter((id): id is string => id !== null)

  const orgIds = [...new Set(views.map((view) => view.orgId))]

  const nameById = new Map<string, string>()
  if (personIds.length > 0) {
    const { data } = await client
      .from('directory')
      .select('id, full_name, display_name')
      .in('id', personIds)
    for (const person of data ?? []) {
      nameById.set(person.id, person.display_name ?? person.full_name)
    }
  }

  const orgById = new Map<string, string>()
  if (orgIds.length > 0) {
    // `org_units` is membership-scoped (0081); the narrow public view resolves a
    // name for an assignment the caller can already read without exposing a
    // mailbox.
    const { data } = await client
      .from('org_units_public')
      .select('id, name')
      .in('id', orgIds)
    for (const org of data ?? []) orgById.set(org.id, org.name)
  }

  return views.map((view) => ({
    ...view,
    personName: nameById.get(view.personId) ?? 'Not recorded',
    leadName: view.leadId ? (nameById.get(view.leadId) ?? 'Not recorded') : null,
    orgName: orgById.get(view.orgId) ?? 'Not recorded',
  }))
}

function newestFirst(views: AssignmentView[]): AssignmentView[] {
  return views.sort((a, b) =>
    a.startsOn < b.startsOn ? 1 : a.startsOn > b.startsOn ? -1 : 0,
  )
}

/**
 * The signed-in person's own MTP and internships, current and past. The student
 * id is the session id, never a request value; RLS narrows again.
 */
export async function getMyAssignments(userId: string): Promise<AssignmentView[]> {
  const supabase = await createClient()

  const [mtpResult, internshipResult] = await Promise.all([
    supabase
      .from('mtp_students')
      .select(MTP_COLUMNS)
      .eq('student_id', userId)
      .order('starts_on', { ascending: false }),
    supabase
      .from('internships')
      .select(INTERNSHIP_COLUMNS)
      .eq('person_id', userId)
      .order('starts_on', { ascending: false }),
  ])

  const views = [
    ...(mtpResult.data ?? []).map(fromMtp),
    ...(internshipResult.data ?? []).map(fromInternship),
  ]

  return newestFirst(await decorate(supabase, views))
}

/**
 * MTP students and interns the signed-in guide/supervisor carries, current and
 * past. Filtering on the session id keeps the page narrow even before RLS.
 */
export async function getSupervisedAssignments(
  userId: string,
): Promise<AssignmentView[]> {
  const supabase = await createClient()

  const [mtpResult, internshipResult] = await Promise.all([
    supabase
      .from('mtp_students')
      .select(MTP_COLUMNS)
      .eq('guide_id', userId)
      .order('starts_on', { ascending: false })
      .limit(200),
    supabase
      .from('internships')
      .select(INTERNSHIP_COLUMNS)
      .eq('supervisor_id', userId)
      .order('starts_on', { ascending: false })
      .limit(200),
  ])

  const views = [
    ...(mtpResult.data ?? []).map(fromMtp),
    ...(internshipResult.data ?? []).map(fromInternship),
  ]

  return newestFirst(await decorate(supabase, views))
}

/**
 * Whether the nav entry for supervision should appear. A professor with no MTP
 * or intern does not get the link; an empty page is not useful to them.
 */
export const hasSupervisedAssignments = cache(async (userId: string): Promise<boolean> => {
  const supabase = await createClient()

  const [mtpCount, internshipCount] = await Promise.all([
    supabase
      .from('mtp_students')
      .select('id', { count: 'exact', head: true })
      .eq('guide_id', userId),
    supabase
      .from('internships')
      .select('id', { count: 'exact', head: true })
      .eq('supervisor_id', userId),
  ])

  return (mtpCount.count ?? 0) > 0 || (internshipCount.count ?? 0) > 0
})
