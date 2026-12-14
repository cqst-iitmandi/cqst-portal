'use server'

import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { constantTimeEqual, sha256Hex } from '@/lib/crypto'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import {
  AFFILIATION_CODE_PATTERN,
  BLOOD_GROUPS,
  FUNDING_SOURCES,
  GENDER_VALUES,
  HIGHEST_DEGREES,
  ORCID_PATTERN,
  REQUESTED_RESOURCE_VALUES,
  RESEARCH_DOMAINS,
  TOOLS,
  affiliationLabel,
  isDefaultOrgAffiliation,
  isFacultyRole,
  isPublicOnboardingRole,
  normaliseAffiliation,
  roleLabel,
} from '@/lib/onboarding'
import { createAdminClient } from '@/lib/supabase/server'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'
import { officeRecipients } from '@/server/email/recipients'
import { autoApproveFacultyApplication } from '@/server/services/onboarding-faculty'
import { canManageOrg, hasRequiredAal } from '@/server/auth/authority'
import { requirePageAccess } from '@/server/auth/guard'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'
import {
  ABANDONED_RELEASE_NOTE,
  GUIDE_TOKEN_TTL_MS,
  MAX_ONBOARDING_OTP_ATTEMPTS,
  abandonedReleaseAllowed,
  guideTokenExpiry,
  guideTokenOpen,
  intakeClosedBlocks,
  otpAttemptMessage,
  otpAttemptOutcome,
  type PublicIntakeStep,
} from '@/server/services/onboarding-admin-policy'
import type { Json, TablesInsert } from '@/types/database'

import { actionEmailOrg } from './email-org'

/**
 * Public onboarding intake.
 *
 * These four actions run without a session, so each one is written as if every
 * field and every argument is hostile:
 *
 *   - the feature flag is re-read here (the page reading it is not a gate);
 *   - a reference alone is never enough — the stored status must still be the
 *     one that permits the transition;
 *   - the OTP is compared as a SHA-256 hash in constant time;
 *   - the guide link carries 24 random bytes, not the application reference;
 *   - no error message reveals another applicant's data.
 */

/** Exactly the two IIT Mandi domains the centre issues addresses on. */
const INSTITUTE_EMAIL =
  /^[A-Za-z0-9._%+-]+@(?:iitmandi\.ac\.in|students\.iitmandi\.ac\.in)$/
const MOBILE = /^[0-9]{10}$/
const PHONE = /^\+?[0-9]{7,15}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const APP_REF = /^CQST\/APP\/\d{4}\/\d{4}$/
const GUIDE_TOKEN = /^[0-9a-f]{48}$/
const OTP = /^\d{6}$/

const PHOTO_MAX_BYTES = 2 * 1024 * 1024
const ID_MAX_BYTES = 10 * 1024 * 1024
const OTP_TTL_MS = 15 * 60 * 1000
/** 14 minutes, leaving a one-minute floor between two codes. */
const OTP_RESEND_PROXY_MS = 14 * 60 * 1000
/** A six-digit code is only as strong as the attempt budget behind it. */
const MAX_OTP_ATTEMPTS = MAX_ONBOARDING_OTP_ATTEMPTS

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
}

const PHOTO_MIMES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png'])
const ID_MIMES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'application/pdf',
])

type ActionResult<T> = ({ ok: true } & T) | { ok: false; message: string }

// ── Reading the form ───────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
}

/** Phone numbers are stored without spacing or punctuation; the check is digits. */
function normalisePhone(value: string | undefined): string | undefined {
  return value?.replace(/[\s()\-.]/g, '')
}

function readFile(formData: FormData, key: string): File | null {
  const value = formData.get(key)
  return value !== null && typeof value !== 'string' ? value : null
}

/** Magic-byte check: a MIME header (or extension) is not evidence of type. */
function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return 'application/pdf'
  }
  return null
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function optionValues(options: readonly { value: string }[]): readonly string[] {
  return options.map((option) => option.value)
}

// ── Validation ─────────────────────────────────────────────────────────────

const researchDomainValues = optionValues(RESEARCH_DOMAINS)
const toolValues = optionValues(TOOLS)
const fundingValues = optionValues(FUNDING_SOURCES)
const bloodGroupValues = optionValues(BLOOD_GROUPS)

const projectSchema = z.object({
  code: z.string().trim().min(1, 'Each project needs a code.').max(60),
  title: z.string().trim().min(1, 'Each project needs a title.').max(240),
  agency: z.string().trim().max(160).optional(),
})

/**
 * One schema for the whole payload. Role-dependent requirements live in
 * `superRefine` so the browser and the server cannot disagree about which
 * fields exist for which branch.
 */
const onboardingSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name.').max(160),
    instituteEmail: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        INSTITUTE_EMAIL,
        'Use your @iitmandi.ac.in or @students.iitmandi.ac.in address.',
      ),
    personalEmail: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email('Enter a valid personal email address.')),
    phone: z.string().regex(MOBILE, 'Enter a 10-digit mobile number.'),
    roleKey: z
      .string()
      .refine(
        isPublicOnboardingRole,
        'Choose one of the listed positions. B.Tech, M.Sc. and intern accounts are created by the CQST office.',
      ),
    affiliation: z
      .string()
      .trim()
      .max(24)
      .transform(normaliseAffiliation)
      .pipe(
        z
          .string()
          .regex(AFFILIATION_CODE_PATTERN, 'Choose your organisation from the list.'),
      ),
    affiliationOther: z.string().trim().max(160).optional(),

    // Faculty branch
    employeeId: z.string().trim().max(60).optional(),
    academicRank: z.string().trim().max(60).optional(),
    groupName: z.string().trim().max(160).optional(),
    groupCode: z.string().trim().max(40).optional(),
    researchDomains: z
      .array(z.string())
      .max(20)
      .refine(
        (values) => values.every((value) => researchDomainValues.includes(value)),
        'Choose research domains from the list.',
      ),
    officeLocation: z.string().trim().max(160).optional(),
    webpage: z.string().trim().max(300).optional(),
    projects: z.array(projectSchema).max(20),
    groupAdmin: z.boolean(),

    // Scholar / postdoc / project staff / intern branch
    rollNumber: z.string().trim().max(40).optional(),
    joinedOn: z.string().trim().max(10).optional(),
    tenureEnd: z.string().trim().max(10).optional(),
    guideId: z.string().trim().regex(UUID).optional(),
    coGuideId: z.string().trim().regex(UUID).optional(),
    taGuideId: z.string().trim().regex(UUID).optional(),
    groupId: z.string().trim().regex(UUID).optional(),
    projectId: z.string().trim().regex(UUID).optional(),
    fundingSource: z.string().trim().max(60).optional(),
    dateOfBirth: z.string().trim().max(10).optional(),
    gender: z.enum(GENDER_VALUES).optional(),
    bloodGroup: z.string().trim().max(10).optional(),
    currentResidence: z.string().trim().max(300).optional(),

    // Academic record (0039)
    priorInstitution: z.string().trim().max(200).optional(),
    highestDegree: z.enum(HIGHEST_DEGREES).optional(),
    orcid: z
      .string()
      .trim()
      .toUpperCase()
      .regex(ORCID_PATTERN, 'Use the 0000-0000-0000-0000 ORCID format.')
      .optional(),
    googleScholar: z.string().trim().max(300).optional(),
    softwareOther: z.string().trim().max(300).optional(),

    emergencyName: z.string().trim().max(160).optional(),
    emergencyRelation: z.string().trim().max(80).optional(),
    emergencyPhone: z.string().trim().max(30).optional(),

    // Portal access and software
    requestedResources: z.array(z.enum(REQUESTED_RESOURCE_VALUES)).max(4),
    tools: z
      .array(z.string())
      .max(30)
      .refine(
        (values) => values.every((value) => toolValues.includes(value)),
        'Choose tools from the list.',
      ),

    // Declarations
    safetyAccepted: z.boolean(),
    dataPolicyAccepted: z.boolean(),
  })
  .superRefine((data, ctx) => {
    const faculty = isFacultyRole(data.roleKey)

    if (data.affiliation === 'other' && !data.affiliationOther) {
      ctx.addIssue({
        code: 'custom',
        path: ['affiliationOther'],
        message: 'Say which institution or school you belong to.',
      })
    }

    if (!data.safetyAccepted) {
      ctx.addIssue({
        code: 'custom',
        path: ['safetyAccepted'],
        message: 'Accept the safety declaration to continue.',
      })
    }

    if (!data.dataPolicyAccepted) {
      ctx.addIssue({
        code: 'custom',
        path: ['dataPolicyAccepted'],
        message: 'Accept the data policy to continue.',
      })
    }

    if (data.webpage && !/^https?:\/\//i.test(data.webpage)) {
      ctx.addIssue({
        code: 'custom',
        path: ['webpage'],
        message: 'Use a full address starting with https://',
      })
    }

    if (data.googleScholar && !/^https?:\/\//i.test(data.googleScholar)) {
      ctx.addIssue({
        code: 'custom',
        path: ['googleScholar'],
        message: 'Use a full address starting with https://',
      })
    }

    if (faculty) {
      if (!data.employeeId) {
        ctx.addIssue({
          code: 'custom',
          path: ['employeeId'],
          message: 'Enter your employee ID.',
        })
      }
      if (!data.academicRank) {
        ctx.addIssue({
          code: 'custom',
          path: ['academicRank'],
          message: 'Choose your academic rank.',
        })
      }
      if (!data.groupName) {
        ctx.addIssue({
          code: 'custom',
          path: ['groupName'],
          message: 'Enter your group name.',
        })
      }
      if (!data.officeLocation) {
        ctx.addIssue({
          code: 'custom',
          path: ['officeLocation'],
          message: 'Enter your office location.',
        })
      }
      if (data.researchDomains.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['researchDomains'],
          message: 'Choose at least one research domain.',
        })
      }
      return
    }

    // Non-faculty: the academic window must hold. The guide requirement is
    // checked after parsing so a centre with no professor account yet can still
    // take applications; those go to the office to assign a guide.
    if (!data.rollNumber) {
      ctx.addIssue({
        code: 'custom',
        path: ['rollNumber'],
        message: 'Enter your roll or employee number.',
      })
    }
    if (!data.joinedOn || !isValidIsoDate(data.joinedOn)) {
      ctx.addIssue({
        code: 'custom',
        path: ['joinedOn'],
        message: 'Enter the date you joined.',
      })
    }
    if (!data.tenureEnd || !isValidIsoDate(data.tenureEnd)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tenureEnd'],
        message: 'Enter the date your position ends.',
      })
    } else if (
      data.joinedOn &&
      isValidIsoDate(data.joinedOn) &&
      data.tenureEnd < data.joinedOn
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['tenureEnd'],
        message: 'The end date cannot be before the joining date.',
      })
    }
    if (!data.fundingSource || !fundingValues.includes(data.fundingSource)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fundingSource'],
        message: 'Choose how your position is funded.',
      })
    }
    if (!data.dateOfBirth || !isValidIsoDate(data.dateOfBirth)) {
      ctx.addIssue({
        code: 'custom',
        path: ['dateOfBirth'],
        message: 'Enter your date of birth.',
      })
    } else if (data.dateOfBirth > todayIso()) {
      ctx.addIssue({
        code: 'custom',
        path: ['dateOfBirth'],
        message: 'The date of birth must be in the past.',
      })
    }
    if (!data.bloodGroup || !bloodGroupValues.includes(data.bloodGroup)) {
      ctx.addIssue({
        code: 'custom',
        path: ['bloodGroup'],
        message: 'Choose a blood group.',
      })
    }
    if (!data.emergencyName) {
      ctx.addIssue({
        code: 'custom',
        path: ['emergencyName'],
        message: 'Enter an emergency contact.',
      })
    }
    if (!data.emergencyRelation) {
      ctx.addIssue({
        code: 'custom',
        path: ['emergencyRelation'],
        message: 'Say how the contact is related to you.',
      })
    }
    if (!data.emergencyPhone || !PHONE.test(data.emergencyPhone)) {
      ctx.addIssue({
        code: 'custom',
        path: ['emergencyPhone'],
        message: 'Enter 7–15 digits for the emergency contact.',
      })
    }
  })

function parsePayload(formData: FormData): unknown | null {
  const raw = formData.get('payload')
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200_000) return null

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }

  const record = asRecord(value)
  if (!record) return null

  const projects = Array.isArray(record.projects)
    ? record.projects
        .slice(0, 20)
        .map(asRecord)
        .filter((entry): entry is Record<string, unknown> => entry !== null)
        .map((entry) => ({
          code: trimmed(entry.code) ?? '',
          title: trimmed(entry.title) ?? '',
          agency: trimmed(entry.agency),
        }))
    : []

  return {
    fullName: trimmed(record.fullName) ?? '',
    instituteEmail: trimmed(record.instituteEmail) ?? '',
    personalEmail: trimmed(record.personalEmail) ?? '',
    phone: normalisePhone(trimmed(record.phone)) ?? '',
    roleKey: trimmed(record.roleKey) ?? '',
    affiliation: trimmed(record.affiliation) ?? '',
    affiliationOther: trimmed(record.affiliationOther),
    employeeId: trimmed(record.employeeId),
    academicRank: trimmed(record.academicRank),
    groupName: trimmed(record.groupName),
    groupCode: trimmed(record.groupCode),
    researchDomains: stringList(record.researchDomains),
    officeLocation: trimmed(record.officeLocation),
    webpage: trimmed(record.webpage),
    projects,
    groupAdmin: record.groupAdmin === true,
    rollNumber: trimmed(record.rollNumber),
    joinedOn: trimmed(record.joinedOn),
    tenureEnd: trimmed(record.tenureEnd),
    guideId: trimmed(record.guideId),
    coGuideId: trimmed(record.coGuideId),
    taGuideId: trimmed(record.taGuideId),
    groupId: trimmed(record.groupId),
    projectId: trimmed(record.projectId),
    fundingSource: trimmed(record.fundingSource),
    dateOfBirth: trimmed(record.dateOfBirth),
    gender: trimmed(record.gender),
    bloodGroup: trimmed(record.bloodGroup),
    currentResidence: trimmed(record.currentResidence),
    priorInstitution: trimmed(record.priorInstitution),
    highestDegree: trimmed(record.highestDegree),
    orcid: trimmed(record.orcid),
    googleScholar: trimmed(record.googleScholar),
    softwareOther: trimmed(record.softwareOther),
    emergencyName: trimmed(record.emergencyName),
    emergencyRelation: trimmed(record.emergencyRelation),
    emergencyPhone: normalisePhone(trimmed(record.emergencyPhone)),
    requestedResources: stringList(record.requestedResources),
    tools: stringList(record.tools),
    safetyAccepted: record.safetyAccepted === true,
    dataPolicyAccepted: record.dataPolicyAccepted === true,
  }
}

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Check the highlighted fields.'
}

// ── Flag + storage helpers ─────────────────────────────────────────────────

