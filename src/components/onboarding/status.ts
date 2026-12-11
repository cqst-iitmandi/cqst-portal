import type { StampVariant } from '@/components/ui/stamp'
import type { OnboardingStatus } from '@/types/database'

import { ONBOARDING_STATUS_LABELS } from './admin-copy'

/** Tabs on the console. The internal draft/withdrawn states sit under "All". */
export const ONBOARDING_STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'email_verification', label: ONBOARDING_STATUS_LABELS.email_verification },
  { value: 'guide_pending', label: ONBOARDING_STATUS_LABELS.guide_pending },
  { value: 'office_review', label: ONBOARDING_STATUS_LABELS.office_review },
  { value: 'approved', label: ONBOARDING_STATUS_LABELS.approved },
  { value: 'rejected', label: ONBOARDING_STATUS_LABELS.rejected },
] as const

export type OnboardingStatusFilter = (typeof ONBOARDING_STATUS_FILTERS)[number]['value']

export function isOnboardingStatusFilter(
  value: string | undefined,
): value is OnboardingStatusFilter {
  return ONBOARDING_STATUS_FILTERS.some((filter) => filter.value === value)
}

export function onboardingStatusLabel(status: string | null | undefined): string {
  if (!status) return '—'
  return ONBOARDING_STATUS_LABELS[status] ?? status
}

export function onboardingStatusVariant(status: OnboardingStatus): StampVariant {
  if (status === 'approved') return 'approved'
  if (status === 'rejected') return 'rejected'
  if (status === 'office_review') return 'pending'
  if (status === 'guide_pending' || status === 'email_verification') return 'info'
  return 'neutral'
}

export function provisioningVariant(status: string): StampVariant {
  if (status === 'applied') return 'approved'
  if (status === 'failed') return 'rejected'
  if (status === 'scripted' || status === 'pending') return 'pending'
  return 'neutral'
}
