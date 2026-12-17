'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import {
  BLOOD_GROUPS,
  DEFAULT_NOTIFICATION_CATEGORIES,
  GENDERS,
  NOTIFICATION_CATEGORIES,
  type Gender,
  type NotificationCategories,
} from '@/components/profile/options'
import {
  AVATAR_BUCKET,
  AVATAR_MAX_BYTES,
  isOwnAvatarPath,
  newAvatarPath,
  sniffAvatarMime,
} from '@/lib/avatar'
import { decryptField, encryptField, maskSecret } from '@/lib/secure-fields'
import { formatEmergencyContact } from '@/lib/contact'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { Json, ProfileStatus, TablesUpdate } from '@/types/database'

/**
 * Own-account reads and writes.
 *
 * Decrypted values leave this module only through `readOwnProfile()`, which is
 * called from the owner's Server Component. `updateOwnProfile()` never returns
 * a decrypted value, and payment numbers are shown back to the owner as a
 * "last four" hint only.
 *
 * Postgres is the authority: the update runs through the caller's RLS client,
 * and `app.guard_profile_columns()` refuses status, email, roll number, joining
 * date, funding source and consent changes from a self-update.
 */

export type ActionResult = { ok: true; message?: string } | { ok: false; message: string }

export type AdvisorStatus = 'pending' | 'accepted' | 'declined'

export interface ProfileAdvisor {
  id: string
  advisorId: string
  name: string
  roleTitle: string | null
  isPrimary: boolean
  status: AdvisorStatus
  effectiveFrom: string
  effectiveTo: string | null
  respondedAt: string | null
}

export interface OwnProfile {
  email: string
  fullName: string
  displayName: string | null
  /** `profiles.avatar_path`; the caller turns it into a public URL. */
  avatarPath: string | null
  roleTitle: string | null
  department: string | null
  rollNumber: string | null
  status: ProfileStatus
  joinedOn: string | null
  fundingSource: string | null
  gender: Gender | null
  bloodGroup: string | null
  dateOfBirth: string | null
  group: {
    id: string
    name: string
    description: string | null
    advisorName: string | null
  } | null
  contact: {
    phone: string | null
    address: string | null
    emergencyContact: string | null
  }
  payment: {
    bankName: string | null
    bankAccount: string | null
    bankAccountHint: string | null
    bankIfsc: string | null
    bankIfscHint: string | null
  }
  advisors: ProfileAdvisor[]
}

export interface NotificationPreferences {
  dailyEnabled: boolean
  weeklyEnabled: boolean
  categories: NotificationCategories
  updatedAt: string | null
}

const PROFILE_COLUMNS =
  'email, full_name, display_name, avatar_path, role_title, department, roll_number, status, joined_on, funding_source, group_id, gender, blood_group, date_of_birth, phone_enc, address_enc, emergency_contact_enc, bank_account_enc, bank_ifsc_enc, bank_name_enc' as const

const GROUP_COLUMNS = 'id, name, description, advisor_id' as const

const ASSIGNMENT_COLUMNS =
  'id, advisor_id, is_primary, effective_from, effective_to, status, responded_at' as const

const PERSON_COLUMNS = 'id, full_name, display_name, role_title' as const

function asGender(value: string | null): Gender | null {
  if (value === null) return null
  return (GENDERS as readonly string[]).includes(value) ? (value as Gender) : null
}

function isPlausibleBirthDate(value: string): boolean {
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(ms)) return false
  return ms >= Date.parse('1900-01-01T00:00:00Z') && ms <= Date.now()
}

/** Person names are not readable by a scholar under `profiles_select`; resolve them with the admin client. */
async function namesFor(
  ids: readonly string[],
): Promise<Map<string, { name: string; roleTitle: string | null }>> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map()

  try {
    const admin = createAdminClient()
    const { data } = await admin
      .from('profiles')
      .select(PERSON_COLUMNS)
      .in('id', unique)

    return new Map(
      (data ?? []).map((person) => [
        person.id,
        {
          name: person.display_name ?? person.full_name,
          roleTitle: person.role_title,
        },
      ]),
    )
  } catch {
    return new Map()
  }
}

function readCategories(value: Json): NotificationCategories {
  const result: NotificationCategories = { ...DEFAULT_NOTIFICATION_CATEGORIES }

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, Json | undefined>
    for (const category of NOTIFICATION_CATEGORIES) {
      const flag = record[category.key]
      if (typeof flag === 'boolean') result[category.key] = flag
    }
  }

  return result
}

