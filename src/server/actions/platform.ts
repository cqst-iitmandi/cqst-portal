'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasRequiredAal } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'
import type { Json } from '@/types/database'
import {
  changelogBody,
  changelogSlugBase,
  CHANGELOG_BODY_MAX,
  CHANGELOG_KIND,
  CHANGELOG_TITLE_MAX,
  isPlatformFlagKey,
  isValidPublishedAt,
  ORG_KINDS,
  ORG_LOGO_MAX,
  PLATFORM_AAL_DENIAL,
  PLATFORM_DENIAL,
  VERSION_PATTERN,
  validateOrgSetup,
} from '@/server/services/platform-policy'
import { readPlatformFlags, type PlatformFlag } from '@/server/queries/platform'
import { createNotificationsForRecipients } from './notifications'

/**
 * Platform console mutations.
 *
 * Only a super_admin at AAL2 may call these. Each action re-asserts the caller,
 * then the database is the authority: `setup_org()` checks every seat rule,
 * and the 0053 policies restrict changelog writes to the platform role. The
 * audit rows that accompany a flag toggle or a publish are written here.
 *
 * No action creates an account, a password or a mailbox.
 */

export type PlatformActionResult =
  | { ok: true; message: string; id?: string }
  | { ok: false; message: string }

const UUID = z.uuid('Choose a valid person.')

const setupSchema = z.object({
  code: z.string().max(24, 'Keep the code to 24 characters or fewer.'),
  name: z.string().max(160, 'Keep the name to 160 characters or fewer.'),
  kind: z.enum(ORG_KINDS),
  parentId: z.string().nullable(),
  logoPath: z.string().max(ORG_LOGO_MAX).nullable(),
  officeHolderId: UUID,
  chairHolderId: UUID,
})

const flagSchema = z.object({
  key: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
})

const changelogSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the changelog a title of at least three characters.')
    .max(CHANGELOG_TITLE_MAX, `Titles stop at ${CHANGELOG_TITLE_MAX} characters.`),
  body: z
    .string()
    .trim()
    .min(5, 'Write what changed.')
    .max(CHANGELOG_BODY_MAX, 'The changelog is too long.'),
  version: z
    .string()
    .trim()
    .regex(VERSION_PATTERN, 'Use a version such as 1.4.0 or 2026-12.'),
  publishedAt: z.string().nullable(),
})

type AdminGate = { ok: true; session: SessionUser } | { ok: false; message: string }

/** The platform super_admin, at the MFA level the session policy requires. */
async function requirePlatformAdmin(): Promise<AdminGate> {
  const session = await getSession()

  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can use the platform console.' }
  }

  if (!session.roles.includes('super_admin')) {
    return { ok: false, message: PLATFORM_DENIAL }
  }

  if (!hasRequiredAal(session)) {
    return { ok: false, message: PLATFORM_AAL_DENIAL }
  }

  return { ok: true, session }
}

type PlatformAuditInput = {
  action: string
  entityType: string
  entityId: string | null
  before?: Json
  after: Json
}

/**
 * Append the console's own audit row.
 *
 * A platform super_admin has no membership, so the row is explicitly
 * `org_id: null`; the 0054 policy accepts that for the platform role. The user
 * client is tried first so the hash chain records the real actor; the service
 * role is a fallback for an audit write the caller cannot forge.
 */
async function writePlatformAudit(
  session: SessionUser,
  row: PlatformAuditInput,
): Promise<boolean> {
  const insert = {
    actor_id: session.id,
    actor_role: session.primaryRole,
    action: row.action,
    entity_type: row.entityType,
    entity_id: row.entityId,
    before: row.before ?? null,
    after: row.after,
    org_id: null,
  }

  const supabase = await createClient()
  const { error } = await supabase.from('audit_log').insert(insert)
  if (!error) return true

  const admin = createAdminClient()
  const { error: adminError } = await admin.from('audit_log').insert(insert)
  if (!adminError) return true

  console.error('platform audit write failed:', error.message, adminError.message)
  return false
}

