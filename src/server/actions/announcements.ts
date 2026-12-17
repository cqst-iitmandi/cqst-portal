'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import {
  ANNOUNCEMENT_KIND_VALUES,
  AUDIENCE_VALUES,
  announcementKindLabel,
  audienceColumn,
  audienceLabel,
  type AudiencePreset,
} from '@/components/announcements/copy'
import { isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  adviseeRecipients,
  allActiveRecipients,
  roleRecipients,
  sendPortalEmail,
  type PortalRecipient,
} from '@/server/email/notify'

import { actionEmailOrg } from './email-org'

/**
 * Announcement mutations.
 *
 * RLS decides what is stored (`announcements_insert` / `announcements_update` in
 * 0002_rls.sql); these actions decide what is *offered* and fail fast with a
 * readable message. Pinning is narrower than publishing: only the chair and the
 * super admin may pin, so a professor's pin flag is dropped rather than trusted.
 *
 * A slug is unique per org since 0069 (`(org_id, slug)`); `org_id` is stamped by
 * the 0060 column default, the caller's active org. The retry loop below still
 * owns the in-org collision, it just no longer collides with another org.
 */

const PUBLISHERS: readonly RoleKey[] = [
  'prof',
  'chair',
  'office',
  'resources_manager',
  'super_admin',
]
const BROADCASTERS: readonly RoleKey[] = [
  'prof',
  'chair',
  'office',
  'resources_manager',
  'super_admin',
]
const PINNERS: readonly RoleKey[] = ['chair', 'super_admin']

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type AnnouncementActionResult =
  | { ok: true; id: string }
  | { ok: false; message: string; fields?: Record<string, string> }

const announcementSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the announcement a title of at least three characters.')
    .max(160, 'Titles stop at 160 characters.'),
  body: z
    .string()
    .trim()
    .min(5, 'Write the announcement body.')
    .max(20_000, 'The body is too long.'),
  kind: z.enum(ANNOUNCEMENT_KIND_VALUES),
  audience: z.enum(AUDIENCE_VALUES),
  pinned: z.boolean(),
  state: z.enum(['draft', 'published']),
})

type AnnouncementInput = z.infer<typeof announcementSchema>

function text(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

function fieldIssues(error: z.ZodError): Record<string, string> {
  const issues: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path[0]
    if (typeof key === 'string' && issues[key] === undefined) {
      issues[key] = issue.message
    }
  }
  return issues
}

function parseAnnouncement(
  formData: FormData,
):
  | { ok: true; value: AnnouncementInput }
  | { ok: false; message: string; fields?: Record<string, string> } {
  const parsed = announcementSchema.safeParse({
    title: text(formData, 'title'),
    body: text(formData, 'body'),
    kind: text(formData, 'kind'),
    audience: text(formData, 'audience'),
    pinned: ['on', 'true'].includes(text(formData, 'pinned')),
    state: text(formData, 'state'),
  })

  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form and try again.',
      fields: fieldIssues(parsed.error),
    }
  }

  return { ok: true, value: parsed.data }
}

function slugBase(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')

  return base.length > 0 ? base : 'announcement'
}

/** The role named in `announcement_targets` for a single-role preset. */
function roleTarget(preset: AudiencePreset): string | null {
  return preset === 'phd' ||
    preset === 'mtech' ||
    preset === 'postdoc' ||
    preset === 'prof' ||
    preset === 'office' ||
    preset === 'project_staff'
    ? preset
    : null
}

function canPublish(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => PUBLISHERS.includes(role))
}

function canBroadcast(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => BROADCASTERS.includes(role))
}

function canPin(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => PINNERS.includes(role))
}

function canOversee(roles: readonly RoleKey[]): boolean {
  return canPin(roles)
}

interface PublishedAnnouncement {
  id: string
  slug: string | null
  title: string
  kind: string
  body: string
  audience: string
  createdBy: string
  /** The announcement's org; the letterhead and outbox row follow it. */
  orgId: string | null
}

/**
 * Active members in the announcement's audience, minus its author.
 *
 * The stored audience column is coarse (`all | role | advisor_group | …`), so
 * the exact role or advisor group is read from `announcement_targets`. An
 * audience this deployment cannot resolve sends to nobody rather than to
 * everyone: a mis-targeted mass mail is worse than a missed one.
 */
async function audienceRecipients(
  announcement: PublishedAnnouncement,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data: target } = await admin
    .from('announcement_targets')
    .select('target_type, target_value')
    .eq('announcement_id', announcement.id)
    .maybeSingle()

  let recipients: PortalRecipient[] = []

  if (announcement.audience === 'all') {
    recipients = await allActiveRecipients()
  } else if (
    target?.target_type === 'role' &&
    target.target_value &&
    isRoleKey(target.target_value)
  ) {
    recipients = await roleRecipients([target.target_value])
  } else if (
    target?.target_type === 'advisor_group' &&
    target.target_value
  ) {
    recipients = await adviseeRecipients(target.target_value)
  }

  return recipients.filter((recipient) => recipient.id !== announcement.createdBy)
}

