'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { startDmAction } from '@/server/actions/chat'
import { chatCopy } from './copy'

/** PLAN §2: a group DM is 3–20 people, i.e. 1–19 others plus the caller. */
export const DM_MAX_OTHERS = 19

export interface DmPerson {
  id: string
  full_name: string
}

export interface DmDialogProps {
  /** Directory rows for the picker. */
  people: readonly DmPerson[]
  /**
   * The signed-in person, excluded from the list. Omit it when the server has
   * already removed the caller from `people`.
   */
  currentUserId?: string
  onClose: () => void
  /**
   * Called with the created — or reused — conversation's channel id. The shell
   * navigates to `/chat?channel=<id>`; the dialog never routes on its own.
   */
  onCreated: (channelId: string) => void
}

/**
 * Start a DM or group DM. The action reuses an exact member set, so opening a
 * conversation that already exists returns its id instead of creating a second
 * one (`startDmAction`, PLAN §4).
 */
export function DmDialog({ people, currentUserId, onClose, onCreated }: DmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) onClose()
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const candidates = useMemo(
    () => people.filter((person) => person.id !== currentUserId),
    [people, currentUserId],
  )

  const namesById = useMemo(
    () => new Map(candidates.map((person) => [person.id, person.full_name])),
    [candidates],
  )

  const needle = query.trim().toLowerCase()
  const visiblePeople = needle
    ? candidates.filter((person) => person.full_name.toLowerCase().includes(needle))
    : candidates

  function toggle(personId: string) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(personId)) {
        next.delete(personId)
      } else if (next.size < DM_MAX_OTHERS) {
        next.add(personId)
      }
      return next
    })
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || selected.size === 0) return

    setBusy(true)
    setError(null)

    try {
      const result = await startDmAction({ userIds: [...selected] })
      if (!result.ok) {
        setError(result.message)
        return
      }
      onCreated(result.channelId)
    } catch {
      // A rejected action (network, expired session) must not leave the dialog
      // looking as if it did nothing.
      setError(chatCopy.errors.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={chatCopy.dialogs.cancel}
        tabIndex={-1}
        onClick={onClose}
        disabled={busy}
        className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dm-dialog-title"
        aria-describedby="dm-dialog-description"
        className="animate-fade relative flex max-h-[85vh] w-full max-w-lg flex-col rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="border-b border-line px-5 py-4">
          <h2 id="dm-dialog-title" className="font-display text-lg leading-snug text-ink">
            {chatCopy.dialogs.dmTitle}
          </h2>
          <p
            id="dm-dialog-description"
            className="mt-1 text-[12px] leading-relaxed text-ink-500"
          >
            {chatCopy.dialogs.dmHint}
          </p>
        </div>

        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 px-5 py-4">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={chatCopy.members.searchPeople}
              aria-label={chatCopy.members.searchPeople}
              autoFocus
              disabled={busy}
            />

            {selected.size > 0 ? (
              <ul
                className="flex flex-wrap gap-1.5"
                aria-label={chatCopy.dialogs.dmPeople}
              >
                {[...selected].map((personId) => {
                  const label = namesById.get(personId) ?? chatCopy.members.member
                  return (
                    <li key={personId}>
                      <span className="inline-flex items-center gap-1 rounded-full border border-line bg-paper py-0.5 pr-1 pl-2 text-[12px] text-ink">
                        {label}
                        <button
                          type="button"
                          onClick={() => toggle(personId)}
                          disabled={busy}
                          aria-label={`${chatCopy.dialogs.removeMember} ${label}`}
                          className="inline-flex size-4 items-center justify-center rounded-full text-ink-400 hover:bg-ink-50 hover:text-ink disabled:opacity-55"
                        >
                          <X aria-hidden="true" className="size-3" />
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
            ) : null}

            <div
              role="group"
              aria-label={chatCopy.dialogs.dmPeople}
              className="max-h-64 overflow-y-auto rounded-xs border border-line bg-paper p-1"
            >
              {visiblePeople.length === 0 ? (
                <p className="px-2 py-3 text-[12px] text-ink-400">
                  {candidates.length === 0
                    ? chatCopy.members.emptyTitle
                    : chatCopy.members.noMatch}
                </p>
              ) : (
                visiblePeople.map((person) => {
                  const isSelected = selected.has(person.id)
                  return (
                    <label
                      key={person.id}
                      className="flex cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-[13px] text-ink hover:bg-surface"
                    >
                      <Checkbox
                        checked={isSelected}
                        disabled={busy || (!isSelected && selected.size >= DM_MAX_OTHERS)}
                        onChange={() => toggle(person.id)}
                      />
                      <span className="truncate">{person.full_name}</span>
                    </label>
                  )
                })
              )}
            </div>

            <p className="text-[11px] text-ink-400" aria-live="polite">
              {chatCopy.channel.memberCount(selected.size)}
            </p>
          </div>

          {error ? (
            <p
              role="alert"
              className="border-t border-danger/30 bg-danger-soft/40 px-5 py-2.5 text-[12px] leading-relaxed text-danger"
            >
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={busy}
            >
              {chatCopy.dialogs.cancel}
            </Button>
            <Button type="submit" size="sm" loading={busy} disabled={selected.size === 0}>
              {chatCopy.dialogs.startConversation}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
