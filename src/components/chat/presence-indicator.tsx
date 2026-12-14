import { cn } from '@/lib/utils'
import { chatCopy } from './copy'

export interface PresenceIndicatorProps {
  /** Person the dot belongs to. Used for the accessible label, not rendered. */
  name: string
  online: boolean
  /**
   * Show "typing…" beside the dot. The text slot is always laid out, so the
   * indicator does not shift when someone starts or stops typing.
   */
  typing?: boolean
  /** Dot only (for an avatar corner). The label still carries the state. */
  compact?: boolean
  className?: string
}

/**
 * Ephemeral presence dot. Presence is Realtime state, never a stored column
 * (PLAN §2), so this renders whatever the caller's presence channel last saw.
 * The state is on the dot's accessible name, not only its colour.
 */
export function PresenceIndicator({
  name,
  online,
  typing = false,
  compact = false,
  className,
}: PresenceIndicatorProps) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 align-middle', className)}>
      <span
        role="img"
        aria-label={`${name} · ${
          online ? chatCopy.presence.online : chatCopy.presence.offline
        }`}
        className={cn(
          'size-2 shrink-0 rounded-full ring-2 ring-surface',
          online ? 'bg-success' : 'bg-ink-200',
        )}
      />

      {compact ? null : (
        <span
          aria-live="polite"
          className="min-w-[3.5rem] text-[11px] leading-none text-ink-500"
        >
          {typing ? chatCopy.presence.typing : null}
        </span>
      )}
    </span>
  )
}
