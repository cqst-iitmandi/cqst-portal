/** Human labels for ticket fields; the database stores the short keys. */
export const TICKET_CATEGORY_LABELS: Record<string, string> = {
  complaint: 'Complaint',
  improvement: 'Improvement',
  maintenance: 'Facility / Maintenance',
  it_support: 'IT / Server / HPC Support',
  arrangement: 'Office arrangement',
  procurement: 'Procurement',
  other: 'Other',
}

export const TICKET_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
}

export const TICKET_QUEUE_LABELS: Record<string, string> = {
  office: 'Office',
  resources_manager: 'Resources manager',
}

export function ticketCategoryLabel(value: string): string {
  return TICKET_CATEGORY_LABELS[value] ?? value
}

export function ticketStatusLabel(value: string): string {
  return TICKET_STATUS_LABELS[value] ?? value
}

export function ticketQueueLabel(value: string | null): string {
  if (!value) return 'Unrouted'
  return TICKET_QUEUE_LABELS[value] ?? value
}
