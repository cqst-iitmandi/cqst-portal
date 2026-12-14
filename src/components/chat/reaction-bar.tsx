'use client'

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { SmilePlus } from 'lucide-react'

import { cn } from '@/lib/utils'
import { toggleReactionAction } from '@/server/actions/chat'
import type { ChatReaction } from './types'

/**
 * The reaction set the picker offers. Reactions are stored one row per
 * (message, user, emoji), so the emoji itself is the identity and the label is
 * only spoken by a screen reader.
 */
export interface ReactionOption {
  emoji: string
  name: string
}

export const CHAT_REACTION_OPTIONS: readonly ReactionOption[] = [
  { emoji: '\u{1F44D}', name: 'Thumbs up' },
  { emoji: '\u2705', name: 'Check mark' },
  { emoji: '\u{1F389}', name: 'Celebration' },
  { emoji: '\u{1F440}', name: 'Eyes' },
  { emoji: '\u2764\uFE0F', name: 'Heart' },
]

function reactionName(emoji: string): string {
  return (
    CHAT_REACTION_OPTIONS.find((option) => option.emoji === emoji)?.name ??
    'Reaction'
  )
}

export interface ReactionBarProps {
  messageId: string
  /** Current tallies, already aggregated by the query layer. */
  reactions?: readonly ChatReaction[]
  /** A deleted post cannot be reacted to. */
  readOnly?: boolean
  className?: string
}

interface ReactionOverride {
  delta: number
  mine: boolean
}

interface OptimisticReactions {
  /** The prop identity the overrides were computed against. */
  base: readonly ChatReaction[]
  overrides: Record<string, ReactionOverride>
}

const NO_OVERRIDES: Record<string, ReactionOverride> = {}

/**
 * Reaction chips plus an add-reaction picker.
 *
 * The action revalidates `/chat`, so the source of truth is the refreshed
 * `reactions` prop. Until that arrives a small local override keeps the click
 * instant; it is dropped when the prop changes or when the action fails.
 */
export function ReactionBar({
  messageId,
  reactions = [],
  readOnly = false,
  className,
}: ReactionBarProps) {
  const [pending, startTransition] = useTransition()
  const [busyEmoji, setBusyEmoji] = useState<string | null>(null)
  const [failure, setFailure] = useState<{
    base: readonly ChatReaction[]
    message: string
  } | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // Overrides are tied to the prop snapshot they were computed from, so a
  // revalidated page clears them during render without a reset effect.
  const [optimistic, setOptimistic] = useState<OptimisticReactions>({
    base: reactions,
    overrides: {},
  })

  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const overrides = optimistic.base === reactions ? optimistic.overrides : NO_OVERRIDES
  const failureMessage = failure && failure.base === reactions ? failure.message : null

  useEffect(() => {
    if (!paletteOpen) return

    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setPaletteOpen(false)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setPaletteOpen(false)
      triggerRef.current?.focus()
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [paletteOpen])

  const effective = new Map<string, { count: number; mine: boolean }>()
  for (const reaction of reactions) {
    effective.set(reaction.emoji, { count: reaction.count, mine: reaction.mine })
  }
  for (const [emoji, override] of Object.entries(overrides)) {
    const current = effective.get(emoji) ?? { count: 0, mine: false }
    effective.set(emoji, {
      count: Math.max(0, current.count + override.delta),
      mine: override.mine,
    })
  }

  // Stable order: the picker's set first, anything else the channel has used
  // afterwards.
  const chips = [
    ...CHAT_REACTION_OPTIONS.flatMap((option) => {
      const state = effective.get(option.emoji)
      return state && (state.count > 0 || state.mine)
        ? [{ emoji: option.emoji, ...state }]
        : []
    }),
    ...[...effective.entries()]
      .filter(
        ([emoji, state]) =>
          (state.count > 0 || state.mine) &&
          !CHAT_REACTION_OPTIONS.some((option) => option.emoji === emoji),
      )
      .map(([emoji, state]) => ({ emoji, ...state })),
  ]

  function toggle(emoji: string) {
    if (readOnly || pending) return
    setFailure(null)
    setBusyEmoji(emoji)

    const current = effective.get(emoji) ?? { count: 0, mine: false }
    const nextMine = !current.mine
    setOptimistic({
      base: reactions,
      overrides: {
        ...overrides,
        [emoji]: { delta: nextMine ? 1 : -1, mine: nextMine },
      },
    })
    setPaletteOpen(false)

    startTransition(async () => {
      const result = await toggleReactionAction({ messageId, emoji })
      setBusyEmoji(null)
      if (result.ok) return
      setOptimistic((previous) => {
        const next = { ...previous.overrides }
        delete next[emoji]
        return { base: previous.base, overrides: next }
      })
      setFailure({ base: reactions, message: result.message })
    })
  }

  if (chips.length === 0 && readOnly) return null

  function onPaletteKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    )
    if (items.length === 0) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % items.length
        : (index - 1 + items.length) % items.length
    items[nextIndex]?.focus()
  }

  return (
    <div
      ref={containerRef}
      className={cn('flex flex-wrap items-center gap-1', className)}
    >
      {chips.map(({ emoji, count, mine }) => (
        <button
          key={emoji}
          type="button"
          aria-pressed={mine}
          aria-label={`${reactionName(emoji)}: ${count} ${
            count === 1 ? 'reaction' : 'reactions'
          }. ${mine ? 'Remove your reaction' : 'Add your reaction'}`}
          aria-busy={busyEmoji === emoji || undefined}
          onClick={() => toggle(emoji)}
          disabled={readOnly || pending}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] leading-none transition-colors duration-150',
            mine
              ? 'border-gold bg-gold-50 text-ink-700'
              : 'border-line bg-paper text-ink-500 hover:border-line-strong hover:text-ink',
            readOnly && 'cursor-default',
          )}
        >
          <span aria-hidden="true" className="text-[12px]">
            {emoji}
          </span>
          <span className="tnum">{count}</span>
        </button>
      ))}

      {readOnly ? null : (
        <div className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={paletteOpen}
            aria-label="Add a reaction"
            onClick={() => setPaletteOpen((value) => !value)}
            className="inline-flex size-6 items-center justify-center rounded-full border border-transparent text-ink-300 transition-colors duration-150 hover:border-line hover:bg-paper hover:text-ink-600"
          >
            <SmilePlus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          </button>

          {paletteOpen ? (
            <div
              role="menu"
              aria-label="Choose a reaction"
              onKeyDown={onPaletteKeyDown}
              className="absolute bottom-full left-0 z-30 mb-1 flex items-center gap-0.5 rounded-sm border border-line bg-surface p-1 shadow-lift animate-fade"
            >
              {CHAT_REACTION_OPTIONS.map((option) => (
                <button
                  key={option.emoji}
                  type="button"
                  role="menuitem"
                  aria-label={`React with ${option.name}`}
                  onClick={() => toggle(option.emoji)}
                  className="flex size-7 items-center justify-center rounded-xs text-[15px] transition-colors duration-150 hover:bg-ink-50"
                >
                  <span aria-hidden="true">{option.emoji}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}

      {failureMessage ? (
        <span role="alert" className="text-[11px] text-danger">
          {failureMessage}
        </span>
      ) : null}
    </div>
  )
}
