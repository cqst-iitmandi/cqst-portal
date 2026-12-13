/** Rows per list page. The page offers "older" when a full page came back. */
export const NOTIFICATION_PAGE_SIZE = 40

/** Keyset-pagination links for `/notifications` (no page numbers, no offsets). */
export function notificationListHref(input: {
  filter?: string | null
  before?: string | null
}): string {
  const params = new URLSearchParams()
  const filter = input.filter?.trim()
  if (filter && filter !== 'all') params.set('filter', filter)
  const before = input.before?.trim()
  if (before) params.set('before', before)

  const query = params.toString()
  return query ? `/notifications?${query}` : '/notifications'
}
