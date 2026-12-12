import type { StampVariant } from '@/components/ui/stamp'
import type { ProfileStatus, RoleKey } from '@/types/database'

export const PROFILE_STATUS_LABELS: Record<ProfileStatus, string> = {
  active: 'Active',
  on_hold: 'On hold',
  blocked: 'Blocked',
  suspended: 'Suspended',
  alumni: 'Alumni',
}

export const ROLE_SHORT_LABELS: Record<RoleKey, string> = {
  super_admin: 'Super admin',
  chair: 'Chair',
  prof: 'Faculty',
  resources_manager: 'Resources mgr',
  office: 'Office',
  phd: 'PhD',
  iphd: 'iPhD',
  joint_phd: 'Joint PhD',
  mtech: 'M.Tech',
  mtech_coursework: 'M.Tech (CW)',
  btech: 'B.Tech',
  msc: 'M.Sc.',
  postdoc: 'Postdoc',
  project_staff: 'Project staff',
  intern: 'Intern',
}

export function isProfileStatus(value: string | undefined): value is ProfileStatus {
  return (
    value === 'active' ||
    value === 'on_hold' ||
    value === 'blocked' ||
    value === 'suspended' ||
    value === 'alumni'
  )
}

export function profileStatusVariant(status: ProfileStatus): StampVariant {
  if (status === 'active') return 'approved'
  if (status === 'on_hold') return 'pending'
  if (status === 'blocked') return 'rejected'
  if (status === 'suspended') return 'info'
  return 'neutral'
}

export function profileStatusLabel(value: string | null | undefined): string {
  if (!value) return '—'
  return isProfileStatus(value) ? PROFILE_STATUS_LABELS[value] : value
}

export function profileStatusStampVariant(
  value: string | null | undefined,
): StampVariant {
  if (value && isProfileStatus(value)) return profileStatusVariant(value)
  return 'neutral'
}

export function roleStampVariant(role: RoleKey): StampVariant {
  if (role === 'super_admin') return 'pending'
  if (role === 'chair') return 'info'
  if (role === 'prof') return 'info'
  return 'neutral'
}