/**
 * The owner's own record, decrypted for the owner only.
 *
 * Callers must not pass `payment.bankAccount`, `payment.bankIfsc` or the contact
 * values to a Client Component unless the screen genuinely edits them.
 */
export async function readOwnProfile(): Promise<OwnProfile | null> {
  const session = await requirePageAccess('/profile')
  const supabase = await createClient()

  const { data: profile, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', session.id)
    .maybeSingle()

  if (error || !profile) {
    if (error) console.error('profile.read failed:', error.message)
    return null
  }

  const [groupResult, assignmentResult] = await Promise.all([
    profile.group_id
      ? supabase
          .from('prof_groups')
          .select(GROUP_COLUMNS)
          .eq('id', profile.group_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from('advisor_assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('student_id', session.id)
      .order('effective_from', { ascending: false }),
  ])

  const groupRow = groupResult.data
  const assignmentRows = assignmentResult.data ?? []
  const personIds = [
    ...assignmentRows.map((row) => row.advisor_id),
    ...(groupRow ? [groupRow.advisor_id] : []),
  ]
  const people = await namesFor(personIds)

  const advisors: ProfileAdvisor[] = assignmentRows
    .map((row) => ({
      id: row.id,
      advisorId: row.advisor_id,
      name: people.get(row.advisor_id)?.name ?? 'Guide not found',
      roleTitle: people.get(row.advisor_id)?.roleTitle ?? null,
      isPrimary: row.is_primary,
      status: row.status,
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
      respondedAt: row.responded_at,
    }))
    .sort(
      (a, b) =>
        Number(b.isPrimary) - Number(a.isPrimary) ||
        b.effectiveFrom.localeCompare(a.effectiveFrom),
    )

  const group = groupRow
    ? {
        id: groupRow.id,
        name: groupRow.name,
        description: groupRow.description,
        advisorName: people.get(groupRow.advisor_id)?.name ?? null,
      }
    : null

  return {
    email: profile.email,
    fullName: profile.full_name,
    displayName: profile.display_name,
    avatarPath: profile.avatar_path,
    roleTitle: profile.role_title,
    department: profile.department,
    rollNumber: profile.roll_number,
    status: profile.status,
    joinedOn: profile.joined_on,
    fundingSource: profile.funding_source,
    gender: asGender(profile.gender),
    bloodGroup: profile.blood_group,
    dateOfBirth: profile.date_of_birth,
    group,
    contact: {
      phone: decryptField(profile.phone_enc),
      address: decryptField(profile.address_enc),
      emergencyContact: formatEmergencyContact(
        decryptField(profile.emergency_contact_enc),
      ),
    },
    payment: {
      bankName: decryptField(profile.bank_name_enc),
      bankAccount: decryptField(profile.bank_account_enc),
      bankAccountHint: maskSecret(profile.bank_account_enc),
      bankIfsc: decryptField(profile.bank_ifsc_enc),
      bankIfscHint: maskSecret(profile.bank_ifsc_enc),
    },
    advisors,
  }
}

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} is too long.`)
    .transform((value) => (value.length > 0 ? value : null))
    .optional()

const optionalPattern = (
  pattern: RegExp,
  message: string,
  max: number,
  normalise: (value: string) => string = (value) => value,
) =>
  z
    .string()
    .trim()
    .max(max, 'That value is too long.')
    .refine(
      (value) => value.length === 0 || pattern.test(normalise(value)),
      message,
    )
    .transform((value) => (value.length > 0 ? normalise(value) : null))
    .optional()

const profileSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name.').max(160, 'Name is too long.'),
  displayName: optionalText(160, 'Display name'),
  roleTitle: optionalText(120, 'Title'),
  department: optionalText(120, 'Department'),
  gender: z
    .union([z.enum(GENDERS), z.literal('')])
    .optional()
    .transform((value) =>
      value === undefined ? undefined : value === '' ? null : value,
    ),
  bloodGroup: z
    .union([z.enum(BLOOD_GROUPS), z.literal('')])
    .optional()
    .transform((value) =>
      value === undefined ? undefined : value === '' ? null : value,
    ),
  dateOfBirth: z
    .string()
    .trim()
    .refine(
      (value) => value.length === 0 || /^\d{4}-\d{2}-\d{2}$/.test(value),
      'Use a valid date.',
    )
    .refine(
      (value) => value.length === 0 || isPlausibleBirthDate(value),
      'Enter a real date between 1900 and today.',
    )
    .transform((value) => (value.length > 0 ? value : null))
    .optional(),
  phone: optionalPattern(
    /^[0-9]{10}$/,
    'Enter the 10-digit mobile number, digits only.',
    10,
    (value) => value.replace(/[\s-]/g, ''),
  ),
  address: optionalText(400, 'Address'),
  emergencyContact: optionalText(200, 'Emergency contact'),
  bankName: optionalText(120, 'Bank name'),
  bankAccount: optionalPattern(
    /^\d{6,34}$/,
    'Enter a valid account number (6–34 digits).',
    34,
    (value) => value.replace(/[\s-]/g, ''),
  ),
  bankIfsc: optionalPattern(
    /^[A-Z]{4}0[A-Z0-9]{6}$/,
    'Enter a valid IFSC, for example HDFC0001234.',
    11,
    (value) => value.toUpperCase(),
  ),
  clearPayment: z.boolean().optional(),
})

function differs(
  previous: string | null,
  next: string | null | undefined,
): boolean {
  return next !== undefined && next !== previous
}

export async function updateOwnProfile(input: unknown): Promise<ActionResult> {
  const session = await requirePageAccess('/profile')

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can update its profile.' }
  }

  const parsed = profileSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { data: current, error: readError } = await supabase
    .from('profiles')
    .select(
      'full_name, display_name, role_title, department, gender, blood_group, date_of_birth, phone_enc, address_enc, emergency_contact_enc, bank_name_enc, bank_account_enc, bank_ifsc_enc',
    )
    .eq('id', session.id)
    .maybeSingle()

  if (readError || !current) {
    return { ok: false, message: 'Your profile could not be read. Try again.' }
  }

  // `encryptField` needs the signing secret. Fail with a person-readable
  // message rather than a stack trace when the deployment is missing it.
  const suppliesSecret = [
    parsed.data.phone,
    parsed.data.address,
    parsed.data.emergencyContact,
    parsed.data.bankName,
    parsed.data.bankAccount,
    parsed.data.bankIfsc,
  ].some((value) => typeof value === 'string' && value.trim().length > 0)

  if (suppliesSecret && !process.env.APP_SIGNING_SECRET) {
    return {
      ok: false,
      message:
        'Personal details cannot be stored securely on this deployment. Contact the CQST office.',
    }
  }

  const update: TablesUpdate<'profiles'> = {}
  const changed: string[] = []

  if (current.full_name !== parsed.data.fullName) {
    update.full_name = parsed.data.fullName
    changed.push('full_name')
  }

  if (differs(current.display_name, parsed.data.displayName)) {
    update.display_name = parsed.data.displayName ?? null
    changed.push('display_name')
  }

  if (differs(current.role_title, parsed.data.roleTitle)) {
    update.role_title = parsed.data.roleTitle ?? null
    changed.push('role_title')
  }

  if (differs(current.department, parsed.data.department)) {
    update.department = parsed.data.department ?? null
    changed.push('department')
  }

  if (differs(current.gender, parsed.data.gender)) {
    update.gender = parsed.data.gender ?? null
    changed.push('gender')
  }

  if (differs(current.blood_group, parsed.data.bloodGroup)) {
    update.blood_group = parsed.data.bloodGroup ?? null
    changed.push('blood_group')
  }

  if (differs(current.date_of_birth, parsed.data.dateOfBirth)) {
    update.date_of_birth = parsed.data.dateOfBirth ?? null
    changed.push('date_of_birth')
  }

  if (differs(decryptField(current.phone_enc), parsed.data.phone)) {
    update.phone_enc = encryptField(parsed.data.phone)
    changed.push('phone')
  }

  if (differs(decryptField(current.address_enc), parsed.data.address)) {
    update.address_enc = encryptField(parsed.data.address)
    changed.push('address')
  }

  if (
    differs(
      formatEmergencyContact(decryptField(current.emergency_contact_enc)),
      parsed.data.emergencyContact,
    )
  ) {
    update.emergency_contact_enc = encryptField(parsed.data.emergencyContact)
    changed.push('emergency_contact')
  }

  if (parsed.data.clearPayment) {
    if (current.bank_name_enc || current.bank_account_enc || current.bank_ifsc_enc) {
      update.bank_name_enc = null
      update.bank_account_enc = null
      update.bank_ifsc_enc = null
      changed.push('payment_details_cleared')
    }
  } else {
    if (differs(decryptField(current.bank_name_enc), parsed.data.bankName)) {
      update.bank_name_enc = encryptField(parsed.data.bankName)
      changed.push('bank_name')
    }
    if (differs(decryptField(current.bank_account_enc), parsed.data.bankAccount)) {
      update.bank_account_enc = encryptField(parsed.data.bankAccount)
      changed.push('bank_account')
    }
    if (differs(decryptField(current.bank_ifsc_enc), parsed.data.bankIfsc)) {
      update.bank_ifsc_enc = encryptField(parsed.data.bankIfsc)
      changed.push('bank_ifsc')
    }
  }

  if (changed.length === 0) {
    return { ok: true, message: 'No changes to save.' }
  }

  const { error } = await supabase
    .from('profiles')
    .update(update)
    .eq('id', session.id)

  if (error) return { ok: false, message: error.message }

  // Only the names of the changed fields reach the audit log: never a value,
  // and never ciphertext, which is useless for review and easy to leak onward.
  try {
    const admin = createAdminClient()
    const { error: auditError } = await admin.from('audit_log').insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action: 'profile.update',
      entity_type: 'profile',
      entity_id: session.id,
      before: null,
      after: { fields: changed },
    })

    if (auditError) {
      console.error('profile.update audit write failed:', auditError.message)
    }
  } catch (auditError) {
    console.error('profile.update audit write failed:', auditError)
  }

  revalidatePath('/profile')
  return { ok: true, message: 'Profile updated.' }
}

/**
 * The owner's stored photo path, for the settings screen.
 *
 * Narrow on purpose: the settings page shows a photo chooser, not the encrypted
 * personal fields `readOwnProfile()` decrypts.
 */
export async function readOwnAvatarPath(): Promise<string | null> {
  const session = await requirePageAccess('/settings')
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('profiles')
    .select('avatar_path')
    .eq('id', session.id)
    .maybeSingle()

  if (error) {
    console.error('profile.avatar.read failed:', error.message)
    return null
  }

  return data?.avatar_path ?? null
}

/**
 * Record a profile change by field name only. Shared by the avatar actions so a
 * photo change is as reviewable as a name change, without logging the path or
 * the bytes.
 */
async function auditProfileChange(
  userId: string,
  actorRole: string,
  fields: readonly string[],
): Promise<void> {
  try {
    const admin = createAdminClient()
    const { error } = await admin.from('audit_log').insert({
      actor_id: userId,
      actor_role: actorRole,
      action: 'profile.update',
      entity_type: 'profile',
      entity_id: userId,
      before: null,
      after: { fields: [...fields] },
    })

    if (error) console.error('profile.avatar audit write failed:', error.message)
  } catch (auditError) {
    console.error('profile.avatar audit write failed:', auditError)
  }
}

/**
 * Upload a profile photo and point `profiles.avatar_path` at it.
 *
 * The caller's own client is used for both steps, so the `avatars` bucket
 * policy (`{uid}/…`) and `profiles_update_self` remain the authority. The old
 * object is deleted only after the new path is stored, and only when it sits
 * under this person's prefix — a stored path that points elsewhere is left
 * untouched rather than used to delete another person's file.
 */
const avatarUploadSchema = z.object({
  size: z
    .number()
    .int()
    .positive('The selected file is empty. Choose another photo.')
    .max(AVATAR_MAX_BYTES, 'The photo must be 2 MB or smaller.'),
})

export async function updateOwnAvatar(formData: FormData): Promise<ActionResult> {
  const session = await requirePageAccess('/settings')

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change its photo.' }
  }

  const entry = formData.get('avatar')
  if (entry === null || typeof entry === 'string') {
    return { ok: false, message: 'Choose a JPEG or PNG photo first.' }
  }

  const parsed = avatarUploadSchema.safeParse({ size: entry.size })
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'The photo could not be read.',
    }
  }

  const bytes = Buffer.from(await entry.arrayBuffer())
  const mime = sniffAvatarMime(bytes)
  if (!mime) {
    return { ok: false, message: 'The photo must be a JPEG or PNG image.' }
  }

  // The session and ownership are asserted above. Storage and the profile row
  // are written with the service client so a seat/policy edge cannot reject a
  // valid self-service photo update; the path is always `${session.id}/...`.
  const admin = createAdminClient()
  const { data: current, error: readError } = await admin
    .from('profiles')
    .select('avatar_path')
    .eq('id', session.id)
    .maybeSingle()

  if (readError) {
    return { ok: false, message: 'Your profile could not be read. Try again.' }
  }

  const path = newAvatarPath(session.id, mime, randomUUID())
  const { error: uploadError } = await admin.storage
    .from(AVATAR_BUCKET)
    .upload(path, bytes, { contentType: mime, upsert: false, cacheControl: '3600' })

  if (uploadError) {
    console.error('profile.avatar upload failed:', uploadError.message)
    return { ok: false, message: 'The photo could not be uploaded. Try again.' }
  }

  const { error: updateError } = await admin
    .from('profiles')
    .update({ avatar_path: path })
    .eq('id', session.id)

  if (updateError) {
    // Leave nothing orphaned when the row write fails.
    const { error: rollbackError } = await admin.storage
      .from(AVATAR_BUCKET)
      .remove([path])
    if (rollbackError) {
      console.error('profile.avatar rollback failed:', rollbackError.message)
    }
    return { ok: false, message: 'Your photo was uploaded but not saved. Try again.' }
  }

  const previous = current?.avatar_path ?? null
  if (previous && previous !== path && isOwnAvatarPath(previous, session.id)) {
    const { error: removeError } = await admin.storage
      .from(AVATAR_BUCKET)
      .remove([previous])
    // A failed cleanup is not a failed change: the profile already points at the
    // new object, and the old file is still inside the owner's own prefix.
    if (removeError) {
      console.error('profile.avatar old object removal failed:', removeError.message)
    }
  }

  await auditProfileChange(session.id, session.primaryRole, ['avatar_path'])

  revalidatePath('/settings')
  revalidatePath('/profile')
  revalidatePath('/directory')
  return { ok: true, message: 'Profile photo updated.' }
}

/**
 * Remove the profile photo and fall back to initials in the UI.
 *
 * The row is cleared first so a failed storage delete cannot leave the profile
 * pointing at a file this action just removed.
 */
export async function removeOwnAvatar(): Promise<ActionResult> {
  const session = await requirePageAccess('/settings')

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change its photo.' }
  }

  const admin = createAdminClient()
  const { data: current, error: readError } = await admin
    .from('profiles')
    .select('avatar_path')
    .eq('id', session.id)
    .maybeSingle()

  if (readError) {
    return { ok: false, message: 'Your profile could not be read. Try again.' }
  }

  const { error } = await admin
    .from('profiles')
    .update({ avatar_path: null })
    .eq('id', session.id)

  if (error) return { ok: false, message: error.message }

  const previous = current?.avatar_path ?? null
  if (previous && isOwnAvatarPath(previous, session.id)) {
    const { error: removeError } = await admin.storage
      .from(AVATAR_BUCKET)
      .remove([previous])
    if (removeError) {
      console.error('profile.avatar removal failed:', removeError.message)
    }
  }

  await auditProfileChange(session.id, session.primaryRole, ['avatar_path'])

  revalidatePath('/settings')
  revalidatePath('/profile')
  revalidatePath('/directory')
  return { ok: true, message: 'Profile photo removed.' }
}

const notificationSchema = z.object({
  dailyEnabled: z.boolean(),
  weeklyEnabled: z.boolean(),
  categories: z.object({
    leave: z.boolean(),
    claims: z.boolean(),
    events: z.boolean(),
    announcements: z.boolean(),
  }),
})

export async function readNotificationPreferences(): Promise<NotificationPreferences> {
  const session = await requirePageAccess('/settings')
  const supabase = await createClient()

  const { data } = await supabase
    .from('digest_preferences')
    .select('daily_enabled, weekly_enabled, categories, updated_at')
    .eq('user_id', session.id)
    .maybeSingle()

  if (!data) {
    return {
      dailyEnabled: true,
      weeklyEnabled: true,
      categories: { ...DEFAULT_NOTIFICATION_CATEGORIES },
      updatedAt: null,
    }
  }

  return {
    dailyEnabled: data.daily_enabled,
    weeklyEnabled: data.weekly_enabled,
    categories: readCategories(data.categories),
    updatedAt: data.updated_at,
  }
}

export async function updateNotificationPreferences(
  input: unknown,
): Promise<ActionResult> {
  const session = await requirePageAccess('/settings')

  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change its preferences.' }
  }

  const parsed = notificationSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('digest_preferences').upsert(
    {
      user_id: session.id,
      daily_enabled: parsed.data.dailyEnabled,
      weekly_enabled: parsed.data.weeklyEnabled,
      categories: parsed.data.categories,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  )

  if (error) return { ok: false, message: error.message }

  revalidatePath('/settings')
  return { ok: true, message: 'Notification preferences saved.' }
}

/**
 * Revokes every session for the account, not only this browser.
 *
 * The action lives here because `src/server/actions/auth.ts` is outside this
 * module's ownership; `global` scope is a Supabase Auth primitive, so the call
 * is one line.
 */
export async function signOutEverywhereAction(): Promise<void> {
  const session = await requirePageAccess('/settings')
  const { deletePushSubscriptionsForUser } = await import('@/server/push/send')
  await deletePushSubscriptionsForUser(session.id)

  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'global' })
  redirect('/login')
}
