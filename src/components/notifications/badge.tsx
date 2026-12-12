import { unreadBadgeText } from '@/lib/notification-policy'

/**
 * The count on the bell. Zero renders nothing, so an empty bell does not claim
 * an unread item; above 99 it prints `99+`.
 */
export function NotificationBellBadge({ count }: { count: number }) {
  const text = unreadBadgeText(count)
  if (!text) return null

  return (
    <span
      aria-hidden="true"
      className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 font-mono text-[10px] leading-none text-paper tnum"
    >
      {text}
    </span>
  )
}
