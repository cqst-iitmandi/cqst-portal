/** User-facing copy for the notification centre. Strings live here, not in JSX. */

export const NOTIFICATIONS_COPY = {
  eyebrow: 'Notification centre',
  title: 'Notifications',
  intro:
    'Everything that needs your attention, newest first. Formal decisions and security alerts are always delivered; routine notices can be batched.',
  emptyTitle: 'Nothing waiting',
  emptyDescription: 'New notifications will appear here.',
  markAllRead: 'Mark all as read',
  markRead: 'Mark as read',
  unread: 'Unread',
  all: 'All',
  openRecord: 'Open',
  preferencesLink: 'Notification preferences',
  saved: 'Notification preferences saved.',
  save: 'Save preferences',
  preferencesTitle: 'Notification channels',
  preferencesHint:
    'In-app notifications are the default for every event. Email is limited to formal records, deadlines and security; routine notices can arrive as a digest. Decisions and security alerts always send.',
  channelInApp: 'In-app',
  channelPush: 'Push',
  channelEmail: 'Email',
  channelDigest: 'Digest',
  locked: 'Always on',
  filterAll: 'All',
  filterUnread: 'Unread',
  loadOlder: 'Load older',
  shown: (count: number, unreadOnly: boolean) =>
    count === 0
      ? 'No notifications match this filter.'
      : `${count} shown${unreadOnly ? ' (unread only)' : ''}`,
  deliveryTitle: 'Mail delivery',
  deliveryHint: 'Last 7 days. Counts only — never an address, subject or body.',
  deliveryQueued: 'Queued',
  deliverySent: 'Sent',
  deliveryFailed: 'Failed',
  deliveryBounced: 'Bounced',
  deliverySuppressed: 'Suppressed',
  categoryUnreadHint: 'Unread only',
  bellLabel: (count: number) =>
    count > 0 ? `Notifications, ${count} unread` : 'Notifications',
} as const
