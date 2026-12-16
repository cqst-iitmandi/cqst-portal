import type { StampVariant } from '@/components/ui/stamp'
import type { ProfileStatus } from '@/types/database'
import { GENDER_LABELS, type Gender } from './options'

/** User-facing strings for the account module (/profile and /settings). */

export const PROFILE_COPY = {
  eyebrow: 'Account',
  title: 'Your profile',
  intro:
    'Your name appears on every record you sign. Keep it accurate, and store payment details here rather than in email.',

  identityTitle: 'Identity',
  identityHint: 'Held by the office. Contact them to correct these entries.',
  email: 'Email',
  roll: 'Roll number',
  programme: 'Programme',
  department: 'Department',
  joinedOn: 'Joined',
  funding: 'Funding',
  notRecorded: 'Not recorded',

  personalTitle: 'Personal details',
  personalHint: 'Used for records and, in an emergency, by the office.',
  fullName: 'Full name',
  displayName: 'Display name',
  displayNameHint: 'Optional. Shown in listings instead of your full name.',
  roleTitle: 'Title',
  roleTitleHint: 'Your post, for example “Assistant Professor”.',
  gender: 'Gender',
  genderUnstated: 'Not stated',
  bloodGroup: 'Blood group',
  bloodGroupUnstated: 'Not stated',
  dateOfBirth: 'Date of birth',
  phone: 'Mobile number',
  phoneHint: 'The 10-digit mobile number, digits only.',
  address: 'Postal address',
  emergencyContact: 'Emergency contact',
  emergencyContactHint: 'Name and phone number of the person to call.',

  paymentTitle: 'Payment details',
  paymentHint:
    'Stored encrypted. Only the last four characters are ever shown again; enter a new value to replace it.',
  bankName: 'Bank name',
  bankAccount: 'Account number',
  bankIfsc: 'IFSC',
  bankAccountPlaceholder: 'Enter a new account number',
  bankIfscPlaceholder: 'Enter a new IFSC',
  bankNamePlaceholder: 'Enter the bank name',
  bankOnFile: 'On file',
  bankNotOnFile: 'Not on file',
  bankReplaceHint: 'Leave blank to keep the stored value.',
  clearPayment: 'Remove the stored payment details',
  clearPaymentHint:
    'Use this when the account is closed. The values are erased, not archived in plain text.',

  save: 'Save changes',
  saving: 'Saving…',
  saved: 'Profile updated.',
  auditNote: 'Every change is written to the audit log.',
  settingsLink: 'Settings',

  guidesTitle: 'Guides & group',
  guidesHint: 'Assigned by the office. A guide who has not yet accepted is marked pending.',
  group: 'Research group',
  groupNone: 'You have not been placed in a group yet.',
  noGuides: 'No guide has been assigned yet.',
  primaryGuide: 'Primary guide',
  coGuide: 'Co-guide',
  since: 'Since',
  until: 'until',
  status: 'Status',
  rolesTitle: 'Roles held',
  rolesHint: 'Granted by the office. A role with an expiry lapses automatically.',
} as const

export const SETTINGS_COPY = {
  eyebrow: 'Account',
  title: 'Settings',
  intro: 'Your photo, security, notifications and sessions. Personal details live on your profile.',
  profileLink: 'Edit personal details',

  securityTitle: 'Account & security',
  email: 'Email',
  role: 'Portal role',
  org: 'Organisation',
  orgNone: 'No organisation',
  seat: 'Office & chair seats',
  seatHint:
    'A live seat carries authority in that organisation, whether or not the portal role grants it.',
  seatOffice: 'Office',
  seatChair: 'Chair',
  seatHeld: 'Held',
  seatNotHeld: 'Not held',
  password: 'Password',
  passwordHint: 'Sent as a single-use recovery link to your address.',
  changePassword: 'Change password',
  mfa: 'Two-factor authentication',
  mfaOn: 'Enrolled',
  mfaOff: 'Not enrolled',
  mfaRequired: 'Required',
  mfaRequiredHint:
    'Required for staff, and for anyone holding an office or chair seat. Set up an authenticator to continue.',
  mfaLink: 'Manage two-factor',

  photoTitle: 'Profile photo',
  photoHint:
    'Shown on your profile card, in the directory and in the top bar. Your initials are used when no photo is set.',
  photoFormat: 'JPEG or PNG, at most 2 MB. Larger photos are resized automatically.',
  photoChoose: 'Choose photo',
  photoUpload: 'Upload photo',
  photoUploading: 'Uploading…',
  photoRemove: 'Remove photo',
  photoRemoving: 'Removing…',
  photoSaved: 'Profile photo updated.',
  photoRemoved: 'Profile photo removed.',
  photoReadOnly: 'Photos are read-only while your account is not active.',

  notificationsTitle: 'Notifications',
  notificationsHint:
    'Email digests are separate from live notifications. Preferences are saved against your account.',  daily: 'Daily digest',
  dailyHint: 'One summary each working morning.',
  weekly: 'Weekly digest',
  weeklyHint: 'A summary every Monday with the week ahead.',
  categories: 'Include',
  saveNotifications: 'Save preferences',
  notificationsSaved: 'Notification preferences saved.',

  sessionsTitle: 'Sessions',
  sessionsHint:
    'Signing out everywhere revokes every browser and device, including this one. Use it if a device was lost or shared.',
  signOutEverywhere: 'Sign out everywhere',
  signOutNote: 'You will be returned to the sign-in screen.',
} as const

const STATUS_LABELS: Record<ProfileStatus, string> = {
  active: 'Active',
  on_hold: 'On hold',
  blocked: 'Blocked',
  suspended: 'Suspended',
  alumni: 'Alumni',
}

export function profileStatusLabel(status: ProfileStatus): string {
  return STATUS_LABELS[status]
}

export function profileStatusVariant(status: ProfileStatus): StampVariant {
  if (status === 'active') return 'approved'
  if (status === 'blocked' || status === 'suspended') return 'rejected'
  if (status === 'on_hold') return 'pending'
  return 'neutral'
}

export type AdvisorStatus = 'pending' | 'accepted' | 'declined'

export function advisorStatusLabel(status: AdvisorStatus): string {
  if (status === 'accepted') return 'Accepted'
  if (status === 'declined') return 'Declined'
  return 'Pending'
}

export function advisorStatusVariant(status: AdvisorStatus): StampVariant {
  if (status === 'accepted') return 'approved'
  if (status === 'declined') return 'rejected'
  return 'pending'
}

export function genderLabel(value: Gender | null): string | null {
  return value ? GENDER_LABELS[value] : null
}

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** `2024-08-01` -> `1 August 2024`. Dates are stored date-only, never zoned. */
export function formatProfileDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? iso : DATE.format(date)
}
