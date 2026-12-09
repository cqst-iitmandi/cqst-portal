const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

/** `10 Dec 2026`, pinned to IST so the server's zone cannot shift the day. */
export function announcementDate(iso: string | null): string {
  if (!iso) return 'Not published'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : DATE.format(date)
}

/** A one-paragraph preview; the body is plain text, so no markup to strip. */
export function excerptOf(body: string, max = 170): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat

  const cut = flat.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const head = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:–-]$/, '')
  return `${head}…`
}
