/**
 * Onboarding taxonomy — the single source of truth shared by the public `/join`
 * form, its server actions and the office approval screens.
 *
 * Everything here is pure data: no React, no database, no environment. The
 * office agent imports these lists so a label is never re-typed (and therefore
 * never drifts) between the application form and the review screen.
 *
 * Role keys mirror `public.roles.key` (0033 adds `iphd`, `joint_phd`,
 * `mtech_coursework` and `intern`); the option order is the order the public
 * form shows, which is faculty first, then the time-boxed positions.
 */

import type { OrgMemberType, RoleKey } from '@/types/database'

export interface OnboardingOption<T extends string = string> {
  value: T
  label: string
}

// ── Roles ──────────────────────────────────────────────────────────────────

/**
 * Options the public `/join` form shows. Course-based students and interns are
 * deliberately absent: they do not apply to the portal. The CQST office records
 * an MTP or internship and creates the account (0049), because without a live
 * assignment the person has no access at all.
 */
export const ONBOARDING_ROLE_OPTIONS = [
  { roleKey: 'prof', label: 'Faculty / Professor' },
  { roleKey: 'postdoc', label: 'Postdoctoral Fellow' },
  { roleKey: 'phd', label: 'PhD Scholar' },
  { roleKey: 'iphd', label: 'Integrated PhD (M.Sc + PhD)' },
  { roleKey: 'joint_phd', label: 'Joint PhD Scholar' },
  { roleKey: 'mtech', label: 'M.Tech (Research)' },
  { roleKey: 'mtech_coursework', label: 'M.Tech (Coursework) / M.Sc. Project' },
  { roleKey: 'project_staff', label: 'JRF / SRF / Project Associate' },
] as const satisfies readonly { roleKey: RoleKey; label: string }[]

/**
 * Roles only the office may create, and only together with the assignment that
 * grants access. They exist in the taxonomy so labels and membership types stay
 * in one place, but `isPublicOnboardingRole()` rejects them on the public form.
 */
export const OFFICE_ONLY_ROLE_OPTIONS = [
  { roleKey: 'btech', label: 'B.Tech Student (MTP)' },
  { roleKey: 'msc', label: 'M.Sc. Student (MTP)' },
  { roleKey: 'intern', label: 'Research Intern / Visiting Student' },
] as const satisfies readonly { roleKey: RoleKey; label: string }[]

const ALL_ROLE_OPTIONS = [
  ...ONBOARDING_ROLE_OPTIONS,
  ...OFFICE_ONLY_ROLE_OPTIONS,
] as const

export type OnboardingRoleKey = (typeof ALL_ROLE_OPTIONS)[number]['roleKey']

/** Roles an office account action may attach an assignment to. */
export const OFFICE_ONLY_ROLE_KEYS = OFFICE_ONLY_ROLE_OPTIONS.map(
  (option) => option.roleKey,
) as readonly OnboardingRoleKey[]

/** Every role this taxonomy knows, public and office-only. */
export const ONBOARDING_ROLE_KEYS = ALL_ROLE_OPTIONS.map(
  (option) => option.roleKey,
) as readonly OnboardingRoleKey[]

/** The roles the public form offers. */
export const PUBLIC_ROLE_KEYS = ONBOARDING_ROLE_OPTIONS.map(
  (option) => option.roleKey,
) as readonly OnboardingRoleKey[]

/** The one role that does not need a guide and has no personal branch. */
export const FACULTY_ROLE: OnboardingRoleKey = 'prof'

export function isOnboardingRole(value: unknown): value is OnboardingRoleKey {
  return (
    typeof value === 'string' &&
    (ONBOARDING_ROLE_KEYS as readonly string[]).includes(value)
  )
}

/** True only for the roles a member of the public may apply for. */
export function isPublicOnboardingRole(value: unknown): value is OnboardingRoleKey {
  return (
    typeof value === 'string' && (PUBLIC_ROLE_KEYS as readonly string[]).includes(value)
  )
}

/** True for the roles that exist only with an MTP/internship assignment. */
export function isOfficeOnlyRole(value: unknown): value is OnboardingRoleKey {
  return (
    typeof value === 'string' &&
    (OFFICE_ONLY_ROLE_KEYS as readonly string[]).includes(value)
  )
}

export function isFacultyRole(role: string): boolean {
  return role === FACULTY_ROLE
}