function revalidatePlatform() {
  revalidatePath('/admin/platform')
  revalidatePath('/admin')
}

// ── Organisation setup ──────────────────────────────────────────────────────

/** One-time setup: org row, office/chair seats and holder memberships. */
export async function setupOrgAction(input: unknown): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = setupSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const validation = validateOrgSetup({
    code: parsed.data.code,
    name: parsed.data.name,
    kind: parsed.data.kind,
    parentId: parsed.data.parentId,
    logoPath: parsed.data.logoPath,
    officeHolderId: parsed.data.officeHolderId,
    chairHolderId: parsed.data.chairHolderId,
  })

  if (!validation.ok) return { ok: false, message: validation.message }

  const value = validation.value
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('setup_org', {
    p_code: value.code,
    p_name: value.name,
    p_kind: value.kind,
    p_parent: value.parentId,
    p_logo_path: value.logoPath,
    p_office_holder: value.officeHolderId,
    p_chair_holder: value.chairHolderId,
  })

  if (error || !data) {
    return {
      ok: false,
      message: error?.message ?? 'The organisation could not be set up.',
    }
  }

  revalidatePlatform()
  revalidatePath('/admin/org')

  return {
    ok: true,
    id: data,
    message:
      'Organisation created with its office and chair seats. No account, password or mailbox was created.',
  }
}

// ── Feature flags ───────────────────────────────────────────────────────────

export async function setFeatureFlagAction(input: unknown): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = flagSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: 'Choose a valid flag and state.' }
  }

  const { key, enabled } = parsed.data

  if (!isPlatformFlagKey(key)) {
    return {
      ok: false,
      message: 'That key is not a platform flag this console may change.',
    }
  }

  const supabase = await createClient()

  const { data: current, error: readError } = await supabase
    .from('feature_flags')
    .select('enabled')
    .eq('key', key)
    .maybeSingle()

  if (readError) return { ok: false, message: readError.message }

  const { error } = await supabase
    .from('feature_flags')
    .upsert(
      {
        key,
        enabled,
        updated_by: gate.session.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'key' },
    )

  if (error) return { ok: false, message: 'The flag could not be saved.' }

  const audited = await writePlatformAudit(gate.session, {
    action: 'platform.flag.update',
    entityType: 'feature_flag',
    entityId: key,
    before: { enabled: current?.enabled ?? null },
    after: { enabled },
  })

  if (!audited) {
    // The audit is a precondition, not a courtesy: put the flag back rather
    // than leaving an untraceable half-applied change.
    const rollback = current
      ? await supabase.from('feature_flags').update({ enabled: current.enabled }).eq('key', key)
      : await supabase.from('feature_flags').delete().eq('key', key)

    if (rollback.error) {
      console.error('feature flag rollback failed:', rollback.error.message)
    }

    revalidatePlatform()
    return {
      ok: false,
      message: rollback.error
        ? 'The flag was changed but could not be audited or reverted. Review the console before retrying.'
        : 'The flag was not changed: its audit row could not be written.',
    }
  }

  revalidatePlatform()

  return {
    ok: true,
    message: `${key} is now ${enabled ? 'enabled' : 'disabled'}.`,
  }
}

/** Read the flags for the console. Super-admin only, like every platform read. */
export async function listPlatformFlagsAction(): Promise<
  { ok: true; flags: PlatformFlag[] } | { ok: false; message: string }
> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  return { ok: true, flags: await readPlatformFlags() }
}

// ── Platform changelog ──────────────────────────────────────────────────────

