'use client'

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Archive, BellOff, LogOut, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { cn } from '@/lib/utils'
import {
  archiveChannelAction,
  leaveChannelAction,
  muteChannelAction,
  updateChannelAction,
} from '@/server/actions/chat'
import { chatCopy } from './copy'
import type { ChatChannelView } from './types'

export interface ChannelSettingsProps {
  /** The channel on screen; `canManage` gates the manager-only controls. */
  channel: ChatChannelView
  /**
   * `chat_channel_members.muted_until` for the caller, when the page has it.
   * Without it, `channel.muted` still says whether a mute is active.
   */
  mutedUntil?: string | null
  onClose: () => void
  /** Called after a successful archive, before navigating away. */
  onArchived?: () => void
}

type MuteHours = 0 | 1 | 8 | 24 | 168
type BusyKey = 'save' | 'archive' | 'leave' | `mute:${MuteHours}`

const NAME_MIN = 2
const NAME_MAX = 120
const TOPIC_MAX = 500

const MUTE_OPTIONS: readonly { hours: MuteHours; label: string }[] = [
  { hours: 0, label: chatCopy.dialogs.muteOff },
  { hours: 1, label: chatCopy.dialogs.muteOneHour },
  { hours: 8, label: chatCopy.dialogs.muteEightHours },
  { hours: 24, label: chatCopy.dialogs.muteOneDay },
  { hours: 168, label: chatCopy.dialogs.muteOneWeek },
]

/**
 * The mute buckets are coarse, so the closest one is shown as active. A mute
 * that has already expired reads as off; `null` means the query gave no
 * timestamp, and only `channel.muted` is known.
 */
function muteBucket(mutedUntil: string | null): MuteHours | null {
  if (!mutedUntil) return null
  const remainingMs = new Date(mutedUntil).getTime() - Date.now()
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return 0
  const hours = remainingMs / 3_600_000
  if (hours <= 1.5) return 1
  if (hours <= 12) return 8
  if (hours <= 48) return 24
  return 168
}

/**
 * Channel settings: rename and topic for a manager, mute and leave for any
 * member, archive for a manager (read-only afterwards, never a hard delete).
 *
 * The server decides authority; these controls only hide what would be
 * rejected. Render this only while open: unmounting runs the focus trap's
 * cleanup and returns focus to the opening button.
 */