/**
 * Only faculty skip the guide step. Scholars, postdocs, project staff and
 * interns are all attached to a CQST faculty member who vouches for them.
 */
export function requiresGuide(role: string): boolean {
  return isOnboardingRole(role) && !isFacultyRole(role)
}

/**
 * Roles whose record carries an ORCID iD and a Google Scholar profile: faculty
 * and the two research-staff roles. Students are identified by their roll
 * number instead.
 */
export const RESEARCHER_ROLE_VALUES: readonly OnboardingRoleKey[] = [
  'prof',
  'postdoc',
  'project_staff',
]

export function hasResearcherProfile(role: string): boolean {
  return (RESEARCHER_ROLE_VALUES as readonly string[]).includes(role)
}

/** Canonical `profiles.department` value for the centre, kept in sync everywhere. */
export const CQST_DEPARTMENT = 'CQST — Centre for Quantum Science and Technologies'

export function roleLabel(role: string): string {
  return ALL_ROLE_OPTIONS.find((option) => option.roleKey === role)?.label ?? role
}

// ── Affiliation ────────────────────────────────────────────────────────────

/**
 * The organisation list is data, not an enum: `public.org_units` is the
 * authority (`0045_multi_org.sql`) and only CQST is seeded. The public form
 * cannot read the database while it renders, so this constant mirrors that one
 * seed. It creates no org row and no mailbox; adding a school/centre later is
 * an `org_units` row, not a code change here.
 */
export const ONBOARDING_ORG_UNITS = [
  {
    code: 'CQST',
    name: 'Centre for Quantum Science and Technologies',
    kind: 'centre',
  },
] as const

/** The unit every existing record belongs to until a second one is seeded. */
export const DEFAULT_ORG_CODE = 'CQST'

/** Mirrors `org_units_code_shape`; the stored affiliation is lower-cased. */
export const AFFILIATION_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,23}$/

/** Free-text answer used by older records; not an org unit and not offered now. */
export const OTHER_AFFILIATION = 'other'

export interface AffiliationOption extends OnboardingOption {
  /** Canonical `org_units.code`, preserved for storage and lookups. */
  orgCode: string
}

/**
 * Options the public form offers. CQST only: no other school or centre is
 * seeded, and this portal does not invent one.
 */
export const AFFILIATIONS: readonly AffiliationOption[] = ONBOARDING_ORG_UNITS.map(
  (unit) => ({
    value: unit.code.toLowerCase(),
    // Keep the operational name consistent with the portal chrome: CQST.
    label: unit.code,
    orgCode: unit.code,
  }),
)

/** Stored values the form offers today. */
export const AFFILIATION_VALUES: readonly string[] = AFFILIATIONS.map(
  (option) => option.value,
)

/** Kept as an alias so existing state types do not pin a five-value union. */
export type OnboardingAffiliation = string

/** The stored form: lower-case, trimmed unit code. */
export function normaliseAffiliation(value: string): string {
  return value.trim().toLowerCase()
}

/** Shape check only; the server still resolves the code against `org_units`. */
export function isAffiliationCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    AFFILIATION_CODE_PATTERN.test(normaliseAffiliation(value))
  )
}

/** True when a stored affiliation names the default (CQST) unit. */
export function isDefaultOrgAffiliation(value: string | null | undefined): boolean {
  return (
    typeof value === 'string' &&
    normaliseAffiliation(value) === DEFAULT_ORG_CODE.toLowerCase()
  )
}

/**
 * Display label for a stored code. A code this portal no longer offers is shown
 * as the code itself — an honest answer rather than a school name it does not
 * stand for.
 */
export function affiliationLabel(value: string): string {
  const normalised = normaliseAffiliation(value)
  const match = AFFILIATIONS.find((item) => item.value === normalised)
  if (match) return match.label
  if (normalised === OTHER_AFFILIATION) return 'Other'
  return value.trim().toUpperCase()
}

/**
 * Membership type an approved application creates. The org tables use a tighter
 * vocabulary than the portal roles, so one mapping lives here.
 */
export function orgMemberTypeForRole(role: string): OrgMemberType {
  if (role === 'prof' || role === 'chair') return 'faculty'
  if (role === 'office' || role === 'resources_manager') return 'staff'
  if (role === 'project_staff') return 'project_staff'
  if (role === 'intern') return 'intern'
  return 'scholar'
}

// ── Project membership ─────────────────────────────────────────────────────

