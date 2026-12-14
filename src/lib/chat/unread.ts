/**
 * Unread arithmetic — pure, so the sidebar badge, the nav total and the query
 * layer cannot drift apart.
 *
 * The database is the authority on what is visible (`app.chat_unread_count`
 * uses the same rule). These helpers cover the cases a SQL count cannot
 * express for the caller: a muted channel shows no badge, and a person's own
 * message is never unread to them.
 */

export interface UnreadMessage {
  senderId: string
  createdAt: string
  deletedAt?: string | null
}

export interface UnreadCountOptions {
  selfId: string
  /** `chat_channel_members.last_read_at`; null means "nothing read yet". */
  lastReadAt: string | null
}

/**
 * Messages after `lastReadAt`, excluding the caller and soft-deleted rows.
 *
 * `>` not `>=`: a message written exactly at the read mark was on screen when
 * the person marked the channel read. An unparseable timestamp is skipped
 * rather than counted (a bad clock must not create a permanent badge).
 */
export function countUnreadMessages(
  messages: readonly UnreadMessage[],
  options: UnreadCountOptions,
): number {
  const since = options.lastReadAt ? Date.parse(options.lastReadAt) : Number.NaN
  let count = 0

  for (const message of messages) {
    if (message.senderId === options.selfId) continue
    if (message.deletedAt) continue

    const at = Date.parse(message.createdAt)
    if (!Number.isFinite(at)) continue
    if (Number.isFinite(since) && at <= since) continue
    count += 1
  }

  return count
}

/** A mute's end is inclusive: until `muted_until`, the channel is quiet. */
export function isChannelMuted(
  mutedUntil: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!mutedUntil) return false
  const endsAt = Date.parse(mutedUntil)
  if (!Number.isFinite(endsAt)) return false
  return endsAt > now
}

/** Clamps an untrusted count (a JSON body, a SQL aggregate) to a safe integer. */
export function normaliseUnreadCount(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN

  if (!Number.isFinite(numeric)) return 0
  return Math.max(0, Math.min(9999, Math.trunc(numeric)))
}

/** Badge text: empty at zero, capped so the rail does not grow. */
export function unreadBadgeText(count: number): string {
  const safe = normaliseUnreadCount(count)
  if (safe === 0) return ''
  return safe > 99 ? '99+' : String(safe)
}

export interface UnreadChannelState {
  count: number
  mutedUntil: string | null
}

/**
 * The nav total: every channel's unread messages except the muted ones.
 * Muting hides the badge for that conversation; the records are still there.
 */
export function totalUnread(
  channels: readonly UnreadChannelState[],
  now: number = Date.now(),
): number {
  let total = 0
  for (const channel of channels) {
    if (isChannelMuted(channel.mutedUntil, now)) continue
    total += normaliseUnreadCount(channel.count)
  }
  return normaliseUnreadCount(total)
}
