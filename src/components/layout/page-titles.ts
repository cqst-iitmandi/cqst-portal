/**
 * Route → heading resolution for the topbar.
 *
 * `navLabelForPath` only knows `NAV_SECTIONS`, so every secondary page
 * (notifications, settings, record views, create forms) used to fall back to
 * "Dashboard". These rules mirror each page's `metadata.title` so the browser
 * tab, the topbar and the page heading agree.
 *
 * Kept free of imports: the icon set in `nav-config.ts` is a client-ish ESM
 * dependency and this module is unit tested in a plain Node environment.
 */

export interface PageTitleRule {
  label: string
  /** `[param]` segments match any one segment. */
  segments: readonly string[]
}

const PAGE_TITLES: readonly PageTitleRule[] = [
  { label: 'Notifications', segments: ['notifications'] },
  { label: 'Settings', segments: ['settings'] },
  { label: 'Profile', segments: ['profile'] },
  { label: 'Install the app', segments: ['install'] },
  { label: 'Annual DC/APC report', segments: ['progress'] },
  { label: 'My group', segments: ['group'] },
  { label: 'Submit a claim', segments: ['claims', 'new'] },
  { label: 'Claim', segments: ['claims', '[id]'] },
  { label: 'New leave request', segments: ['leave', 'new'] },
  { label: 'Leave record', segments: ['leave', '[ref]', 'record'] },
  { label: 'Leave request', segments: ['leave', '[ref]'] },
  { label: 'Call a meeting', segments: ['meetings', 'new'] },
  { label: 'Edit meeting', segments: ['meetings', '[id]', 'edit'] },
  { label: 'Meeting', segments: ['meetings', '[id]'] },
  { label: 'Book the hall', segments: ['bookings', 'new'] },
  { label: 'Booking', segments: ['bookings', '[id]'] },
  { label: 'Ticket', segments: ['tickets', '[id]'] },
  { label: 'New calendar entry', segments: ['calendar', 'new'] },
  { label: 'New event', segments: ['calendar', 'new', 'event'] },
  { label: 'Academic calendar', segments: ['calendar', 'academic'] },
  { label: 'Edit event', segments: ['calendar', '[slug]', 'edit'] },
  { label: 'Event', segments: ['calendar', '[slug]'] },
  { label: 'New announcement', segments: ['announcements', 'new'] },
  { label: 'Announcement', segments: ['announcements', '[id]'] },
  { label: 'New project', segments: ['projects', 'new'] },
  { label: 'Project', segments: ['projects', '[code]'] },
  { label: 'Bug report', segments: ['bugs', '[id]'] },
  { label: 'Office request', segments: ['requests', '[id]'] },
  { label: 'Rooms & maintenance', segments: ['admin', 'rooms'] },
  { label: 'Settings', segments: ['admin', 'settings'] },
  { label: 'New account', segments: ['admin', 'users', 'new'] },
  { label: 'Account', segments: ['admin', 'users', '[id]'] },
  { label: 'Research group', segments: ['admin', 'groups', '[id]'] },
  { label: 'Application', segments: ['admin', 'onboarding', '[id]'] },
  { label: 'Committee', segments: ['admin', 'committees', '[scholarId]'] },
  { label: 'Files and backups', segments: ['guide', 'server', 'files'] },
  { label: 'Jupyter notebooks', segments: ['guide', 'server', 'jupyter'] },
  { label: 'GPU and fair use', segments: ['guide', 'server', 'gpu'] },
  { label: 'House rules', segments: ['guide', 'server', 'rules'] },
  { label: 'Server specifications', segments: ['guide', 'server', 'specs'] },
  { label: 'SSH access', segments: ['guide', 'server', 'ssh'] },
  { label: 'Long jobs', segments: ['guide', 'server', 'tmux'] },
  { label: 'Troubleshooting', segments: ['guide', 'server', 'troubleshooting'] },
  { label: 'VS Code Remote-SSH', segments: ['guide', 'server', 'vscode'] },
  { label: 'GUI access (RustDesk)', segments: ['guide', 'server', 'rustdesk'] },
  { label: 'Committee review', segments: ['committee', '[token]'] },
  { label: 'Public event', segments: ['events', '[slug]'] },
  { label: 'Approval chain', segments: ['verify', '[token]'] },
  { label: 'Join', segments: ['join'] },
  { label: 'Guide', segments: ['join', 'guide', '[token]'] },
  { label: 'Verify your email', segments: ['join', 'verify'] },
]

function pathSegments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean)
}

/** True when `rule` describes `parts` (or a prefix of them). */
function ruleMatches(rule: readonly string[], parts: readonly string[]): boolean {
  if (rule.length > parts.length) return false
  return rule.every(
    (segment, index) => segment.startsWith('[') || segment === parts[index],
  )
}

/**
 * The page heading for a route, with the depth of the matched rule so a caller
 * can prefer it over a shallower nav entry (`/claims/new` over `/claims`).
 */
export function pageTitleForPath(
  pathname: string,
): { label: string; depth: number } | undefined {
  const parts = pathSegments(pathname)
  let best: PageTitleRule | undefined

  for (const rule of PAGE_TITLES) {
    if (!ruleMatches(rule.segments, parts)) continue
    if (!best || rule.segments.length > best.segments.length) best = rule
  }

  return best ? { label: best.label, depth: best.segments.length } : undefined
}

/**
 * The single active nav href: the longest href that is the route itself or one
 * of its ancestors. A plain prefix test marked both `/admin` and `/admin/users`
 * as the current page on `/admin/users` (audit 08 §13).
 */
export function activeNavHref(
  pathname: string,
  hrefs: readonly string[],
): string | undefined {
  let match: string | undefined
  let matchDepth = 0

  for (const href of hrefs) {
    if (pathname !== href && !pathname.startsWith(`${href}/`)) continue
    const depth = pathSegments(href).length
    if (
      !match ||
      depth > matchDepth ||
      (depth === matchDepth && href.length > match.length)
    ) {
      match = href
      matchDepth = depth
    }
  }

  return match
}