async function notifyAnnouncementPublished(
  announcement: PublishedAnnouncement,
): Promise<void> {
  try {
    const recipients = await audienceRecipients(announcement)
    const excerpt =
      announcement.body.length > 400
        ? `${announcement.body.slice(0, 400).trimEnd()}…`
        : announcement.body
    const mail = await actionEmailOrg({ orgId: announcement.orgId })

    await sendPortalEmail({
      to: recipients.map((recipient) => ({
        email: recipient.email,
        name: recipient.name,
      })),
      subject: announcement.slug
        ? `[${mail.org.shortName}/${announcement.slug}] ${announcementKindLabel(announcement.kind)}: ${announcement.title}`
        : `[${mail.org.shortName}] ${announcementKindLabel(announcement.kind)}: ${announcement.title}`,
      eyebrow: 'Announcement',
      reference: announcement.slug,
      paragraphs: [excerpt, `Audience: ${audienceLabel(announcement.audience)}.`],
      action: { label: 'Read announcement', path: `/announcements/${announcement.id}` },
      orgId: mail.orgId,
      template: 'announcement-published',
      entityType: 'announcement',
      entityId: announcement.id,
    })
  } catch {
    // Notifications are best-effort.
  }
}

async function replaceTargets(
  announcementId: string,
  preset: AudiencePreset,
  actorId: string,
): Promise<string | null> {  const supabase = await createClient()

  const { error: clearError } = await supabase
    .from('announcement_targets')
    .delete()
    .eq('announcement_id', announcementId)

  if (clearError) return clearError.message

  if (preset === 'advisees') {
    const { error } = await supabase.from('announcement_targets').insert({
      announcement_id: announcementId,
      target_type: 'advisor_group',
      target_value: actorId,
    })
    return error?.message ?? null
  }

  const role = roleTarget(preset)
  if (!role) return null

  const { error } = await supabase.from('announcement_targets').insert({
    announcement_id: announcementId,
    target_type: 'role',
    target_value: role,
  })

  return error?.message ?? null
}

export async function createAnnouncement(
  formData: FormData,
): Promise<AnnouncementActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can create announcements.' }
  }
  if (!canPublish(session.roles)) {
    return {
      ok: false,
      message: 'Only faculty, the office and the resources manager can publish announcements.',
    }
  }

  const parsed = parseAnnouncement(formData)
  if (!parsed.ok) return parsed

  const data = parsed.value
  if (!canBroadcast(session.roles)) {
    if (data.audience === 'all') {
      return {
        ok: false,
        message: 'Professors cannot broadcast announcements to the whole centre.',
      }
    }
    if (data.audience !== 'advisees') {
      return {
        ok: false,
        message: 'Professors may only target announcements to their own advisees.',
      }
    }
  }

  const published = data.state === 'published'
  const pinned = canPin(session.roles) ? data.pinned : false
  const base = slugBase(data.title)
  const supabase = await createClient()

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = `${base}-${randomUUID().slice(0, 6)}`

    const { data: created, error } = await supabase
      .from('announcements')
      .insert({
        slug,
        title: data.title,
        body_md: data.body,
        kind: data.kind,
        audience: audienceColumn(data.audience),
        pinned,
        status: published ? 'published' : 'draft',
        published_at: published ? new Date().toISOString() : null,
        created_by: session.id,
      })
      .select('id, slug, org_id')
      .single()

    if (!error && created) {
      const targetError = await replaceTargets(created.id, data.audience, session.id)

      if (targetError) {
        // A row without its targeting row is worse than no row: undo it.
        await supabase.from('announcements').delete().eq('id', created.id)
        return { ok: false, message: targetError }
      }

      if (published) {
        await notifyAnnouncementPublished({
          id: created.id,
          slug: created.slug,
          title: data.title,
          kind: data.kind,
          body: data.body,
          audience: audienceColumn(data.audience),
          createdBy: session.id,
          orgId: created.org_id ?? session.orgId,
        })
      }

      revalidatePath('/announcements')
      return { ok: true, id: created.id }
    }

    if (error && error.code !== '23505') {
      return { ok: false, message: error.message }
    }
  }

  return {
    ok: false,
    message:
      'Could not reserve a unique address for this announcement. Try another title.',
  }
}

