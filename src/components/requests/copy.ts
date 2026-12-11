import type { StampVariant } from '@/components/ui/stamp'
import type { OfficeRequestRow } from '@/types/database'

/**
 * Copy and constants for the office-request ledger.
 *
 * The same labels are used by the member list, the detail page, the office
 * queue and the notification emails, so a status is never spelled two ways.
 */

export type OfficeRequestCategory = OfficeRequestRow['category']
export type OfficeRequestStatus = OfficeRequestRow['status']

/** Statuses the office may record from the decision panel. */
export type OfficeRequestDecision = Extract<
  OfficeRequestStatus,
  'under_review' | 'approved' | 'rejected' | 'fulfilled'
>

export const REQUEST_CATEGORIES = [
  {
    value: 'arrangement',
    label: 'Arrangement',
    hint: 'Furniture, seating, room set-up, an event or a visit.',
  },
  {
    value: 'procurement',
    label: 'Procurement',
    hint: 'Buying equipment, consumables or a service.',
  },
  {
    value: 'maintenance',
    label: 'Maintenance',
    hint: 'Repairs to a room, fixture, air-conditioner or network point.',
  },
  {
    value: 'it',
    label: 'IT & computing',
    hint: 'Accounts, software, storage, printing or lab compute.',
  },
  {
    value: 'other',
    label: 'Other',
    hint: 'Anything the four categories above do not cover.',
  },
] as const satisfies readonly {
  value: OfficeRequestCategory
  label: string
  hint: string
}[]

const CATEGORY_LABELS = new Map(
  REQUEST_CATEGORIES.map((category) => [category.value, category.label]),
)

export function requestCategoryLabel(category: string): string {
  return CATEGORY_LABELS.get(category as OfficeRequestCategory) ?? category
}

export function requestCategoryHint(category: string): string {
  return (
    REQUEST_CATEGORIES.find((entry) => entry.value === category)?.hint ??
    'Describe the category in the description below.'
  )
}

export const REQUEST_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP'] as const

const STATUS_LABELS: Record<OfficeRequestStatus, string> = {
  open: 'Open',
  under_review: 'With the office',
  approved: 'Approved',
  rejected: 'Rejected',
  fulfilled: 'Fulfilled',
  cancelled: 'Cancelled',
}

export function requestStatusLabel(status: string): string {
  return STATUS_LABELS[status as OfficeRequestStatus] ?? status
}

export function requestStatusVariant(status: string): StampVariant {
  if (status === 'approved' || status === 'fulfilled') return 'approved'
  if (status === 'rejected') return 'rejected'
  if (status === 'under_review') return 'info'
  if (status === 'cancelled') return 'neutral'
  return 'pending'
}

/** Statuses that still accept support and a requester cancellation. */
export function requestIsLive(status: string): boolean {
  return status === 'open' || status === 'under_review'
}

// ── Member filters ─────────────────────────────────────────────────────────

/**
 * "Open" means still moving (open or with the office); "Decided" is every
 * closed state. Together they cover all six statuses exactly once.
 */
export const REQUEST_FILTERS = [
  { value: 'open', label: 'Open' },
  { value: 'decided', label: 'Decided' },
  { value: 'all', label: 'All' },
] as const

export type RequestFilter = (typeof REQUEST_FILTERS)[number]['value']

export const OPEN_STATUSES: readonly OfficeRequestStatus[] = ['open', 'under_review']
export const DECIDED_STATUSES: readonly OfficeRequestStatus[] = [
  'approved',
  'rejected',
  'fulfilled',
  'cancelled',
]

export function isRequestFilter(value: string | undefined): value is RequestFilter {
  return REQUEST_FILTERS.some((filter) => filter.value === value)
}

export function matchesRequestFilter(status: string, filter: RequestFilter): boolean {
  if (filter === 'all') return true
  const statuses = filter === 'open' ? OPEN_STATUSES : DECIDED_STATUSES
  return statuses.includes(status as OfficeRequestStatus)
}

// ── Office queue filters ───────────────────────────────────────────────────

export const REQUEST_QUEUE_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'open', label: STATUS_LABELS.open },
  { value: 'under_review', label: STATUS_LABELS.under_review },
  { value: 'approved', label: STATUS_LABELS.approved },
  { value: 'rejected', label: STATUS_LABELS.rejected },
  { value: 'fulfilled', label: STATUS_LABELS.fulfilled },
  { value: 'cancelled', label: STATUS_LABELS.cancelled },
] as const

