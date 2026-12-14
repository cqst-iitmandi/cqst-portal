'use client'

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { createChannelAction } from '@/server/actions/chat'
import { chatCopy } from './copy'
import type { ChatPerson } from './types'

export interface CreateChannelDialogProps {
  teamId: string
  /** Shown in the explanatory copy; the action trusts only `teamId`. */
  teamName: string
  /**
   * People who may be added: the team's members, not the whole organisation.
   * `createChannelAction` rejects anyone outside the team.
   */
  people: readonly ChatPerson[]
  onClose: () => void
  /** Called once the channel exists, before navigation. */
  onCreated?: (channelId: string) => void
}

export type CreateChannelKind = 'standard' | 'private'

const NAME_MIN = 2
const NAME_MAX = 120
const TOPIC_MAX = 500
const MAX_MEMBERS = 50
const MAX_VISIBLE_PEOPLE = 100

/**
 * Create a channel inside a team. A standard channel follows team membership;
 * a private one is visible only to the people named here (default: nobody but
 * the creator).
 *
 * Render this only while open: unmounting runs the focus trap's cleanup and
 * returns focus to the button that opened the dialog.
 */
export function CreateChannelDialog({
  teamId,
  teamName,
  people,
  onClose,
  onCreated,
}: CreateChannelDialogProps) {
  const router = useRouter()
  const titleId = useId()
  const descriptionId = useId()
  const nameId = useId()
  const topicId = useId()
  const searchId = useId()
  const kindName = useId()

  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [kind, setKind] = useState<CreateChannelKind>('standard')
  const [memberQuery, setMemberQuery] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [topicError, setTopicError] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !pending) onClose()
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [onClose, pending])

  const needle = memberQuery.trim().toLowerCase()
  const visiblePeople = (
    needle
      ? people.filter((person) => person.fullName.toLowerCase().includes(needle))
      : people
  ).slice(0, MAX_VISIBLE_PEOPLE)

  const selectedPeople = people.filter((person) => selected.has(person.id))

  function toggleMember(id: string) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) {
        next.delete(id)
      } else if (next.size < MAX_MEMBERS) {
        next.add(id)
      }
      return next
    })
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return

    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      setFieldError(chatCopy.dialogs.requiredName)
      return
    }
    if (trimmedName.length < NAME_MIN) {
      setFieldError('Use at least 2 characters for the name.')
      return
    }
    if (trimmedName.length > NAME_MAX) {
      setFieldError('Keep the name to 120 characters or fewer.')
      return
    }
    if (topic.trim().length > TOPIC_MAX) {
      setTopicError('Keep the topic to 500 characters or fewer.')
      return
    }

    setFieldError(null)
    setTopicError(null)
    setServerError(null)

    const payload = {
      teamId,
      name: trimmedName,
      topic: topic.trim() || undefined,
      kind,
      // A standard channel has no member list of its own: the team decides.
      memberIds: kind === 'private' ? [...selected] : [],
    }

    startTransition(async () => {
      try {
        const result = await createChannelAction(payload)
        if (!result.ok) {
          setServerError(result.message)
          return
        }
        onCreated?.(result.channelId)
        onClose()
        router.push(`/chat?channel=${result.channelId}`)
      } catch {
        setServerError(chatCopy.errors.failed)
      }
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={pending ? undefined : onClose}
        className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="animate-fade relative flex max-h-[min(90dvh,44rem)] w-full max-w-xl flex-col overflow-hidden rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-display text-lg leading-snug text-ink">
              {chatCopy.dialogs.createChannelTitle}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 text-[12px] leading-relaxed text-ink-500"
            >
              In <span className="font-medium text-ink-600">{teamName}</span>. You choose
              who can read it.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={pending}
            onClick={onClose}
            className="flex size-8 shrink-0 items-center justify-center rounded-xs text-ink-400 hover:bg-ink-50 hover:text-ink disabled:opacity-55"
          >
            <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <fieldset disabled={pending} className="m-0 min-w-0 space-y-4 border-0 p-0">
              <Field
                id={nameId}
                label={chatCopy.dialogs.channelName}
                hint="2–120 characters."
                error={fieldError ?? undefined}
                required
              >
                <Input
                  id={nameId}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value)
                    if (fieldError) setFieldError(null)
                  }}
                  maxLength={NAME_MAX}
                  invalid={fieldError !== null}
                  placeholder={chatCopy.dialogs.channelNamePlaceholder}
                  autoFocus
                />
              </Field>

              <Field
                id={topicId}
                label={chatCopy.dialogs.channelTopic}
                hint={`One line. ${topic.trim().length}/${TOPIC_MAX} characters.`}
                error={topicError ?? undefined}
              >
                <Input
                  id={topicId}
                  value={topic}
                  onChange={(event) => {
                    setTopic(event.target.value)
                    if (topicError) setTopicError(null)
                  }}
                  maxLength={TOPIC_MAX}
                  invalid={topicError !== null}
                  placeholder="What this channel is about"
                />
              </Field>

              <fieldset className="m-0 min-w-0 border-0 p-0">
                <legend className="mb-1.5 text-[13px] font-medium text-ink">
                  {chatCopy.dialogs.channelVisibility}
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="flex cursor-pointer items-start gap-2 rounded-xs border border-line bg-paper px-3 py-2.5 text-[13px] hover:border-line-strong">
                    <input
                      type="radio"
                      name={kindName}
                      value="standard"
                      checked={kind === 'standard'}
                      onChange={() => setKind('standard')}
                      className="mt-0.5 accent-gold"
                    />
                    <span className="font-medium text-ink">
                      {chatCopy.dialogs.channelStandard}
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-start gap-2 rounded-xs border border-line bg-paper px-3 py-2.5 text-[13px] hover:border-line-strong">
                    <input
                      type="radio"
                      name={kindName}
                      value="private"
                      checked={kind === 'private'}
                      onChange={() => setKind('private')}
                      className="mt-0.5 accent-gold"
                    />
                    <span className="font-medium text-ink">
                      {chatCopy.dialogs.channelPrivate}
                    </span>
                  </label>
                </div>
              </fieldset>

              {kind === 'private' ? (
                <fieldset className="m-0 min-w-0 border-0 p-0">
                  <legend className="mb-1.5 text-[13px] font-medium text-ink">
                    {chatCopy.dialogs.membersTitle}
                    {selected.size > 0 ? (
                      <span className="ml-1 font-normal text-ink-400">
                        · {selected.size} selected
                      </span>
                    ) : null}
                  </legend>

                  {selectedPeople.length > 0 ? (
                    <ul
                      className="mb-2 flex flex-wrap gap-1.5"
                      aria-label="Selected members"
                    >
                      {selectedPeople.map((person) => (
                        <li key={person.id}>
                          <button
                            type="button"
                            onClick={() => toggleMember(person.id)}
                            className="inline-flex items-center gap-1 rounded-xs border border-gold-300 bg-gold-50 px-2 py-1 text-[12px] text-ink hover:bg-gold-100"
                          >
                            <span className="max-w-40 truncate">{person.fullName}</span>
                            <X
                              aria-hidden="true"
                              strokeWidth={2}
                              className="size-3 text-ink-500"
                            />
                            <span className="sr-only">Remove {person.fullName}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  <label htmlFor={searchId} className="sr-only">
                    {chatCopy.members.searchPeople}
                  </label>
                  <Input
                    id={searchId}
                    value={memberQuery}
                    onChange={(event) => setMemberQuery(event.target.value)}
                    placeholder={chatCopy.members.searchPeople}
                    className="h-8 text-[13px]"
                  />

                  <div className="mt-2 max-h-44 overflow-y-auto rounded-xs border border-line bg-paper p-1">
                    {visiblePeople.length === 0 ? (
                      <p className="px-2 py-3 text-[12px] text-ink-400">
                        {chatCopy.members.noMatch}
                      </p>
                    ) : (
                      visiblePeople.map((person) => {
                        const isSelected = selected.has(person.id)
                        const atCap = !isSelected && selected.size >= MAX_MEMBERS
                        return (
                          <label
                            key={person.id}
                            className="flex cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-[13px] text-ink hover:bg-surface"
                          >
                            <Checkbox
                              checked={isSelected}
                              disabled={atCap}
                              onChange={() => toggleMember(person.id)}
                            />
                            <span className="truncate">{person.fullName}</span>
                          </label>
                        )
                      })
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-ink-400">
                    Up to {MAX_MEMBERS} people. Private channels start with none; you are
                    added automatically.
                  </p>
                </fieldset>
              ) : null}
            </fieldset>

            {serverError ? (
              <p
                role="alert"
                className="mt-3 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
              >
                {serverError}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={pending}
            >
              {chatCopy.dialogs.cancel}
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={pending}>
              {chatCopy.dialogs.create}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