export function ChannelSettings({
  channel,
  mutedUntil = null,
  onClose,
  onArchived,
}: ChannelSettingsProps) {
  const router = useRouter()
  const titleId = useId()
  const descriptionId = useId()
  const nameId = useId()
  const topicId = useId()

  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const initialName = channel.name ?? ''
  const initialTopic = channel.topic ?? ''

  const [name, setName] = useState(initialName)
  const [topic, setTopic] = useState(initialTopic)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [topicError, setTopicError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [busyKey, setBusyKey] = useState<BusyKey | null>(null)
  const [pending, startTransition] = useTransition()
  /**
   * A mute applied in this session, tagged with the `mutedUntil` it was applied
   * from. Once the refreshed prop differs, the stored timestamp wins again, so
   * no effect has to copy props into state.
   */
  const [muteEdit, setMuteEdit] = useState<{
    from: string | null
    value: MuteHours
  } | null>(null)

  const mute =
    muteEdit !== null && muteEdit.from === mutedUntil
      ? muteEdit.value
      : muteBucket(mutedUntil)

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

  const trimmedName = name.trim()
  const trimmedTopic = topic.trim()
  const dirty = trimmedName !== initialName || trimmedTopic !== initialTopic
  const muted = mute === null ? channel.muted : mute > 0
  const muteLabel =
    mute === null
      ? null
      : (MUTE_OPTIONS.find((option) => option.hours === mute)?.label ?? null)
  const archived = channel.archivedAt !== null

  function run(
    key: BusyKey,
    task: () => Promise<{ ok: true } | { ok: false; message: string }>,
    after?: () => void,
  ) {
    setError(null)
    setSaved(false)
    setBusyKey(key)
    startTransition(async () => {
      try {
        const result = await task()
        if (!result.ok) {
          setError(result.message)
          return
        }
        after?.()
        router.refresh()
      } catch {
        setError(chatCopy.errors.failed)
      } finally {
        setBusyKey(null)
      }
    })
  }

  function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !channel.canManage) return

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
    if (trimmedTopic.length > TOPIC_MAX) {
      setTopicError('Keep the topic to 500 characters or fewer.')
      return
    }
    if (!dirty) return

    setFieldError(null)
    setTopicError(null)

    const payload: { channelId: string; name?: string; topic?: string } = {
      channelId: channel.id,
    }
    if (trimmedName !== initialName) payload.name = trimmedName
    if (trimmedTopic !== initialTopic) payload.topic = trimmedTopic

    run(
      'save',
      () => updateChannelAction(payload),
      () => setSaved(true),
    )
  }

  function onMute(hours: MuteHours) {
    if (pending || hours === mute) return
    run(
      `mute:${hours}`,
      () => muteChannelAction({ channelId: channel.id, muted: hours !== 0, hours }),
      () => setMuteEdit({ from: mutedUntil, value: hours }),
    )
  }

  function onArchive() {
    run(
      'archive',
      () => archiveChannelAction({ channelId: channel.id }),
      () => {
        onArchived?.()
        onClose()
        router.push('/chat')
      },
    )
  }

  function onLeave() {
    run(
      'leave',
      () => leaveChannelAction({ channelId: channel.id }),
      () => {
        onClose()
        router.push('/chat')
      },
    )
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
        className="animate-fade relative flex max-h-[min(90dvh,44rem)] w-full max-w-lg flex-col overflow-hidden rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-display text-lg leading-snug text-ink">
              {chatCopy.channel.channelSettings}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 truncate text-[12px] leading-relaxed text-ink-500"
            >
              #{channel.name ?? 'conversation'}
              {channel.teamName ? ` · ${channel.teamName}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label={`Close ${chatCopy.channel.channelSettings.toLowerCase()}`}
            disabled={pending}
            onClick={onClose}
            className="flex size-8 shrink-0 items-center justify-center rounded-xs text-ink-400 hover:bg-ink-50 hover:text-ink disabled:opacity-55"
          >
            <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {archived ? (
            <p
              role="status"
              className="mb-4 border-l-2 border-warning bg-warning-soft/40 px-3 py-2 text-[12px] leading-relaxed text-ink-600"
            >
              {chatCopy.channel.archived}
            </p>
          ) : null}

          {error ? (
            <p
              role="alert"
              className="mb-4 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
            >
              {error}
            </p>
          ) : null}

          {channel.canManage ? (
            <form onSubmit={onSave} noValidate>
              <fieldset disabled={pending} className="m-0 min-w-0 space-y-4 border-0 p-0">
                <legend className="mb-1 text-[12px] font-semibold text-ink-400 uppercase">
                  Channel details
                </legend>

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
                      setSaved(false)
                      if (fieldError) setFieldError(null)
                    }}
                    maxLength={NAME_MAX}
                    invalid={fieldError !== null}
                    autoFocus
                  />
                </Field>

                <Field
                  id={topicId}
                  label={chatCopy.dialogs.channelTopic}
                  hint={`One line. ${trimmedTopic.length}/${TOPIC_MAX} characters.`}
                  error={topicError ?? undefined}
                >
                  <Input
                    id={topicId}
                    value={topic}
                    onChange={(event) => {
                      setTopic(event.target.value)
                      setSaved(false)
                      if (topicError) setTopicError(null)
                    }}
                    maxLength={TOPIC_MAX}
                    invalid={topicError !== null}
                    placeholder="What this channel is about"
                  />
                </Field>

                <div className="flex items-center gap-3">
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={busyKey === 'save'}
                    disabled={!dirty || pending}
                  >
                    {chatCopy.dialogs.save}
                  </Button>
                  {saved ? (
                    <span role="status" className="text-[12px] text-gold-700">
                      Saved.
                    </span>
                  ) : null}
                </div>
              </fieldset>
            </form>
          ) : null}

          <section
            aria-labelledby={`${titleId}-mute`}
            className={cn('border-t border-line pt-4', channel.canManage ? 'mt-5' : '')}
          >
            <h3
              id={`${titleId}-mute`}
              className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-400 uppercase"
            >
              <BellOff aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {chatCopy.dialogs.muteTitle}
            </h3>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
              {muted
                ? muteLabel
                  ? `Muted ${muteLabel.toLowerCase()}.`
                  : 'Muted.'
                : 'Notifications are on for this channel.'}
            </p>
            <div
              role="group"
              aria-label={chatCopy.dialogs.muteTitle}
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {MUTE_OPTIONS.map((option) => {
                const active = mute === option.hours
                return (
                  <Button
                    key={option.hours}
                    type="button"
                    size="sm"
                    variant={active ? 'primary' : 'outline'}
                    aria-pressed={active}
                    loading={busyKey === `mute:${option.hours}`}
                    disabled={pending}
                    onClick={() => onMute(option.hours)}
                  >
                    {option.label}
                  </Button>
                )
              })}
            </div>
          </section>

          {channel.canManage && !archived ? (
            <section className="mt-5 border-t border-line pt-4">
              <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-400 uppercase">
                <Archive aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                {chatCopy.dialogs.archiveChannelTitle}
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
                {chatCopy.dialogs.archiveChannelBody}
              </p>

              {confirmArchive ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-ink-600">
                    Archive #{channel.name ?? 'this channel'}? Nobody can post afterwards.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    loading={busyKey === 'archive'}
                    disabled={pending}
                    onClick={onArchive}
                  >
                    {chatCopy.dialogs.confirm}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => setConfirmArchive(false)}
                  >
                    {chatCopy.dialogs.cancel}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => setConfirmArchive(true)}
                  className="mt-2"
                >
                  {chatCopy.dialogs.archiveChannelTitle}
                </Button>
              )}
            </section>
          ) : null}

          <section className="mt-5 border-t border-line pt-4">
            <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-400 uppercase">
              <LogOut aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              {chatCopy.channel.leaveChannel}
            </h3>

            {confirmLeave ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-ink-600">
                  Leave #{channel.name ?? 'this channel'}? You can rejoin only if someone
                  adds you back.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  loading={busyKey === 'leave'}
                  disabled={pending}
                  onClick={onLeave}
                >
                  {chatCopy.dialogs.confirm}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setConfirmLeave(false)}
                >
                  {chatCopy.dialogs.cancel}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => setConfirmLeave(true)}
                className="mt-1 text-ink-600"
              >
                {chatCopy.channel.leaveChannel}
              </Button>
            )}
          </section>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  )
}
