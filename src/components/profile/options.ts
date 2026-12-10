/**
 * Values shared by the profile form, the settings form and the server schemas.
 *
 * The form, the Zod schema and the database check constraint (migration 0017)
 * must agree, so the list lives in one place and is imported by both sides.
 */

export const GENDERS = ['female', 'male', 'other', 'prefer_not_to_say'] as const

export type Gender = (typeof GENDERS)[number]

export const GENDER_LABELS: Record<Gender, string> = {
  female: 'Female',
  male: 'Male',
  other: 'Other',
  prefer_not_to_say: 'Prefer not to say',
}

export const BLOOD_GROUPS = [
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
] as const

export type BloodGroup = (typeof BLOOD_GROUPS)[number]

export interface NotificationCategory {
  key: NotificationCategoryKey
  label: string
  hint: string
}

export type NotificationCategoryKey = 'leave' | 'claims' | 'events' | 'announcements'

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  {
    key: 'leave',
    label: 'Leave & approvals',
    hint: 'Applications, decisions, returns and cancellations.',
  },
  {
    key: 'claims',
    label: 'Bills & reimbursements',
    hint: 'Submission received, verified, approved or paid.',
  },
  {
    key: 'events',
    label: 'Events & meetings',
    hint: 'Invitations, agenda changes and reminders.',
  },
  {
    key: 'announcements',
    label: 'Announcements',
    hint: 'Notices published by the CQST office.',
  },
]

export type NotificationCategories = Record<NotificationCategoryKey, boolean>

export const DEFAULT_NOTIFICATION_CATEGORIES: NotificationCategories = {
  leave: true,
  claims: true,
  events: true,
  announcements: true,
}
