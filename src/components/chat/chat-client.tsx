'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { createChatChannelAction, sendChatMessageAction } from '@/server/actions/chat'

export interface DirectoryPerson {
  id: string
  full_name: string
}

const CHANNEL_TYPES = [
  { value: 'whatsapp_bridge', label: 'WhatsApp Group' },
  { value: 'group', label: 'Research Group Chat' },
  { value: 'support', label: 'Support / Office Chat' },
  { value: 'direct', label: 'Direct Channel' },
] as const

type ChannelType = (typeof CHANNEL_TYPES)[number]['value']

/** Mirrors the action's max and keeps the list scannable. */
const MAX_MEMBERS = 50
const MAX_VISIBLE_PEOPLE = 100

export function NewChannelForm({ people }: { people: readonly DirectoryPerson[] }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [channelType, setChannelType] = useState<ChannelType>('whatsapp_bridge')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [whatsappGroupLink, setWhatsappGroupLink] = useState('')
  const [whatsappNumber, setWhatsappNumber] = useState('')
  const [memberQuery, setMemberQuery] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  )

  const needle = memberQuery.trim().toLowerCase()
  const visiblePeople = (
    needle ? people.filter((p) => p.full_name.toLowerCase().includes(needle)) : people
  ).slice(0, MAX_VISIBLE_PEOPLE)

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

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    setNotice(null)
    const memberCount = selected.size
    startTransition(async () => {
      const res = await createChatChannelAction({
        channelType,
        name,
        description: description.trim() || undefined,
        whatsappGroupLink: whatsappGroupLink.trim() || undefined,
        whatsappNumber: whatsappNumber.trim() || undefined,
        memberIds: [...selected],
      })
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message })
        return
      }
      setName('')
      setDescription('')
      setWhatsappGroupLink('')
      setWhatsappNumber('')
      setMemberQuery('')
      setSelected(new Set())
      setNotice({
        tone: 'ok',
        text:
          memberCount > 0
            ? `Channel created with ${memberCount} ${memberCount === 1 ? 'member' : 'members'}.`
            : 'Channel created.',
      })
      router.refresh()
    })
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-3 rounded-sm border border-line bg-surface p-4"
    >
      <h2 className="font-display text-base text-ink">Create group / WhatsApp bridge</h2>
      <div className="grid gap-3 sm:grid-cols-4">
        <select
          value={channelType}
          onChange={(e) => setChannelType(e.target.value as ChannelType)}
          aria-label="Channel type"
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          {CHANNEL_TYPES.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
        <Input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Channel name"
          aria-label="Channel name"
        />
        <Input
          value={whatsappGroupLink}
          onChange={(e) => setWhatsappGroupLink(e.target.value)}
          placeholder="https://chat.whatsapp.com/..."
          aria-label="WhatsApp group link"
        />
        <Input
          value={whatsappNumber}
          onChange={(e) => setWhatsappNumber(e.target.value)}
          placeholder="WhatsApp no. (+91...)"
          aria-label="WhatsApp number"
        />
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Short description (optional)"
          aria-label="Channel description"
          className="sm:col-span-2"
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-[12px] font-semibold text-ink-400 uppercase">
          Members{selected.size > 0 ? ` · ${selected.size} selected` : ''}
        </legend>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={memberQuery}
            onChange={(e) => setMemberQuery(e.target.value)}
            placeholder="Search people by name"
            aria-label="Search people"
            className="h-8 max-w-xs flex-1 text-[13px]"
          />
          {selected.size > 0 ? (
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="text-[11px] text-ink-500 underline-offset-2 hover:text-ink hover:underline"
            >
              Clear selection
            </button>
          ) : null}
        </div>
        <div className="max-h-44 overflow-y-auto rounded-xs border border-line bg-paper p-1">
          {visiblePeople.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-ink-400">
              No one matches that name.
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
                    disabled={!isSelected && selected.size >= MAX_MEMBERS}
                    onChange={() => toggleMember(person.id)}
                  />
                  <span className="truncate">{person.full_name}</span>
                </label>
              )
            })
          )}
        </div>
        <p className="text-[11px] text-ink-400">
          Up to {MAX_MEMBERS} people. You are added automatically as the channel creator.
        </p>
      </fieldset>

      {notice ? (
        <p
          role={notice.tone === 'ok' ? 'status' : 'alert'}
          className={`text-[12px] ${notice.tone === 'ok' ? 'text-gold-700' : 'text-danger'}`}
        >
          {notice.text}
        </p>
      ) : null}

      <Button type="submit" size="sm" disabled={pending}>
        Create channel
      </Button>
    </form>
  )
}

export function SendMessageForm({
  channelId,
  canPost,
}: {
  channelId: string
  canPost: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)

  if (!canPost) {
    return (
      <p className="rounded-xs border border-line bg-paper px-3 py-2 text-[12px] text-ink-400">
        This account cannot post right now. The channel is read-only.
      </p>
    )
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!body.trim()) return
    setError(null)
    startTransition(async () => {
      const res = await sendChatMessageAction({ channelId, body })
      if (!res.ok) {
        setError(res.message)
        return
      }
      setBody('')
      router.refresh()
    })
  }

  return (
    <div className="space-y-1">
      <form onSubmit={onSubmit} className="flex gap-2">
        <Input
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Write a message…"
          aria-label="Message"
          className="flex-1"
        />
        <Button type="submit" size="sm" disabled={pending}>
          Send
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