export type RequestQueueFilter = (typeof REQUEST_QUEUE_FILTERS)[number]['value']

export function isRequestQueueFilter(
  value: string | undefined,
): value is RequestQueueFilter {
  return REQUEST_QUEUE_FILTERS.some((filter) => filter.value === value)
}

// ── Strings ────────────────────────────────────────────────────────────────

export const REQUEST_COPY = {
  eyebrow: 'To the CQST office',
  title: 'Arrangement & procurement requests',
  intro:
    'Ask the office for something the centre can arrange or buy. Every CQST member can record support on a request; the office decides and records the outcome here.',
  supportNote:
    'The office reviews each request. All CQST members may add their support with an optional comment; support is visible to everyone in the centre.',

  list: {
    heading: 'Requests',
    emptyTitle: 'No requests yet',
    emptyDescription:
      'Nothing has been raised in this view. Open a new request above to start one.',
    statusFilter: 'Status',
    supporterOne: 'supporter',
    supporterMany: 'supporters',
  },

  form: {
    title: 'Raise a request',
    hint:
      'Be specific: what is needed, where, and by when. The office will follow up through the portal.',
    titleLabel: 'Title',
    titlePlaceholder: 'Two standing desks for the PhD room',
    categoryLabel: 'Category',
    neededByLabel: 'Needed by',
    neededByHint: 'Optional. The date you need it in place or delivered.',
    costLabel: 'Estimated cost',
    costHint: 'Optional. A rough figure helps the office plan the budget.',
    currencyLabel: 'Currency',
    descriptionLabel: 'What is needed',
    descriptionPlaceholder:
      'Describe the item or arrangement, the location, and anything the office should know.',
    justificationLabel: 'Justification',
    justificationHint:
      'Optional. Why the centre should prioritise this, or which project it serves.',
    justificationPlaceholder: 'How this supports teaching, research or a shared facility',
    submit: 'Send to the office',
    submitting: 'Sending…',
  },

  detail: {
    back: 'All requests',
    raisedBy: 'Raised by',
    neededBy: 'Needed by',
    estimate: 'Estimated cost',
    notNeeded: 'Not specified',
    unknownMember: 'CQST member',
    you: 'you',
    description: 'The request',
    justification: 'Justification',
    supportCount: 'Support',
    supporters: 'Members supporting this request',
    supportersEmpty: 'No member has recorded support yet.',
    supportHeading: 'Record your support',
    supportHint:
      'Support is recorded, not voted on. A short comment helps the office judge priority.',
    commentLabel: 'Comment',
    commentPlaceholder: 'Why this matters to you or your group (optional)',
    support: 'Support this request',
    supporting: 'Recording…',
    supported: 'You support this request.',
    withdraw: 'Withdraw support',
    withdrawing: 'Withdrawing…',
    closedHint: 'This request is closed; support can no longer be recorded.',
    cancelHeading: 'Cancel this request',
    cancelHint:
      'Only the requester can withdraw a request, and only while it is open or with the office.',
    cancel: 'Cancel request',
    cancelling: 'Cancelling…',
    confirmCancel: 'Confirm cancellation',
    keepRequest: 'Keep it open',
  },

  decision: {
    heading: 'Record the office decision',
    hint:
      'Rejecting a request needs a note of at least five characters so the requester knows why.',
    statusLabel: 'Decision',
    noteLabel: 'Office note',
    notePlaceholder: 'What the office found, and why this decision was recorded',
    save: 'Record decision',
    saving: 'Recording…',
    rejectedNoteRequired: 'A rejection needs a note of at least 5 characters.',
  },

  officeNote: {
    heading: 'Office decision',
    decidedBy: 'Recorded by',
    decidedAt: 'Recorded on',
    note: 'Note',
  },

  queue: {
    eyebrow: 'Office queue',
    title: 'Office requests',
    intro:
      'Every arrangement and procurement request raised by CQST members, newest first.',
    back: 'Administration',
    emptyTitle: 'Nothing in this view',
    emptyDescription: 'No request matches the selected status.',
    unknownMember: 'CQST member',
    open: 'Open',
    resultCount: 'requests',
    columns: {
      ref: 'Reference',
      title: 'Request',
      requester: 'Requester',
      category: 'Category',
      neededBy: 'Needed by',
      estimate: 'Estimate',
      support: 'Support',
      status: 'Status',
      raised: 'Raised',
      actions: '',
    },
  },
} as const
