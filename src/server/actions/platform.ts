'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasRequiredAal, isAuthorityDenial } from '@/server/auth/authority'
import { cacheDelete, cacheKey } from '@/server/cache'
import { getSession, type SessionUser } from '@/server/auth/session'
import { writeAuditRow, type AuditClient } from '@/server/services/audit-writer'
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
  { ok: true; message: string; id?: string } | { ok: false; message: string }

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

const breakGlassSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(10, 'Give a reason of at least 10 characters.')
    .max(500, 'Keep the reason to 500 characters or fewer.'),
  minutes: z.coerce
    .number()
    .int('Choose a whole number of minutes.')
    .min(5, 'Break-glass lasts at least 5 minutes.')
    .max(120, 'Break-glass lasts at most 120 minutes.'),
})

const orgStateSchema = z.object({
  orgId: UUID,
  active: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(5, 'Give a reason of at least 5 characters.')
    .max(500, 'Keep the reason to 500 characters or fewer.'),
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
 * Append the console's own audit row through `public.write_audit` (0060 §6).
 *
 * The console acts outside the org plane, so it asks for a platform row
 * (`p_org_id: null`). `write_audit` resolves that through `app.active_org_id()`:
 * a member-less super_admin gets the org-less row 0054 accepts, and a
 * super_admin who also holds a membership gets that org's ledger, which is still
 * a valid, chained row. The RPC derives the actor from the request, which is
 * what makes the row unforgeable; only a database without the RPC falls back to
 * the legacy insert inside `writeAuditRow`.
 */
async function writePlatformAudit(
  session: SessionUser,
  row: PlatformAuditInput,
): Promise<boolean> {
  const user = (await createClient()) as unknown as AuditClient
  const admin = createAdminClient() as unknown as AuditClient

  return writeAuditRow(
    {
      actorId: session.id,
      actorRole: session.primaryRole,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      before: row.before,
      after: row.after,
      orgId: null,
    },
    { user, admin },
  )
}

/**
 * The database's own refusals are plain English and carry no table, policy or
 * constraint names. A RLS denial is replaced with the same message the gate
 * would have given (M9); anything else is logged and generalised.
 */
function platformDatabaseMessage(
  error: { code?: string | null; message: string },
  fallback: string,
): string {
  if (isAuthorityDenial(error)) return PLATFORM_DENIAL
  if (error.code === '22023' || error.code === '55000' || error.code === '23505') {
    return error.message
  }
  console.error('platform action failed:', error.code, error.message)
  return fallback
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
      message: error
        ? platformDatabaseMessage(error, 'The organisation could not be set up.')
        : 'The organisation could not be set up.',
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

/**
 * Activate or deactivate one organisation.
 *
 * The home organisation cannot be deactivated, every change needs a reason, and
 * `public.set_org_active()` writes the `org.activate`/`org.deactivate` audit row
 * in the same transaction. Nothing here creates an account or a mailbox.
 */
export async function setOrgActiveAction(input: unknown): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = orgStateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('set_org_active', {
    p_org: parsed.data.orgId,
    p_active: parsed.data.active,
    p_reason: parsed.data.reason,
  })

  if (error) {
    return {
      ok: false,
      message: platformDatabaseMessage(
        error,
        'The organisation state could not be changed.',
      ),
    }
  }

  revalidatePlatform()
  revalidatePath('/admin/org')

  return {
    ok: true,
    message:
      data === false
        ? 'That organisation was already in that state.'
        : parsed.data.active
          ? 'Organisation activated.'
          : 'Organisation deactivated. No account, password or mailbox was touched.',
  }
}

// ── Feature flags ───────────────────────────────────────────────────────────

export async function setFeatureFlagAction(
  input: unknown,
): Promise<PlatformActionResult> {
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

  if (readError) {
    return {
      ok: false,
      message: platformDatabaseMessage(
        readError,
        'The current flag state could not be read.',
      ),
    }
  }

  const { error } = await supabase.from('feature_flags').upsert(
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
      ? await supabase
          .from('feature_flags')
          .update({ enabled: current.enabled })
          .eq('key', key)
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

  await cacheDelete(cacheKey('feature-flag', key))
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

// ── Break-glass ─────────────────────────────────────────────────────────────
//
// Requirement §1/§5: the platform role is *not* a data superuser. It reads an
// academic queue only while an explicit, reasoned, time-bounded grant is live.
// The grant is an audit row, so it expires by clock and leaves a record; the
// console shows the live grant and offers an early end.

export type BreakGlassResult =
  { ok: true; expiresAt: string; message: string } | { ok: false; message: string }

export async function requestBreakGlassAction(input: unknown): Promise<BreakGlassResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = breakGlassSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('request_platform_break_glass', {
    p_reason: parsed.data.reason,
    p_minutes: parsed.data.minutes,
  })

  if (error || !data) {
    return {
      ok: false,
      message: error
        ? platformDatabaseMessage(error, 'Break-glass access could not be recorded.')
        : 'Break-glass access could not be recorded.',
    }
  }

  revalidatePlatform()

  return {
    ok: true,
    expiresAt: data,
    message: `Break-glass access is live for ${parsed.data.minutes} minutes. Every use is in the audit log.`,
  }
}

/** End the live grant early; ending with nothing live is a no-op. */
export async function endBreakGlassAction(): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const supabase = await createClient()
  const { error } = await supabase.rpc('end_platform_break_glass')

  if (error) {
    return {
      ok: false,
      message: platformDatabaseMessage(error, 'Break-glass access could not be ended.'),
    }
  }

  revalidatePlatform()
  return { ok: true, message: 'Break-glass access ended.' }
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
 * is notified in chunks with the same stable event key. The key
 * (`platform.changelog.<announcement id>`) plus the helper's
 * `onConflict: (org_id, user_id, event_key)` upsert (0072) make a retry
 * idempotent: a member who already has the row is skipped instead of notified
 * twice, and the same changelog in a second org is its own row. A failure here
 * never rolls back the published announcement.
 */
async function notifyChangelogPublished(args: {
  id: string
  title: string
  body: string
}): Promise<{ inserted: number; attempted: number }> {
  const recipients = await activeRecipientIds()
  if (recipients.length === 0) return { inserted: 0, attempted: 0 }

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

  return { inserted, attempted: recipients.length }
}

export async function publishPlatformChangelogAction(
  input: unknown,
): Promise<PlatformActionResult> {
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return { ok: false, message: gate.message }

  const parsed = changelogSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the changelog.',
    }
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
      }).catch(() => ({ inserted: 0, attempted: 0 }))

      revalidatePlatform()
      revalidatePath('/announcements')
      revalidatePath(`/announcements/${created.id}`)
      revalidatePath('/notifications')

      const delivery =
        notified.attempted === 0
          ? ''
          : notified.inserted === notified.attempted
            ? ` ${notified.inserted} in-app notifications were delivered.`
            : ` ${notified.inserted} of ${notified.attempted} in-app notifications were delivered; the rest already had it or could not be written.`

      return {
        ok: true,
        id: created.id,
        message: 'Changelog published to every member.' + delivery,
      }
    }

    if (error && error.code !== '23505') {
      return {
        ok: false,
        message: platformDatabaseMessage(error, 'The changelog could not be published.'),
      }
    }
  }

  return {
    ok: false,
    message:
      'Could not reserve a unique address for this changelog. Try another version.',
  }
}