export async function updateAnnouncement(
  id: string,
  formData: FormData,
): Promise<AnnouncementActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (!UUID.test(id)) {
    return { ok: false, message: 'That announcement could not be found.' }
  }

  const parsed = parseAnnouncement(formData)
  if (!parsed.ok) return parsed

  const supabase = await createClient()
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, slug, status, created_by, audience, org_id')
    .eq('id', id)
    .maybeSingle()

  if (!existing) {
    return { ok: false, message: 'That announcement could not be found.' }
  }

  if (existing.created_by !== session.id && !canOversee(session.roles)) {
    return { ok: false, message: 'You cannot edit this announcement.' }
  }

  const data = parsed.value
  if (existing.status === 'published' && audienceColumn(data.audience) !== existing.audience) {
    return {
      ok: false,
      message: 'The audience of a published announcement cannot be changed.',
    }
  }
  if (!canBroadcast(session.roles)) {
    if (data.audience === 'all') {
      return {
        ok: false,
        message: 'Professors cannot broadcast announcements to the whole centre.',
      }
    }
    if (data.audience !== 'advisees') {
      return {
        ok: false,
        message: 'Professors may only target announcements to their own advisees.',
      }
    }
  }

  const publishNow = existing.status === 'draft' && data.state === 'published'

  const { error } = await supabase
    .from('announcements')
    .update({
      title: data.title,
      body_md: data.body,
      kind: data.kind,
      audience: audienceColumn(data.audience),
      ...(canPin(session.roles) ? { pinned: data.pinned } : {}),
      ...(publishNow
        ? { status: 'published', published_at: new Date().toISOString() }
        : {}),
    })
    .eq('id', existing.id)

  if (error) return { ok: false, message: error.message }

  // "My advisees" belongs to the author, not to the moderator who fixed a typo.
  const targetError = await replaceTargets(existing.id, data.audience, existing.created_by)
  if (targetError) return { ok: false, message: targetError }

  if (publishNow) {
    await notifyAnnouncementPublished({
      id: existing.id,
      slug: existing.slug,
      title: data.title,
      kind: data.kind,
      body: data.body,
      audience: audienceColumn(data.audience),
      createdBy: existing.created_by,
      orgId: existing.org_id,
    })
  }

  revalidatePath('/announcements')
  revalidatePath(`/announcements/${existing.id}`)
  return { ok: true, id: existing.id }
}

/** Publish a draft from the list or the detail page. */
export async function publishAnnouncement(formData: FormData): Promise<void> {
  const session = await getSession()
  if (!session) redirect('/login')

  const id = text(formData, 'id')
  if (!UUID.test(id)) redirect('/announcements?error=not-found')
  if (session.status !== 'active') redirect(`/announcements/${id}?error=not-allowed`)

  const supabase = await createClient()
  const { data: announcement } = await supabase
    .from('announcements')
    .select('id, slug, title, body_md, kind, audience, status, created_by, org_id')
    .eq('id', id)
    .maybeSingle()

  if (!announcement) redirect('/announcements?error=not-found')

  if (announcement.created_by !== session.id && !canOversee(session.roles)) {
    redirect(`/announcements/${announcement.id}?error=not-allowed`)
  }

  if (announcement.status === 'archived') {
    redirect(`/announcements/${announcement.id}?error=archived`)
  }

  if (announcement.status !== 'published') {
    const { error } = await supabase
      .from('announcements')
      .update({ status: 'published', published_at: new Date().toISOString() })
      .eq('id', announcement.id)

    if (error) redirect(`/announcements/${announcement.id}?error=failed`)

    await notifyAnnouncementPublished({
      id: announcement.id,
      slug: announcement.slug,
      title: announcement.title,
      kind: announcement.kind,
      body: announcement.body_md,
      audience: announcement.audience,
      createdBy: announcement.created_by,
      orgId: announcement.org_id,
    })
  }

  revalidatePath('/announcements')
  revalidatePath(`/announcements/${announcement.id}`)
  redirect(`/announcements/${announcement.id}`)
}

/** Archive an announcement: it stays readable to its author and the office. */
export async function archiveAnnouncement(formData: FormData): Promise<void> {
  const session = await getSession()
  if (!session) redirect('/login')

  const id = text(formData, 'id')
  if (!UUID.test(id)) redirect('/announcements?error=not-found')
  if (session.status !== 'active') redirect(`/announcements/${id}?error=not-allowed`)

  const supabase = await createClient()
  const { data: announcement } = await supabase
    .from('announcements')
    .select('id, status, created_by')
    .eq('id', id)
    .maybeSingle()

  if (!announcement) redirect('/announcements?error=not-found')

  if (announcement.created_by !== session.id && !canOversee(session.roles)) {
    redirect(`/announcements/${announcement.id}?error=not-allowed`)
  }

  if (announcement.status !== 'archived') {
    const { error } = await supabase
      .from('announcements')
      .update({ status: 'archived' })
      .eq('id', announcement.id)

    if (error) redirect(`/announcements/${announcement.id}?error=failed`)
  }

  revalidatePath('/announcements')
  revalidatePath(`/announcements/${announcement.id}`)
  redirect(`/announcements/${announcement.id}`)
}
