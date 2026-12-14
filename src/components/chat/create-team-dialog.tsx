'use client'

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { createTeamAction } from '@/server/actions/chat'
import { chatCopy } from './copy'
import type { ChatPerson } from './types'

export interface CreateTeamDialogProps {
  /** Active directory, already filtered to the caller's organisation. */
  people: readonly ChatPerson[]
  onClose: () => void
  /** Called once the team and its General channel exist, before navigation. */
  onCreated?: (created: { teamId: string; channelId: string }) => void
}

export type TeamVisibility = 'public' | 'private'

const NAME_MIN = 2
const NAME_MAX = 120
const DESCRIPTION_MAX = 1000
/** Mirrors the action's cap and keeps the list scannable. */
const MAX_MEMBERS = 50
const MAX_VISIBLE_PEOPLE = 100

/**
 * Create a team. The action also creates the team's `General` channel, so a
 * successful submit navigates to that channel rather than back to the rail.
 *
 * Render this only while open: unmounting runs the focus trap's cleanup and
 * returns focus to the button that opened the dialog.
 */
export function CreateTeamDialog({ people, onClose, onCreated }: CreateTeamDialogProps) {
  const router = useRouter()
  const titleId = useId()
  const descriptionId = useId()
  const nameId = useId()
  const aboutId = useId()
  const searchId = useId()
  const visibilityName = useId()

  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const [name, setName] = useState('')
  const [about, setAbout] = useState('')
  const [visibility, setVisibility] = useState<TeamVisibility>('public')
  const [memberQuery, setMemberQuery] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [fieldError, setFieldError] = useState<string | null>(null)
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

  function validate(): string | null {
    const trimmed = name.trim()
    if (trimmed.length === 0) return chatCopy.dialogs.requiredName
    if (trimmed.length < NAME_MIN) return 'Use at least 2 characters for the name.'
    if (trimmed.length > NAME_MAX) return 'Keep the name to 120 characters or fewer.'
    if (about.trim().length > DESCRIPTION_MAX) {
      return 'Keep the description to 1,000 characters or fewer.'
    }
    return null
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return

    const problem = validate()
    if (problem) {
      setFieldError(problem)
      return
    }

    setFieldError(null)
    setServerError(null)

    const payload = {
      name: name.trim(),
      description: about.trim() || undefined,
      visibility,
      memberIds: [...selected],
    }

    // The transition keeps every control disabled while the action runs; the
    // parent unmounts this dialog once the created channel is navigated to.
    startTransition(async () => {
      try {
        const result = await createTeamAction(payload)
        if (!result.ok) {
          setServerError(result.message)
          return
        }
        onCreated?.({ teamId: result.teamId, channelId: result.channelId })
        onClose()
        router.push(`/chat?channel=${result.channelId}`)
      } catch {
        setServerError(chatCopy.errors.failed)
      }
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Click-away surface: hidden from the accessibility tree and the tab
          order; Escape and Cancel are the keyboard paths. */}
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
              {chatCopy.dialogs.createTeamTitle}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 text-[12px] leading-relaxed text-ink-500"
            >
              A team is a workspace. It starts with a General channel you can rename
              later.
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
                label={chatCopy.dialogs.teamName}
                hint="2–120 characters. People see this in the sidebar."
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
                  placeholder={chatCopy.dialogs.teamNamePlaceholder}
                  autoFocus
                />
              </Field>

              <Field
                id={aboutId}
                label={chatCopy.dialogs.teamDescription}
                hint={`${about.trim().length}/${DESCRIPTION_MAX} characters.`}
              >
                <Textarea
                  id={aboutId}
                  value={about}
                  onChange={(event) => setAbout(event.target.value)}
                  maxLength={DESCRIPTION_MAX}
                  rows={3}
                  placeholder="What this team is for"
                />
              </Field>

              <fieldset className="m-0 min-w-0 border-0 p-0">
                <legend className="mb-1.5 text-[13px] font-medium text-ink">
                  {chatCopy.dialogs.teamVisibility}
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="flex cursor-pointer items-start gap-2 rounded-xs border border-line bg-paper px-3 py-2.5 text-[13px] hover:border-line-strong">
                    <input
                      type="radio"
                      name={visibilityName}
                      value="public"
                      checked={visibility === 'public'}
                      onChange={() => setVisibility('public')}
                      className="mt-0.5 accent-gold"
                    />
                    <span>
                      <span className="block font-medium text-ink">
                        {chatCopy.dialogs.visibilityPublic}
                      </span>
                    </span>
                  </label>

                  <label className="flex cursor-pointer items-start gap-2 rounded-xs border border-line bg-paper px-3 py-2.5 text-[13px] hover:border-line-strong">
                    <input
                      type="radio"
                      name={visibilityName}
                      value="private"
                      checked={visibility === 'private'}
                      onChange={() => setVisibility('private')}
                      className="mt-0.5 accent-gold"
                    />
                    <span>
                      <span className="block font-medium text-ink">
                        {chatCopy.dialogs.visibilityPrivate}
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>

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
                  Up to {MAX_MEMBERS} people. You join as the owner of the team.
                </p>
              </fieldset>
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