async function onboardingClosed(): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { data } = await admin
      .from('feature_flags')
      .select('enabled')
      .eq('key', 'onboarding.enabled')
      .maybeSingle()
    return data ? data.enabled !== true : true
  } catch {
    // An unconfigured or unreachable database must fail closed for a public form.
    return true
  }
}

/**
 * `onboarding.enabled` closes *submission*. An application already in flight
 * keeps its verify, resend and guide steps: closing the form at the end of an
 * admission window must not freeze the queue (audit 04, H7). The switch is read
 * only for a step the rule says it governs, so the other three never depend on
 * it being reachable.
 */
async function intakeRefuses(step: PublicIntakeStep): Promise<boolean> {
  if (!intakeClosedBlocks(step)) return false
  return onboardingClosed()
}

type AdminClient = ReturnType<typeof createAdminClient>

/**
 * A guide, co-guide or TA guide must be a live **professor** account. The
 * responsibility chair account (`chaircqst@`) is deliberately chair-only and
 * cannot guide; the same person's personal `prof` account is used instead.
 */
async function isEligibleCqstGuide(admin: AdminClient, id: string): Promise<boolean> {
  const [{ data: grants }, { data: profile }] = await Promise.all([
    admin
      .from('user_roles')
      .select('role_key, expires_at')
      .eq('user_id', id)
      .in('role_key', ['prof']),
    admin.from('profiles').select('status, affiliation').eq('id', id).maybeSingle(),
  ])

  const now = Date.now()
  const liveGrant = (grants ?? []).some(
    (grant) => grant.expires_at === null || Date.parse(grant.expires_at) > now,
  )

  // The affiliation is display data. CQST is the only unit this portal
  // serves, so "not this unit" is the most precise check the app can make
  // without a second org; membership in SQL remains the authority.
  return (
    liveGrant &&
    profile?.status === 'active' &&
    isDefaultOrgAffiliation(profile.affiliation)
  )
}

/**
 * Resolve the selected affiliation against `org_units`.
 *
 * `available: false` means the org layer is not deployed (a database that has
 * not applied 0045); the form keeps working with the column default rather than
 * failing every submission. When the table is present, an unknown code is a
 * rejection, not a silent CQST placement.
 */
async function resolveOrgUnit(
  admin: AdminClient,
  code: string,
): Promise<{ available: boolean; id: string | null }> {
  try {
    const { data, error } = await admin
      .from('org_units')
      .select('id')
      .ilike('code', code)
      .eq('active', true)
      .maybeSingle()

    if (error) return { available: false, id: null }
    return { available: true, id: data?.id ?? null }
  } catch {
    return { available: false, id: null }
  }
}

async function removeUploads(
  admin: AdminClient,
  paths: readonly string[],
): Promise<void> {
  const present = paths.filter(Boolean)
  if (present.length === 0) return
  try {
    await admin.storage.from('documents').remove(present)
  } catch {
    // Best effort: an orphaned private object is better than a failed submit.
  }
}

// ── Emails ─────────────────────────────────────────────────────────────────

interface ApplicantSummary {
  ref: string
  /** The application's org; every mail about the application follows it. */
  orgId: string | null
  fullName: string
  roleKey: string
  affiliation: string
  instituteEmail: string
  personalEmail: string
  joinedOn: string | null
  tenureEnd: string | null
}

function verifyUrl(ref: string): string {
  return `${env.appUrl}/join/verify?ref=${encodeURIComponent(ref)}`
}