/** Mirrors the `project_members_role` check in `0001_schema.sql`. */
export type ProjectMemberRole = 'jrf' | 'srf' | 'ra' | 'staff'

/**
 * The `project_members.member_role` an approval writes.
 *
 * A project-funded appointment is not generic staff: a JRF/SRF/RA must show up
 * in every view and policy that keys on those roles (audit 04 M10). The public
 * form records `project_staff` plus a funding source; a free-text academic rank
 * is used when an older application happens to carry one. Only an unknown
 * project-staff appointment falls back to `staff`, which is what the column's
 * default already means.
 */
export function projectMemberRoleForApplication(input: {
  roleKey: string
  fundingSource?: string | null
  academicRank?: string | null
}): ProjectMemberRole {
  if (input.roleKey !== 'project_staff') return 'staff'

  const rank = (input.academicRank ?? '').trim().toLowerCase()
  if (rank.includes('srf') || rank.includes('senior research')) return 'srf'
  if (rank.includes('jrf') || rank.includes('junior research')) return 'jrf'
  if (rank.includes('ra') || rank.includes('research associate')) return 'ra'

  if (input.fundingSource === 'project_jrf_srf') return 'jrf'
  if (input.fundingSource === 'institute_project_staff') return 'ra'
  return 'staff'
}

// ── Faculty branch ─────────────────────────────────────────────────────────

export const ACADEMIC_RANKS = [
  { value: 'professor', label: 'Professor' },
  { value: 'associate_professor', label: 'Associate Professor' },
  { value: 'assistant_professor', label: 'Assistant Professor' },
  { value: 'visiting_faculty', label: 'Visiting Faculty' },
  { value: 'adjunct_faculty', label: 'Adjunct Faculty' },
  { value: 'emeritus', label: 'Emeritus Professor' },
  { value: 'other', label: 'Other' },
] as const satisfies readonly OnboardingOption[]

export type AcademicRank = (typeof ACADEMIC_RANKS)[number]['value']

export const RESEARCH_DOMAINS = [
  { value: 'quantum_computing', label: 'Quantum computing' },
  { value: 'quantum_communication', label: 'Quantum communication & cryptography' },
  { value: 'quantum_sensing', label: 'Quantum sensing & metrology' },
  { value: 'quantum_materials', label: 'Quantum materials' },
  { value: 'quantum_information', label: 'Quantum information theory' },
  { value: 'photonics', label: 'Photonics & integrated optics' },
  { value: 'cold_atoms', label: 'Cold atoms & trapped ions' },
  { value: 'superconducting_qubits', label: 'Superconducting qubits' },
  { value: 'quantum_algorithms', label: 'Quantum algorithms & simulation' },
  { value: 'quantum_error_correction', label: 'Quantum error correction' },
  { value: 'cryogenics', label: 'Cryogenics & instrumentation' },
  { value: 'other', label: 'Other' },
] as const satisfies readonly OnboardingOption[]

export type ResearchDomain = (typeof RESEARCH_DOMAINS)[number]['value']

// ── Scholar branch ─────────────────────────────────────────────────────────

export const FUNDING_SOURCES = [
  { value: 'institute_fellowship', label: 'Institute fellowship (IIT Mandi)' },
  { value: 'project_jrf_srf', label: 'Project JRF / SRF' },
  { value: 'external_fellowship', label: 'External fellowship (CSIR / UGC / DBT / DST)' },
  { value: 'institute_project_staff', label: 'Institute project staff' },
  { value: 'self_funded', label: 'Self-funded' },
  { value: 'sponsored', label: 'Sponsored by an external organisation' },
  { value: 'other', label: 'Other' },
] as const satisfies readonly OnboardingOption[]

export type FundingSource = (typeof FUNDING_SOURCES)[number]['value']

export const GENDER_VALUES = [
  'male',
  'female',
  'non_binary',
  'prefer_not_to_say',
] as const

export type OnboardingGender = (typeof GENDER_VALUES)[number]

export const GENDERS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
] as const satisfies readonly OnboardingOption<OnboardingGender>[]

export const BLOOD_GROUPS = [
  { value: 'A+', label: 'A+' },
  { value: 'A-', label: 'A−' },
  { value: 'B+', label: 'B+' },
  { value: 'B-', label: 'B−' },
  { value: 'AB+', label: 'AB+' },
  { value: 'AB-', label: 'AB−' },
  { value: 'O+', label: 'O+' },
  { value: 'O-', label: 'O−' },
  { value: 'unknown', label: 'Unknown / prefer not to say' },
] as const satisfies readonly OnboardingOption[]