/** Active portal members who should receive an in-app changelog notice. */
async function activeRecipientIds(): Promise<string[]> {
  const supabase = await createClient()
  const ids: string[] = []
  const pageSize = 1000

  for (let page = 0; page < 20; page += 1) {
    const from = page * pageSize
    const { data, error } = await supabase
      .from('profiles')
      .select('id')
      .eq('status', 'active')
      .range(from, from + pageSize - 1)

    if (error || !data) break
    for (const row of data) ids.push(row.id)
    if (data.length < pageSize) break
  }

  return [...new Set(ids)]
}

/**
 * Fan out the in-app notification through the notification helper.
 *
 * The helper caps one event at 500 recipients (policy §5), so a larger portal
 * is notified in chunks with the same stable event key. A failure here never
 * rolls back the published announcement.
 */
async function notifyChangelogPublished(args: {
  id: string
  title: string
  body: string
}): Promise<number> {
  const recipients = await activeRecipientIds()
  if (recipients.length === 0) return 0

  const body =
    args.body.length > 500 ? `${args.body.slice(0, 497).trimEnd()}…` : args.body
  let inserted = 0

  for (let index = 0; index < recipients.length; index += 500) {
    const result = await createNotificationsForRecipients({
      recipients: recipients.slice(index, index + 500),
      title: args.title.slice(0, 160),
      body,
      category: 'announcement',
      urgency: 'immediate',
      eventKey: `platform.changelog.${args.id}`,
      deepLink: `/announcements/${args.id}`,
      recordType: 'announcement',
      recordId: args.id,
    })

    if (!result.ok) break
    inserted += result.inserted ?? 0
  }

  return inserted
}

export async function publishPlatformChangelogAction(
  input: unknown,
): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = changelogSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the changelog.' }
  }

  const { title, body, version, publishedAt } = parsed.data

  if (!isValidPublishedAt(publishedAt)) {
    return { ok: false, message: 'Use a valid publication date and time.' }
  }

  const publishedIso = publishedAt
    ? new Date(publishedAt).toISOString()
    : new Date().toISOString()

  const supabase = await createClient()
  const base = changelogSlugBase(version)
  const bodyMd = changelogBody(version, body)

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = `${base}-${randomUUID().slice(0, 6)}`

    const { data: created, error } = await supabase
      .from('announcements')
      .insert({
        slug,
        title,
        body_md: bodyMd,
        kind: CHANGELOG_KIND,
        audience: 'all',
        // Platform-wide: not owned by a single org's changelog stream.
        org_id: null,
        status: 'published',
        published_at: publishedIso,
        created_by: gate.session.id,
      })
      .select('id, slug')
      .single()

    if (!error && created) {
      const audited = await writePlatformAudit(gate.session, {
        action: 'platform.changelog.publish',
        entityType: 'announcement',
        entityId: created.id,
        after: {
          slug: created.slug,
          title,
          version,
          kind: CHANGELOG_KIND,
          status: 'published',
          published_at: publishedIso,
        },
      })

      if (!audited) {
        // Roll the announcement back so a retry cannot mint a second live one.
        const { error: rollbackError } = await supabase
          .from('announcements')
          .delete()
          .eq('id', created.id)

        if (rollbackError) {
          console.error('changelog rollback failed:', rollbackError.message)
        }

        return {
          ok: false,
          message: rollbackError
            ? 'The changelog was published but could not be audited or reverted. Review /announcements before retrying.'
            : 'The changelog was not published: its audit row could not be written.',
        }
      }

      const notified = await notifyChangelogPublished({
        id: created.id,
        title,
        body,
      }).catch(() => 0)

      revalidatePlatform()
      revalidatePath('/announcements')
      revalidatePath(`/announcements/${created.id}`)
      revalidatePath('/notifications')

      return {
        ok: true,
        id: created.id,
        message:
          'Changelog published to every member.' +
          (notified > 0 ? ` ${notified} in-app notifications were delivered.` : ''),
      }
    }

    if (error && error.code !== '23505') {
      return { ok: false, message: error.message }
    }
  }

  return {
    ok: false,
    message: 'Could not reserve a unique address for this changelog. Try another version.',
  }
}