async function sendOtpEmail(
  applicant: ApplicantSummary,
  otp: string,
  options: { includeReceipt?: boolean } = {},
): Promise<void> {
  const includeReceipt = options.includeReceipt ?? true
  const name = escapeHtml(applicant.fullName)
  const ref = escapeHtml(applicant.ref)
  const code = escapeHtml(otp)
  const mail = await actionEmailOrg({ orgId: applicant.orgId })
  const testCc = (process.env.ONBOARDING_OTP_CC ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean)
    .map((email) => ({ email }))

  const text = [
    `Hello ${applicant.fullName},`,
    '',
    `Your onboarding application ${applicant.ref} has been received.`,
    '',
    `Verification code: ${otp}`,
    'This code is valid for 15 minutes and can be used once.',
    '',
    `Open ${verifyUrl(applicant.ref)} and enter the code to continue.`,
    '',
    'If you did not start this application, ignore this message.',
  ].join('\n')

  const html = brandedEmail(
    `
      <p>Hello ${name},</p>
      <p>We received your onboarding application <strong>${ref}</strong>.</p>
      <p>Your verification code is:</p>
      <p style="margin:14px 0;font:700 26px/1.2 Helvetica,Arial,sans-serif;letter-spacing:.28em">${code}</p>
      <p>The code is valid for 15 minutes and can be used once. Enter it on the verification page to continue.</p>
      <p>If you did not start this application, ignore this message and tell ${escapeHtml(mail.officeLabel)}.</p>
    `,
    {
      eyebrow: 'Verify your email',
      action: { label: 'Enter your code', url: verifyUrl(applicant.ref) },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  await queueAndSendEmail({
    to: [{ email: applicant.instituteEmail, name: applicant.fullName }],
    ...(testCc.length > 0 ? { cc: testCc } : {}),
    subject: `[${singleLine(applicant.ref)}] Verify your email address`,
    template: 'onboarding-otp',
    entityType: 'onboarding_application',
    entityId: applicant.ref,
    orgId: applicant.orgId,
    text,
    html,
    // The code must not be readable from the mail ledger by office/chair.
    redactPayload: true,
    // A resend must create a new row. The default dedupe key only sees the
    // subject and first line, so every code would collide and the second code
    // would never leave the outbox.
    idempotencyKey: `onboarding-otp:${applicant.ref}:${sha256Hex(otp)}`,
  })

  if (!includeReceipt) return

  // Confirmation to the personal address: no code, so a typo in the institute
  // address cannot hand the code to a stranger.
  const personalText = [
    `Hello ${applicant.fullName},`,
    '',
    `We received an onboarding application under ${applicant.ref}.`,
    `The verification code was sent to ${applicant.instituteEmail}.`,
    '',
    `If this was not you, ignore this message and tell ${mail.officeLabel}.`,
  ].join('\n')

  const personalHtml = brandedEmail(
    `
      <p>Hello ${name},</p>
      <p>We received an onboarding application under <strong>${ref}</strong>.</p>
      <p>The verification code was sent to <strong>${escapeHtml(applicant.instituteEmail)}</strong>. Only that address can complete verification.</p>
      <p>If this was not you, ignore this message and tell ${escapeHtml(mail.officeLabel)}.</p>
    `,
    {
      eyebrow: 'Application received',
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  await queueAndSendEmail({
    to: [{ email: applicant.personalEmail, name: applicant.fullName }],
    subject: `[${singleLine(applicant.ref)}] Application received`,
    template: 'onboarding-received',
    entityType: 'onboarding_application',
    entityId: applicant.ref,
    orgId: applicant.orgId,
    text: personalText,
    html: personalHtml,
  })
}

function applicantLines(applicant: ApplicantSummary): string[] {
  return [
    `Name: ${applicant.fullName}`,
    `Reference: ${applicant.ref}`,
    `Position: ${roleLabel(applicant.roleKey)}`,
    `Affiliation: ${affiliationLabel(applicant.affiliation)}`,
    applicant.joinedOn ? `Joined: ${applicant.joinedOn}` : null,
    applicant.tenureEnd ? `Tenure ends: ${applicant.tenureEnd}` : null,
  ].filter((line): line is string => line !== null)
}

async function sendGuideInviteEmail(args: {
  applicant: ApplicantSummary
  guideEmail: string
  guideName: string
  token: string
  expiresAt: string
}): Promise<void> {
  const url = `${env.appUrl}/join/guide/${args.token}`
  const lines = applicantLines(args.applicant)
  const validFor = `${GUIDE_TOKEN_TTL_MS / (24 * 60 * 60 * 1000)} days`
  const mail = await actionEmailOrg({ orgId: args.applicant.orgId })

  const text = [
    `Hello ${args.guideName},`,
    '',
    `${args.applicant.fullName} has applied to join ${mail.orgLabel} and named you as their guide.`,
    '',
    ...lines,
    '',
    'Approve or reject the application:',
    url,
    '',
    `The link is personal to this application and expires in ${validFor}.`,
    'You can also decide from Approvals after signing in to the portal.',
  ].join('\n')

  const html = brandedEmail(
    `
      <p>Hello ${escapeHtml(args.guideName)},</p>
      <p><strong>${escapeHtml(args.applicant.fullName)}</strong> has applied to join ${escapeHtml(mail.orgLabel)} and named you as their guide.</p>
      <p>${lines.map((line) => escapeHtml(line)).join('<br />')}</p>
      <p>Use the button below to approve or reject the application. The link is personal to this application, expires in ${escapeHtml(validFor)}, and the same decision is available under <strong>Approvals</strong> after you sign in.</p>
    `,
    {
      eyebrow: 'Guide approval needed',
      action: { label: 'Review application', url },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  await queueAndSendEmail({
    to: [{ email: args.guideEmail, name: args.guideName }],
    subject: `[${singleLine(args.applicant.ref)}] Guide approval: ${singleLine(args.applicant.fullName)}`,
    template: 'onboarding-guide-invite',
    entityType: 'onboarding_application',
    entityId: args.applicant.ref,
    orgId: args.applicant.orgId,
    text,
    html,
  })
}

async function sendOfficeNotification(args: {
  applicant: ApplicantSummary
  reason: 'verified' | 'guide_approved'
  guideName?: string
}): Promise<void> {
  const lines = [
    ...applicantLines(args.applicant),
    args.guideName ? `Guide: ${args.guideName}` : null,
    args.reason === 'verified'
      ? 'Email verified by the applicant.'
      : 'The guide approved the application.',
  ].filter((line): line is string => line !== null)

  const text = [
    'An application is ready for office review.',
    '',
    ...lines,
    '',
    `Open the portal: ${env.appUrl}/dashboard`,
  ].join('\n')

  const mail = await actionEmailOrg({ orgId: args.applicant.orgId })

  const html = brandedEmail(
    `
      <p>An application is ready for office review.</p>
      <p>${lines.map((line) => escapeHtml(line)).join('<br />')}</p>
    `,
    {
      eyebrow: 'Office review',
      action: { label: 'Open the portal', url: `${env.appUrl}/dashboard` },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  const recipients = await officeRecipients().catch(() => [])
  if (recipients.length === 0) {
    console.warn(
      '[onboarding] no active office recipients; skipping office notification',
      args.applicant.ref,
    )
    return
  }

  await queueAndSendEmail({
    to: recipients,
    subject: `[${singleLine(args.applicant.ref)}] Ready for office review: ${singleLine(args.applicant.fullName)}`,
    template: 'onboarding-office-review',
    entityType: 'onboarding_application',
    entityId: args.applicant.ref,
    orgId: args.applicant.orgId,
    text,
    html,
  })
}

async function sendApplicantRejectionEmail(args: {
  applicant: ApplicantSummary
  note: string | null
}): Promise<void> {
  const mail = await actionEmailOrg({ orgId: args.applicant.orgId })

  const text = [
    `Hello ${args.applicant.fullName},`,
    '',
    `Your onboarding application ${args.applicant.ref} was not approved by your guide.`,
    args.note ? '' : null,
    args.note ?? null,
    '',
    `Contact ${mail.officeLabel} if you believe this is a mistake or you have a new guide.`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  const html = brandedEmail(
    `
      <p>Hello ${escapeHtml(args.applicant.fullName)},</p>
      <p>Your onboarding application <strong>${escapeHtml(args.applicant.ref)}</strong> was not approved by your guide.</p>
      ${args.note ? `<p>${escapeHtml(args.note)}</p>` : ''}
      <p>Contact ${escapeHtml(mail.officeLabel)} if you believe this is a mistake or you have a new guide.</p>
    `,
    {
      eyebrow: 'Application update',
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  await queueAndSendEmail({
    to: [{ email: args.applicant.instituteEmail, name: args.applicant.fullName }],
    subject: `[${singleLine(args.applicant.ref)}] Application update`,
    template: 'onboarding-decision',
    entityType: 'onboarding_application',
    entityId: args.applicant.ref,
    orgId: args.applicant.orgId,
    text,
    html,
  })
}

function summaryOf(row: {
  ref: string | null
  org_id: string | null
  full_name: string
  role_key: string
  affiliation: string
  institute_email: string
  personal_email: string
  joined_on: string | null
  tenure_end: string | null
}): ApplicantSummary {
  return {
    ref: row.ref ?? 'CQST/APP',
    orgId: row.org_id,
    fullName: row.full_name,
    roleKey: row.role_key,
    affiliation: row.affiliation,
    instituteEmail: row.institute_email,
    personalEmail: row.personal_email,
    joinedOn: row.joined_on,
    tenureEnd: row.tenure_end,
  }
}

/**
 * Release the unverified row that holds this institute email so the unique
 * index admits a new submission (audit 04, H2).
 *
 * Guarded on the status and on the absent verification timestamp: a row that
 * passed verification belongs to a real person and is never released from the
 * public path. The freed row becomes `expired` — the index excludes it, the row
 * and its files stay, and the note explains what happened to the office.
 */
async function releaseAbandonedApplication(
  admin: AdminClient,
  email: string,
): Promise<boolean> {
  const { data: existing } = await admin
    .from('onboarding_applications')
    .select('id, status, email_verified_at')
    .eq('institute_email', email)
    .not('status', 'in', '(withdrawn,rejected,expired)')
    .maybeSingle()

  if (!existing) return false
  if (
    !abandonedReleaseAllowed({
      status: existing.status,
      emailVerifiedAt: existing.email_verified_at,
    })
  ) {
    return false
  }

  const { data: released, error } = await admin
    .from('onboarding_applications')
    .update({ status: 'expired', office_note: ABANDONED_RELEASE_NOTE })
    .eq('id', existing.id)
    .eq('status', 'email_verification')
    .is('email_verified_at', null)
    .select('id')
    .maybeSingle()

  return !error && Boolean(released)
}

// ── 1. Submit ──────────────────────────────────────────────────────────────

export async function submitOnboardingAction(
  formData: FormData,
): Promise<ActionResult<{ ref: string }>> {
  if (await intakeRefuses('submit')) {
    return {
      ok: false,
      message: 'The CQST onboarding form is closed right now. Contact the office.',
    }
  }

  const payload = parsePayload(formData)
  if (!payload) {
    return {
      ok: false,
      message: 'The form could not be read. Reload the page and try again.',
    }
  }

  const parsed = onboardingSchema.safeParse(payload)
  if (!parsed.success) {
    return { ok: false, message: firstIssue(parsed.error) }
  }
  const data = parsed.data
  if (!isPublicOnboardingRole(data.roleKey)) {
    return {
      ok: false,
      message:
        'B.Tech, M.Sc. and intern applications are handled by the CQST office. Contact cqstoffice@iitmandi.ac.in.',
    }
  }
  const faculty = isFacultyRole(data.roleKey)
  let guideRequired = !faculty

  if (!faculty && !data.guideId) {
    // If a professor exists, the guide is still a required approval step. If
    // the centre has no professor account yet, accept the application and let
    // the office assign one after verification instead of dead-ending the form.
    const admin = createAdminClient()
    const { count } = await admin
      .from('user_roles')
      .select('user_id', { count: 'exact', head: true })
      .eq('role_key', 'prof')
    if ((count ?? 0) > 0) {
      return { ok: false, message: 'Choose your CQST guide from the list.' }
    }
    guideRequired = false
  }

  if (data.personalEmail === data.instituteEmail) {
    return {
      ok: false,
      message: 'Use a personal address that is different from your institute address.',
    }
  }

  // The public form uploads files and sends two messages per call. Without a
  // bucket it is a free mail relay and storage filler.
  const address = await clientAddress()
  const [ipAllowed, instituteAllowed, personalAllowed] = await Promise.all([
    enforceRateLimit('onboarding.submit.ip', address, 5, 3600),
    enforceRateLimit(
      'onboarding.submit.institute',
      data.instituteEmail.toLowerCase(),
      3,
      3600,
    ),
    enforceRateLimit(
      'onboarding.submit.personal',
      data.personalEmail.toLowerCase(),
      3,
      3600,
    ),
  ])
  if (!ipAllowed || !instituteAllowed || !personalAllowed) {
    return {
      ok: false,
      message: 'Too many applications were sent from here. Try again later.',
    }
  }

  // Files first: their size and type decide whether the submission is valid at
  // all, and rejecting after the row exists would leave a half-application.
  const photoFile = readFile(formData, 'photo')
  if (!photoFile || photoFile.size === 0) {
    return { ok: false, message: 'Attach a passport-style photograph.' }
  }
  if (photoFile.size > PHOTO_MAX_BYTES) {
    return { ok: false, message: 'The photograph must be 2 MB or smaller.' }
  }

  const idFile = faculty ? null : readFile(formData, 'idCard')
  if (!faculty) {
    if (!idFile || idFile.size === 0) {
      return {
        ok: false,
        message: 'Attach your institute ID card or offer letter.',
      }
    }
    if (idFile.size > ID_MAX_BYTES) {
      return { ok: false, message: 'The ID document must be 10 MB or smaller.' }
    }
  }

  const admin = createAdminClient()
  const applicationId = randomUUID()
  const uploaded: string[] = []
  let persisted = false

  // The selected affiliation must name a seeded org unit. When the org layer is
  // not deployed the submission keeps the column default.
  const orgUnit = await resolveOrgUnit(admin, data.affiliation)
  if (orgUnit.available && !orgUnit.id) {
    return { ok: false, message: 'Choose your organisation from the list.' }
  }

  try {
    // Guides must be current CQST faculty, not just any profile id.
    if (!faculty) {
      if (!data.guideId) {
        if (guideRequired) {
          return { ok: false, message: 'Choose your guide from the list.' }
        }
      } else {
        if (!UUID.test(data.guideId)) {
          return { ok: false, message: 'Choose your guide from the list.' }
        }
        if (!(await isEligibleCqstGuide(admin, data.guideId))) {
          return {
            ok: false,
            message: 'That guide is not an active CQST faculty member.',
          }
        }
        if (data.coGuideId && data.coGuideId === data.guideId) {
          return { ok: false, message: 'The co-guide must be different from the guide.' }
        }
        if (
          data.taGuideId &&
          (data.taGuideId === data.guideId || data.taGuideId === data.coGuideId)
        ) {
          return {
            ok: false,
            message: 'Choose a different TA guide, or leave it as "Same as guide".',
          }
        }
        for (const extraId of [data.coGuideId, data.taGuideId]) {
          if (extraId && !(await isEligibleCqstGuide(admin, extraId))) {
            return {
              ok: false,
              message: 'Each co-guide and TA guide must be an active CQST faculty member.',
            }
          }
        }
      }
    }

    const photoBuffer = Buffer.from(await photoFile.arrayBuffer())
    const photoMime = sniffMime(photoBuffer)
    if (!photoMime || !PHOTO_MIMES.has(photoMime)) {
      return { ok: false, message: 'The photograph must be a JPEG or PNG image.' }
    }

    let idPath: string | null = null
    let idBuffer: Buffer | null = null
    if (idFile) {
      idBuffer = Buffer.from(await idFile.arrayBuffer())
      const idMime = sniffMime(idBuffer)
      if (!idMime || !ID_MIMES.has(idMime)) {
        return {
          ok: false,
          message: 'The ID document must be a PDF, JPEG or PNG file.',
        }
      }
      idPath = `onboarding/${applicationId}/id-${randomUUID()}.${MIME_EXTENSION[idMime] ?? 'bin'}`
    }

    const photoPath = `onboarding/${applicationId}/photo-${randomUUID()}.${MIME_EXTENSION[photoMime] ?? 'bin'}`

    const { error: photoError } = await admin.storage
      .from('documents')
      .upload(photoPath, photoBuffer, { contentType: photoMime, upsert: false })
    if (photoError) {
      return { ok: false, message: 'The photograph could not be uploaded. Try again.' }
    }
    uploaded.push(photoPath)

    if (idPath && idBuffer) {
      const idMime = sniffMime(idBuffer)
      const { error: idError } = await admin.storage
        .from('documents')
        .upload(idPath, idBuffer, {
          contentType: idMime ?? 'application/octet-stream',
          upsert: false,
        })
      if (idError) {
        await removeUploads(admin, uploaded)
        return { ok: false, message: 'The ID document could not be uploaded. Try again.' }
      }
      uploaded.push(idPath)
    }

    const otp = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const otpExpiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString()

    // `ta_guide_id` ships with migration 0034 and `org_id` with 0045; the
    // generated `Database` type has not been refreshed for either, so the extra
    // keys are declared here rather than widening the shared type file.
    const row: TablesInsert<'onboarding_applications'> & {
      ta_guide_id: string | null
      org_id?: string | null
    } = {
      id: applicationId,
      status: 'email_verification',
      ...(orgUnit.id ? { org_id: orgUnit.id } : {}),
      full_name: data.fullName,
      institute_email: data.instituteEmail,
      personal_email: data.personalEmail,
      phone: data.phone,
      role_key: data.roleKey,
      affiliation: data.affiliation,
      affiliation_other:
        data.affiliation === 'other' ? (data.affiliationOther ?? null) : null,
      emergency_name: faculty ? null : (data.emergencyName ?? null),
      emergency_relation: faculty ? null : (data.emergencyRelation ?? null),
      emergency_phone: faculty ? null : (data.emergencyPhone ?? null),
      employee_id: faculty ? (data.employeeId ?? null) : null,
      academic_rank: faculty ? (data.academicRank ?? null) : null,
      group_name: faculty ? (data.groupName ?? null) : null,
      group_code: faculty ? (data.groupCode ?? null) : null,
      research_domains: faculty ? data.researchDomains : [],
      office_location: faculty ? (data.officeLocation ?? null) : null,
      webpage: faculty ? (data.webpage ?? null) : null,
      projects: (faculty
        ? data.projects.map((project) => ({
            code: project.code,
            title: project.title,
            agency: project.agency ?? '',
          }))
        : []) as unknown as Json,
      group_admin: faculty ? data.groupAdmin : false,
      roll_number: faculty ? null : (data.rollNumber ?? null),
      joined_on: faculty ? null : (data.joinedOn ?? null),
      tenure_end: faculty ? null : (data.tenureEnd ?? null),
      guide_id: faculty ? null : (data.guideId ?? null),
      co_guide_id: faculty ? null : (data.coGuideId ?? null),
      ta_guide_id: faculty ? null : (data.taGuideId ?? null),
      group_id: faculty ? null : (data.groupId ?? null),
      project_id: faculty ? null : (data.projectId ?? null),
      funding_source: faculty ? null : (data.fundingSource ?? null),
      date_of_birth: faculty ? null : (data.dateOfBirth ?? null),
      gender: faculty ? null : (data.gender ?? null),
      blood_group: faculty ? null : (data.bloodGroup ?? null),
      current_residence: faculty ? null : (data.currentResidence ?? null),
      prior_institution: faculty ? null : (data.priorInstitution ?? null),
      highest_degree: data.highestDegree ?? null,
      orcid: data.orcid ?? null,
      google_scholar: data.googleScholar ?? null,
      software_other: data.softwareOther ?? null,
      // The public form no longer asks for cluster, lab or NAS access; the
      // portal account is the only request. The remaining columns stay in the
      // schema (and in `tools`) for older applications and provisioning.
      requested_resources: ['portal'],
      linux_username: null,
      ssh_public_key: null,
      compute_tier: null,
      tools: data.tools,
      lab_desk: null,
      photo_path: photoPath,
      id_card_path: idPath,
      safety_accepted: data.safetyAccepted,
      data_policy_accepted: data.dataPolicyAccepted,
      email_otp_hash: sha256Hex(otp),
      email_otp_expires_at: otpExpiresAt,
      email_otp_attempts: 0,
    }

    // The cast only carries the not-yet-generated `ta_guide_id` key; every
    // other field was checked against `TablesInsert` above.
    const insertApplication = () =>
      admin
        .from('onboarding_applications')
        .insert(row as unknown as TablesInsert<'onboarding_applications'>)
        .select('ref, org_id')
        .single()

    let { data: created, error: insertError } = await insertApplication()

    // A dropped tab is not a second person. Release the unverified row that
    // holds the address and retry once; a verified live row keeps it and is
    // reported as a duplicate below.
    if (
      insertError?.code === '23505' &&
      (await releaseAbandonedApplication(admin, data.instituteEmail))
    ) {
      ;({ data: created, error: insertError } = await insertApplication())
    }

    if (insertError || !created?.ref) {
      await removeUploads(admin, uploaded)
      const duplicate = insertError?.code === '23505'
      return {
        ok: false,
        message: duplicate
          ? 'An application with this institute email is already in progress. Contact the CQST office if you need to change it.'
          : 'The application could not be saved. Check the details and try again.',
      }
    }

    const applicant: ApplicantSummary = {
      ref: created.ref,
      orgId: created.org_id ?? orgUnit.id ?? null,
      fullName: data.fullName,
      roleKey: data.roleKey,
      affiliation: data.affiliation,
      instituteEmail: data.instituteEmail,
      personalEmail: data.personalEmail,
      joinedOn: faculty ? null : (data.joinedOn ?? null),
      tenureEnd: faculty ? null : (data.tenureEnd ?? null),
    }

    persisted = true

    // A missing mail provider must not lose the application: the code is queued
    // in `email_outbox` and the applicant can resend from the verify page.
    await sendOtpEmail(applicant, otp).catch(() => {})

    return { ok: true, ref: created.ref }
  } catch (error) {
    // Files are only orphaned while the row does not exist; once the insert
    // succeeded the paths belong to the application and must stay.
    if (!persisted) await removeUploads(admin, uploaded)
    console.error('submitOnboardingAction failed', error)
    return { ok: false, message: 'The application could not be submitted. Try again.' }
  }
}

// ── 2. Verify the institute email ──────────────────────────────────────────

export async function verifyOnboardingEmailAction(
  ref: string,
  otp: string,
): Promise<ActionResult<{ needsGuide: boolean; autoApproved?: boolean }>> {
  // Verify is deliberately not gated on `onboarding.enabled`: closing the form
  // stops new submissions, not the code an applicant already holds (H7).
  const reference = typeof ref === 'string' ? ref.trim() : ''
  const code = typeof otp === 'string' ? otp.trim() : ''
  if (!APP_REF.test(reference)) {
    return { ok: false, message: 'This application reference is not valid.' }
  }
  if (!OTP.test(code)) {
    return { ok: false, message: 'Enter the six-digit code from the email.' }
  }

  // A six-digit code with an unlimited verify endpoint is a one-minute brute
  // force. The per-reference bucket is what a known reference cannot escape;
  // the per-address bucket stops one host spreading guesses over many refs.
  const address = await clientAddress()
  const [ipAllowed, refAllowed] = await Promise.all([
    enforceRateLimit('onboarding.verify.ip', address, 10, 900),
    enforceRateLimit('onboarding.verify.ref', reference, 10, 900),
  ])
  if (!ipAllowed || !refAllowed) {
    return {
      ok: false,
      message: 'Too many verification attempts. Wait a few minutes and try again.',
    }
  }

  const admin = createAdminClient()
  const { data: application } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, org_id, status, role_key, affiliation, full_name, institute_email, personal_email, joined_on, tenure_end, guide_id, email_otp_hash, email_otp_expires_at, email_otp_attempts',
    )
    .eq('ref', reference)
    .maybeSingle()

  if (!application) {
    return { ok: false, message: 'That application reference or code is not valid.' }
  }
  if (application.status !== 'email_verification') {
    // One neutral answer for "unknown", "closed" and "already verified" so the
    // sequential reference numbers cannot be used to map the applicant pool.
    return { ok: false, message: 'That application reference or code is not valid.' }
  }
  if (!application.email_otp_hash || !application.email_otp_expires_at) {
    return { ok: false, message: 'No code is pending. Request a new one.' }
  }
  if (application.email_otp_attempts >= MAX_OTP_ATTEMPTS) {
    return { ok: false, message: 'Too many incorrect codes. Request a new code.' }
  }
  if (Date.parse(application.email_otp_expires_at) <= Date.now()) {
    return { ok: false, message: 'That code has expired. Request a new one.' }
  }
  if (!constantTimeEqual(sha256Hex(code), application.email_otp_hash)) {
    // The counter lives in Postgres, in one statement. Reading it here, adding
    // one and writing it back let N parallel guesses all read `0` and all write
    // `1`, which turned the five-guess budget into ~5 x N (H1). The function is
    // guarded on the hash that was just compared, so a resend in between is
    // never charged to the new code, and it clears the code on the fifth miss.
    const { data: attempts, error: attemptError } = await admin.rpc(
      'register_onboarding_otp_attempt',
      { p_id: application.id, p_hash: application.email_otp_hash },
    )

    if (attemptError) {
      console.error('register_onboarding_otp_attempt failed:', attemptError.message)
      return { ok: false, message: 'That code is not correct. Try again.' }
    }

    return { ok: false, message: otpAttemptMessage(otpAttemptOutcome(attempts)) }
  }

  const faculty = isFacultyRole(application.role_key)
  const guideToken = faculty ? null : randomBytes(24).toString('hex')
  const guideTokenExpiresAt = guideToken ? guideTokenExpiry() : null
  const nextStatus = faculty ? 'office_review' : 'guide_pending'

  const { data: updated, error: updateError } = await admin
    .from('onboarding_applications')
    .update({
      status: nextStatus,
      email_verified_at: new Date().toISOString(),
      email_otp_hash: null,
      email_otp_expires_at: null,
      email_otp_attempts: 0,
      guide_token: guideToken,
      guide_token_expires_at: guideTokenExpiresAt,
    })
    .eq('id', application.id)
    .eq('status', 'email_verification')
    // The code that was compared is still the pending one, and the budget was
    // not spent by a concurrent guess while this one was in flight.
    .eq('email_otp_hash', application.email_otp_hash)
    .lt('email_otp_attempts', MAX_OTP_ATTEMPTS)
    .select('id')
    .maybeSingle()

  if (updateError || !updated) {
    // A concurrent verify already moved the row; treat that as success-shaped
    // but do not send a second guide invitation.
    return {
      ok: false,
      message: 'This application was already verified. Refresh the page.',
    }
  }

  const applicant = summaryOf(application)

  if (faculty) {
    // A self-declared role plus an institute mailbox is not proof of faculty
    // status. The office still checks the roster; the account is created now
    // so the first professor does not depend on an empty guide list and can
    // receive a temporary password immediately.
    const autoApproved = await autoApproveFacultyApplication(application.id)
    if (!autoApproved) {
      await sendOfficeNotification({ applicant, reason: 'verified' }).catch(() => {})
    }
    return { ok: true, needsGuide: false, autoApproved }
  }

  if (!guideToken) {
    await sendOfficeNotification({ applicant, reason: 'verified' }).catch(() => {})
    return { ok: true, needsGuide: false }
  }

  let guideSent = false
  if (application.guide_id) {
    const { data: guide } = await admin
      .from('profiles')
      .select('id, email, full_name')
      .eq('id', application.guide_id)
      .maybeSingle()

    if (guide) {
      // A mail failure must not leave the row in `guide_pending` with a token
      // nobody received (M3). Fall through to office review below instead.
      try {
        await sendGuideInviteEmail({
          applicant,
          guideEmail: guide.email,
          guideName: guide.full_name,
          token: guideToken,
          expiresAt: guideTokenExpiresAt ?? guideTokenExpiry(),
        })
        guideSent = true
      } catch {
        guideSent = false
      }
    }
  }

  if (!guideSent) {
    // No guide profile resolved: route to the office rather than leaving the
    // applicant in a state nothing can advance.
    await admin
      .from('onboarding_applications')
      .update({
        status: 'office_review',
        guide_token: null,
        guide_token_expires_at: null,
      })
      .eq('id', application.id)
      .eq('status', 'guide_pending')
    await sendOfficeNotification({ applicant, reason: 'verified' }).catch(() => {})
    return { ok: true, needsGuide: false }
  }

  await sendOfficeNotification({ applicant, reason: 'verified' }).catch(() => {})
  return { ok: true, needsGuide: true }
}

// ── 3. Resend the code ─────────────────────────────────────────────────────

export async function resendOnboardingOtpAction(
  ref: string,
): Promise<ActionResult<{ ref: string }>> {
  // In flight, not new: a resend must survive the form being closed (H7).
  const reference = typeof ref === 'string' ? ref.trim() : ''
  if (!APP_REF.test(reference)) {
    return { ok: false, message: 'This application reference is not valid.' }
  }

  const address = await clientAddress()
  if (!(await enforceRateLimit('onboarding.resend.ip', address, 10, 3600))) {
    return { ok: false, message: 'Too many resend requests. Try again later.' }
  }

  const admin = createAdminClient()
  const { data: application } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, org_id, status, role_key, affiliation, full_name, institute_email, personal_email, joined_on, tenure_end, email_otp_expires_at',
    )
    .eq('ref', reference)
    .maybeSingle()

  if (!application) {
    return { ok: false, message: 'This application reference is not valid.' }
  }
  if (application.status !== 'email_verification') {
    return {
      ok: false,
      message: 'This application has already moved past email verification.',
    }
  }

  // `email_otp_expires_at` is the issue time + 15 minutes. Subtracting the
  // 14-minute proxy recovers issue time + 1 minute: do not mint a second code
  // before the first has had a fair chance to arrive.
  if (application.email_otp_expires_at) {
    const issuedProxy = Date.parse(application.email_otp_expires_at) - OTP_RESEND_PROXY_MS
    if (Number.isFinite(issuedProxy) && Date.now() < issuedProxy) {
      return {
        ok: false,
        message: 'A code was just sent. Wait a minute before requesting another.',
      }
    }
  }

  const otp = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString()

  const { data: updated, error } = await admin
    .from('onboarding_applications')
    .update({
      email_otp_hash: sha256Hex(otp),
      email_otp_expires_at: expiresAt,
      email_otp_attempts: 0,
    })
    .eq('id', application.id)
    .eq('status', 'email_verification')
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return { ok: false, message: 'A new code could not be issued. Try again.' }
  }

  // A code supersedes every older code for this application. Drop anything
  // still queued or failed so the dispatcher cannot deliver an expired code
  // after the new one.
  await admin
    .from('email_outbox')
    .update({
      status: 'suppressed',
      last_error: 'Superseded by a newer verification code.',
    })
    .eq('template', 'onboarding-otp')
    .eq('to_email', application.institute_email)
    .like('subject', `%${reference}%`)
    .in('status', ['queued', 'failed'])

  await sendOtpEmail(summaryOf(application), otp, { includeReceipt: false }).catch(
    () => {},
  )
  return { ok: true, ref: reference }
}

// ── 4. Guide decision ──────────────────────────────────────────────────────

interface GuideDecisionApplication {
  id: string
  ref: string | null
  org_id: string | null
  status: string
  role_key: string
  affiliation: string
  full_name: string
  institute_email: string
  personal_email: string
  joined_on: string | null
  tenure_end: string | null
  guide_id: string | null
  guide_approved_at: string | null
}

/**
 * One guarded decision, shared by the emailed link and the signed-in queue.
 *
 * The update is still guarded on `status = guide_pending`, so two tabs cannot
 * both decide. Clearing the token here is what retires the mailed link (M7):
 * the public page no longer shows the applicant after a decision, and the
 * office resend action can mint a fresh one.
 */
async function recordGuideDecision(
  application: GuideDecisionApplication,
  decision: 'approve' | 'reject',
  note: string,
  actor: { id: string | null; role: string },
): Promise<ActionResult<{ decision: 'approve' | 'reject' }>> {
  const admin = createAdminClient()
  const nowIso = new Date().toISOString()
  const update =
    decision === 'approve'
      ? {
          status: 'office_review' as const,
          guide_approved_at: nowIso,
          guide_note: note.length > 0 ? note : null,
          guide_token: null,
          guide_token_expires_at: null,
        }
      : {
          status: 'rejected' as const,
          guide_note: note,
          guide_token: null,
          guide_token_expires_at: null,
        }

  const { data: updated, error } = await admin
    .from('onboarding_applications')
    .update(update)
    .eq('id', application.id)
    .eq('status', 'guide_pending')
    .is('guide_approved_at', null)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: 'This application has already been decided or has moved on.',
    }
  }

  const applicant = summaryOf(application)

  if (decision === 'approve') {
    let guideName: string | undefined
    if (application.guide_id) {
      const { data: guide } = await admin
        .from('profiles')
        .select('full_name')
        .eq('id', application.guide_id)
        .maybeSingle()
      guideName = guide?.full_name
    }
    await sendOfficeNotification({
      applicant,
      reason: 'guide_approved',
      guideName,
    }).catch(() => {})
  } else {
    await sendApplicantRejectionEmail({
      applicant,
      note: note.length > 0 ? note : null,
    }).catch(() => {})
  }

  await admin
    .from('audit_log')
    .insert({
      actor_id: actor.id,
      actor_role: actor.role,
      action:
        decision === 'approve' ? 'onboarding.guide.approve' : 'onboarding.guide.reject',
      entity_type: 'onboarding_application',
      entity_id: application.id,
      before: { status: 'guide_pending' },
      after: { decision, ref: application.ref, note: note.length > 0 ? note : null },
    })
    .then(({ error: auditError }) => {
      if (auditError)
        console.error('onboarding.guide decision audit write failed:', auditError.message)
    })

  return { ok: true, decision }
}

export async function decideOnboardingGuideAction(
  token: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<ActionResult<{ decision: 'approve' | 'reject' }>> {
  // The guide's decision is part of an application already in flight. Closing
  // the public form must not invalidate an invitation already sent (H7).
  if (decision !== 'approve' && decision !== 'reject') {
    return { ok: false, message: 'Choose approve or reject.' }
  }

  const value = typeof token === 'string' ? token.trim().toLowerCase() : ''
  if (!GUIDE_TOKEN.test(value)) {
    return { ok: false, message: 'This approval link is not valid.' }
  }

  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 2000) : ''
  if (decision === 'reject' && cleanNote.length < 5) {
    return {
      ok: false,
      message: 'Say briefly why the application is being rejected.',
    }
  }

  const admin = createAdminClient()
  const { data: application } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, org_id, status, role_key, affiliation, full_name, institute_email, personal_email, joined_on, tenure_end, guide_id, guide_approved_at, guide_token_expires_at',
    )
    .eq('guide_token', value)
    .maybeSingle()

  if (!application) {
    return { ok: false, message: 'This approval link is not valid.' }
  }
  if (
    !guideTokenOpen({
      status: application.status,
      guideApprovedAt: application.guide_approved_at,
      expiresAt: application.guide_token_expires_at,
      now: Date.now(),
    })
  ) {
    // One neutral answer for a decided, withdrawn or expired link.
    return { ok: false, message: 'This approval link is no longer active.' }
  }

  const result = await recordGuideDecision(application, decision, cleanNote, {
    id: application.guide_id,
    role: 'prof',
  })
  if (!result.ok) return result

  revalidatePath('/admin/onboarding')
  revalidatePath(`/admin/onboarding/${application.id}`)
  return result
}

const portalGuideDecisionSchema = z.object({
  applicationId: z.uuid('Choose a valid application.'),
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(2000).optional(),
})

/**
 * The signed-in guide's copy of the decision (portal queue on `/approvals`).
 *
 * Email is no longer the only way to move an application: a lost or expired
 * link can be recovered by the guide without the office. Authority is
 * `guide_id = session.id` and a live professor grant, re-checked here rather
 * than trusted from the page.
 */
export async function decideOnboardingGuideInPortalAction(
  input: unknown,
): Promise<ActionResult<{ decision: 'approve' | 'reject' }>> {
  const session = await requirePageAccess('/approvals')
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (!session.roles.includes('prof')) {
    return {
      ok: false,
      message: 'Only a professor may decide an application as its guide.',
    }
  }
  if (!hasRequiredAal(session)) {
    return { ok: false, message: 'Complete two-factor authentication (AAL2) first.' }
  }

  const parsed = portalGuideDecisionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const note = parsed.data.note?.trim() ?? ''
  if (parsed.data.decision === 'reject' && note.length < 5) {
    return { ok: false, message: 'Say briefly why the application is being rejected.' }
  }

  const admin = createAdminClient()
  const { data: application } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, org_id, status, role_key, affiliation, full_name, institute_email, personal_email, joined_on, tenure_end, guide_id, guide_approved_at',
    )
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!application || application.guide_id !== session.id) {
    return { ok: false, message: 'That application is not assigned to you.' }
  }
  if (application.status !== 'guide_pending' || application.guide_approved_at !== null) {
    return { ok: false, message: 'This application has already been decided.' }
  }

  const result = await recordGuideDecision(application, parsed.data.decision, note, {
    id: session.id,
    role: session.primaryRole,
  })
  if (!result.ok) return result

  revalidatePath('/approvals')
  revalidatePath('/admin/onboarding')
  revalidatePath(`/admin/onboarding/${application.id}`)
  return result
}

const resendGuideSchema = z.object({
  applicationId: z.uuid('Choose a valid application.'),
})

/**
 * Re-issue a lost or expired guide invitation (M3).
 *
 * Office/chair only, in an org they manage. The old token stops working the
 * moment the new one is written, so a forwarded copy does not stay live beside
 * the replacement. A mail failure is reported: the office can retry, and the
 * guide can still decide from the portal.
 */
export async function resendGuideInvitationAction(
  input: unknown,
): Promise<ActionResult<{ sentTo: string }>> {
  const session = await requirePageAccess('/admin/onboarding')
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (!canManageOrg(session)) {
    return {
      ok: false,
      message: 'Only the office or the chair may resend a guide invitation.',
    }
  }
  if (!hasRequiredAal(session)) {
    return { ok: false, message: 'Complete two-factor authentication (AAL2) first.' }
  }

  const parsed = resendGuideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const admin = createAdminClient()
  const { data: row } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, status, org_id, role_key, affiliation, full_name, institute_email, personal_email, joined_on, tenure_end, guide_id, guide_approved_at',
    )
    .eq('id', parsed.data.applicationId)
    .maybeSingle()

  if (!row) return { ok: false, message: 'That application could not be found.' }

  const managesOrg =
    session.roles.includes('super_admin') ||
    row.org_id === null ||
    session.orgs.some((org) => org.id === row.org_id && (org.office || org.chair))
  if (!managesOrg) {
    return { ok: false, message: 'That application belongs to another organisation.' }
  }

  if (row.status !== 'guide_pending' || row.guide_approved_at !== null) {
    return { ok: false, message: 'Only an application awaiting its guide can be resent.' }
  }
  if (!row.guide_id) {
    return { ok: false, message: 'This application has no named guide to invite.' }
  }

  const { data: guide } = await admin
    .from('profiles')
    .select('id, email, full_name, status')
    .eq('id', row.guide_id)
    .maybeSingle()

  if (!guide || guide.status !== 'active') {
    return { ok: false, message: 'The named guide no longer has an active account.' }
  }

  const { data: grant } = await admin
    .from('user_roles')
    .select('expires_at')
    .eq('user_id', guide.id)
    .eq('role_key', 'prof')
    .maybeSingle()

  if (
    !grant ||
    (grant.expires_at !== null && Date.parse(grant.expires_at) <= Date.now())
  ) {
    return {
      ok: false,
      message:
        'The named guide no longer holds a live professor role. Ask the applicant to choose another CQST professor.',
    }
  }

  const token = randomBytes(24).toString('hex')
  const expiresAt = guideTokenExpiry()
  const { data: updated, error } = await admin
    .from('onboarding_applications')
    .update({ guide_token: token, guide_token_expires_at: expiresAt })
    .eq('id', row.id)
    .eq('status', 'guide_pending')
    .is('guide_approved_at', null)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: 'The invitation could not be reissued. Reload and try again.',
    }
  }

  // The token has already changed: record that before the best-effort send, so
  // a mail failure cannot hide a reissued invitation.
  await admin
    .from('audit_log')
    .insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action: 'onboarding.guide.resend',
      entity_type: 'onboarding_application',
      entity_id: row.id,
      before: null,
      after: { ref: row.ref, guide_id: guide.id, expires_at: expiresAt },
    })
    .then(({ error: auditError }) => {
      if (auditError)
        console.error('onboarding.guide resend audit write failed:', auditError.message)
    })

  try {
    await sendGuideInviteEmail({
      applicant: summaryOf(row),
      guideEmail: guide.email,
      guideName: guide.full_name,
      token,
      expiresAt,
    })
  } catch {
    return {
      ok: false,
      message:
        'A fresh link was created but the email could not be sent. Try again, or ask the guide to decide from Approvals.',
    }
  }

  revalidatePath('/admin/onboarding')
  revalidatePath(`/admin/onboarding/${row.id}`)
  return { ok: true, sentTo: guide.email }
}