export type BloodGroup = (typeof BLOOD_GROUPS)[number]['value']

// ── Academic record ────────────────────────────────────────────────────────

/**
 * Highest completed degree. Stored as the label itself: the column is free
 * text, and the office reads it back verbatim on every screen.
 */
export const HIGHEST_DEGREES = [
  'B.Tech / B.E.',
  'B.Sc.',
  'M.Sc.',
  'M.Tech',
  'Integrated M.Sc.-PhD',
  'PhD',
  'Postdoctoral',
  'Other',
] as const

export type HighestDegree = (typeof HIGHEST_DEGREES)[number]

/** 0000-0000-0000-0000 — four groups of four, the last character may be X. */
export const ORCID_PATTERN = /^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$/

// ── Server / compute access ────────────────────────────────────────────────

export const COMPUTE_TIER_VALUES = ['cpu', 'gpu', 'high_memory'] as const

export type ComputeTier = (typeof COMPUTE_TIER_VALUES)[number]

export const COMPUTE_TIERS = [
  { value: 'cpu', label: 'CPU nodes — notebooks, builds and small jobs' },
  { value: 'gpu', label: 'GPU node — simulation and machine learning' },
  { value: 'high_memory', label: 'High-memory node — large state-vector work' },
] as const satisfies readonly OnboardingOption<ComputeTier>[]

export const TOOLS = [
  { value: 'python', label: 'Python' },
  { value: 'qiskit', label: 'Qiskit' },
  { value: 'cirq', label: 'Cirq' },
  { value: 'pennylane', label: 'PennyLane' },
  { value: 'qiskit_aer', label: 'Qiskit Aer / simulator backends' },
  { value: 'julia', label: 'Julia' },
  { value: 'matlab', label: 'MATLAB' },
  { value: 'cpp', label: 'C / C++' },
  { value: 'rust', label: 'Rust' },
  { value: 'cuda', label: 'CUDA / GPU programming' },
  { value: 'pytorch', label: 'PyTorch' },
  { value: 'tensorflow', label: 'TensorFlow' },
  { value: 'jupyter', label: 'Jupyter' },
  { value: 'latex', label: 'LaTeX' },
  { value: 'git', label: 'Git' },
  { value: 'docker', label: 'Docker' },
  { value: 'singularity', label: 'Singularity / Apptainer' },
  { value: 'lumerical', label: 'Lumerical / FDTD' },
  { value: 'comsol', label: 'COMSOL' },
  { value: 'other', label: 'Other' },
] as const satisfies readonly OnboardingOption[]

export type OnboardingTool = (typeof TOOLS)[number]['value']

/**
 * The stored vocabulary. Only `portal` is offered by the public form now; the
 * other three remain valid values because older applications and provisioning
 * records still hold them.
 */
export const REQUESTED_RESOURCE_VALUES = ['portal', 'compute', 'lab', 'nas'] as const

export type RequestedResource = (typeof REQUESTED_RESOURCE_VALUES)[number]

export const REQUESTED_RESOURCES = [
  { value: 'portal', label: 'CQST Internal Web Portal' },
] as const satisfies readonly OnboardingOption<RequestedResource>[]

/** Labels for access the form no longer asks for, so older rows still read well. */
export const LEGACY_REQUESTED_RESOURCES = [
  { value: 'compute', label: 'Computing cluster account' },
  { value: 'lab', label: 'Laboratory access and desk' },
  { value: 'nas', label: 'Shared NAS storage' },
] as const satisfies readonly OnboardingOption<RequestedResource>[]

/** Requests that need a Linux account, and therefore a username and optional key. */
export const LINUX_RESOURCE_VALUES: readonly RequestedResource[] = ['compute', 'nas']

export function needsLinuxAccount(resources: readonly string[]): boolean {
  return LINUX_RESOURCE_VALUES.some((value) => resources.includes(value))
}

export const LINUX_USERNAME_PATTERN = /^[a-z][a-z0-9_-]{2,15}$/

/** Loose shape check for an OpenSSH public key; the server still stores it as text. */
export const SSH_PUBLIC_KEY_PATTERN =
  /^(ssh-(rsa|ed25519)|ecdsa-sha2-nistp(256|384|521))\s+AAAA[A-Za-z0-9+/=]+/
