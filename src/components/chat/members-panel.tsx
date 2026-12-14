'use client'

import { useEffect, useId, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { LogOut, UserMinus, UserPlus, X } from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { cn } from '@/lib/utils'
import {
  addChannelMembersAction,
  addTeamMembersAction,
  leaveChannelAction,
  leaveTeamAction,
  removeChannelMemberAction,
  removeTeamMemberAction,
  setTeamMemberRoleAction,
} from '@/server/actions/chat'
import { chatCopy } from './copy'
import type { ChatChannelView, ChatMember, ChatPerson } from './types'

type ChatMemberRole = ChatMember['role']

export interface MembersPanelProps {
  /**
   * The channel on screen. For a `standard` channel `members` is the team's
   * roster with team roles; for `private`/`dm` it is the channel's own members.
   * The last-owner guard is applied only in team scope, where roles are read.
   */
  channel: ChatChannelView
  /**
   * Add candidates. For a team the pool is the org directory (an owner may add
   * anyone); for a private channel it must be the team roster, because the
   * action rejects a non-member of the team.
   */
  directory: readonly ChatPerson[]
  /** The team roster, used for a private channel's add list. */
  teamMembers?: readonly ChatPerson[]
  viewerId: string
  /** `app.chat_team_role(team) === 'owner'`; role changes are theirs alone. */
  isTeamOwner: boolean
  onClose: () => void
}

type ActionResult = { ok: true } | { ok: false; message: string }
type BusyKey =
  `remove:${string}` | `role:${string}` | 'add' | 'leave-channel' | 'leave-team'

const MAX_VISIBLE_PEOPLE = 100

/**
 * Members of the active channel or team: search, role badges, add and remove,
 * role changes for a team owner, and the two leave paths.
 *
 * The server decides authority; the flags here only keep controls the action
 * would reject out of the way. Render this only while open: unmounting runs
 * the focus trap's cleanup and returns focus to the opening button.
 */
export function MembersPanel({
  channel,
  directory,
  teamMembers,
  viewerId,
  isTeamOwner,
  onClose,
}: MembersPanelProps) {
  const router = useRouter()
  const titleId = useId()
  const descriptionId = useId()
  const memberSearchId = useId()
  const addSearchId = useId()

  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const [query, setQuery] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [addQuery, setAddQuery] = useState('')
  const [addSelected, setAddSelected] = useState<ReadonlySet<string>>(new Set())
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [confirmLeave, setConfirmLeave] = useState<'channel' | 'team' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<BusyKey | null>(null)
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

  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm'
  const isTeamScope = channel.kind === 'standard' && channel.teamId !== null
  const members = channel.members

  const viewers = channel.people.filter((person) => person.id !== viewerId)
  const channelLabel =
    channel.name ??
    (viewers.length > 0
      ? viewers.map((person) => person.fullName).join(', ')
      : 'this conversation')

  const viewer = members.find((member) => member.id === viewerId) ?? null
  const ownerCount = members.filter((member) => member.role === 'owner').length
  /** A team with one owner must never lose that owner by self-removal. */
  const viewerIsOnlyOwner = isTeamScope && viewer?.role === 'owner' && ownerCount <= 1

  const canAdd = isDm ? false : isTeamScope ? isTeamOwner : channel.canManage
  const canRemove = canAdd
  const canChangeRoles = isTeamScope && isTeamOwner
  const canLeaveChannel = channel.isMember && !isTeamScope
  const canLeaveTeam = isTeamScope && (channel.isMember || isTeamOwner)

  const needle = query.trim().toLowerCase()
  const visibleMembers = needle
    ? members.filter((member) => member.fullName.toLowerCase().includes(needle))
    : members

  const addNeedle = addQuery.trim().toLowerCase()
  // A private channel can only add people who are already on the team.
  const candidatePool =
    !isTeamScope && channel.kind === 'private' ? (teamMembers ?? []) : directory
  const visibleCandidates = (
    addNeedle
      ? candidatePool.filter((person) => person.fullName.toLowerCase().includes(addNeedle))
      : candidatePool
  ).slice(0, MAX_VISIBLE_PEOPLE)

  function toggleCandidate(id: string) {
    setAddSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function run(key: BusyKey, task: () => Promise<ActionResult>, after?: () => void) {
    setError(null)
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

  function onAdd() {
    const userIds = [...addSelected]
    if (userIds.length === 0) return

    const after = () => {
      setAddSelected(new Set())
      setAddQuery('')
      setAddOpen(false)
    }

    if (isTeamScope && channel.teamId) {
      const teamId = channel.teamId
      run('add', () => addTeamMembersAction({ teamId, userIds }), after)
      return
    }
    run('add', () => addChannelMembersAction({ channelId: channel.id, userIds }), after)
  }

  function onRemove(member: ChatMember) {
    const after = () => setConfirmRemoveId(null)

    if (isTeamScope && channel.teamId) {
      const teamId = channel.teamId
      run(
        `remove:${member.id}`,
        () => removeTeamMemberAction({ teamId, userId: member.id }),
        after,
      )
      return
    }
    run(
      `remove:${member.id}`,
      () => removeChannelMemberAction({ channelId: channel.id, userId: member.id }),
      after,
    )
  }

  function onChangeRole(member: ChatMember, role: ChatMemberRole) {
    const teamId = channel.teamId
    if (!teamId || role === member.role) return
    run(`role:${member.id}`, () =>
      setTeamMemberRoleAction({ teamId, userId: member.id, role }),
    )
  }

  function onLeaveChannel() {
    run(
      'leave-channel',
      () => leaveChannelAction({ channelId: channel.id }),
      () => {
        onClose()
        router.push('/chat')
      },
    )
  }

  function onLeaveTeam() {
    const teamId = channel.teamId
    if (!teamId) return
    run(
      'leave-team',
      () => leaveTeamAction({ teamId }),
      () => {
        onClose()
        router.push('/chat')
      },
    )
  }

  const scopeLabel = isTeamScope ? (channel.teamName ?? channelLabel) : `#${channelLabel}`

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
              {chatCopy.members.title}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 truncate text-[12px] leading-relaxed text-ink-500"
            >
              {scopeLabel} · {chatCopy.channel.memberCount(members.length)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close members"
            disabled={pending}
            onClick={onClose}
            className="flex size-8 shrink-0 items-center justify-center rounded-xs text-ink-400 hover:bg-ink-50 hover:text-ink disabled:opacity-55"
          >
            <X aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <label htmlFor={memberSearchId} className="sr-only">
            {chatCopy.members.searchPeople}
          </label>
          <Input
            id={memberSearchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={chatCopy.members.searchPeople}
            className="h-8 text-[13px]"
            autoFocus
          />

          {error ? (
            <p
              role="alert"
              className="mt-3 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
            >
              {error}
            </p>
          ) : null}

          {canAdd ? (
            <div className="mt-3">
              {addOpen ? (
                <div className="rounded-xs border border-line bg-paper p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13px] font-medium text-ink">
                      {chatCopy.dialogs.addMembers}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setAddOpen(false)}
                      disabled={pending}
                      className="text-[11px] text-ink-500 underline-offset-2 hover:text-ink hover:underline"
                    >
                      {chatCopy.dialogs.cancel}
                    </button>
                  </div>

                  <label htmlFor={addSearchId} className="sr-only">
                    {chatCopy.members.searchPeople}
                  </label>
                  <Input
                    id={addSearchId}
                    type="search"
                    value={addQuery}
                    onChange={(event) => setAddQuery(event.target.value)}
                    placeholder={chatCopy.members.searchPeople}
                    className="mt-2 h-8 text-[13px]"
                  />

                  <div className="mt-2 max-h-40 overflow-y-auto rounded-xs border border-line bg-surface p-1">
                    {visibleCandidates.length === 0 ? (
                      <p className="px-2 py-3 text-[12px] text-ink-400">
                        {candidatePool.length === 0
                          ? 'No eligible people are available to add.'
                          : chatCopy.members.noMatch}
                      </p>
                    ) : (
                      visibleCandidates.map((person) => (
                        <label
                          key={person.id}
                          className="flex cursor-pointer items-center gap-2 rounded-xs px-2 py-1.5 text-[13px] text-ink hover:bg-paper"
                        >
                          <Checkbox
                            checked={addSelected.has(person.id)}
                            onChange={() => toggleCandidate(person.id)}
                          />
                          <span className="truncate">{person.fullName}</span>
                        </label>
                      ))
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2">
                    <p className="text-[11px] text-ink-400">
                      {addSelected.size} selected
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      loading={busyKey === 'add'}
                      disabled={addSelected.size === 0 || pending}
                      onClick={onAdd}
                    >
                      {chatCopy.members.addPeople}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAddOpen(true)}
                >
                  <UserPlus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                  {chatCopy.members.addPeople}
                </Button>
              )}
            </div>
          ) : null}

          <ul className="mt-3 divide-y divide-line border-y border-line">
            {visibleMembers.length === 0 ? (
              <li className="py-6 text-center text-[12px] text-ink-400">
                {members.length === 0
                  ? chatCopy.members.emptyTitle
                  : chatCopy.members.noMatch}
              </li>
            ) : (
              visibleMembers.map((member) => {
                const isSelf = member.id === viewerId
                const isLastOwner = member.role === 'owner' && ownerCount <= 1
                const canRemoveThis =
                  canRemove && !isSelf && !(isLastOwner && isTeamScope)
                const removeBusy = busyKey === `remove:${member.id}`
                const roleBusy = busyKey === `role:${member.id}`

                return (
                  <li
                    key={member.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5"
                  >
                    <Avatar name={member.fullName} size="sm" />

                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 text-[13px] text-ink">
                        <span className="truncate">{member.fullName}</span>
                        {isSelf ? (
                          <span className="rounded-xs border border-line bg-paper px-1 py-px font-mono text-[10px] leading-none text-ink-500">
                            {chatCopy.members.you}
                          </span>
                        ) : null}
                      </p>
                      <span
                        className={cn(
                          'mt-0.5 inline-flex rounded-xs border px-1.5 py-px font-mono text-[10px] leading-none tracking-wide uppercase',
                          member.role === 'owner'
                            ? 'border-gold-300 bg-gold-50 text-gold-700'
                            : 'border-line bg-paper text-ink-500',
                        )}
                      >
                        {member.role === 'owner'
                          ? chatCopy.members.owner
                          : chatCopy.members.member}
                      </span>
                    </div>

                    {canChangeRoles ? (
                      <span className="flex items-center gap-1.5 text-[11px] text-ink-400">
                        <Select
                          value={member.role}
                          aria-label={`Role for ${member.fullName}`}
                          disabled={pending || (isSelf && isLastOwner)}
                          onChange={(event) =>
                            onChangeRole(
                              member,
                              event.target.value === 'owner' ? 'owner' : 'member',
                            )
                          }
                          className="h-8 w-28 text-[12px]"
                        >
                          <option value="member">{chatCopy.members.member}</option>
                          <option value="owner">{chatCopy.members.owner}</option>
                        </Select>
                        {roleBusy ? (
                          <span className="text-[10px] text-ink-400">
                            {chatCopy.dialogs.saving}
                          </span>
                        ) : null}
                      </span>
                    ) : null}

                    {canRemoveThis ? (
                      confirmRemoveId === member.id ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-ink-500">
                            {chatCopy.members.removeConfirm}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            loading={removeBusy}
                            disabled={pending}
                            onClick={() => onRemove(member)}
                          >
                            {chatCopy.dialogs.removeMember}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            {chatCopy.dialogs.cancel}
                          </Button>
                        </span>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`${chatCopy.dialogs.removeMember} ${member.fullName}`}
                          disabled={pending}
                          onClick={() => setConfirmRemoveId(member.id)}
                          className="text-ink-400 hover:text-danger"
                        >
                          <UserMinus
                            aria-hidden="true"
                            strokeWidth={1.75}
                            className="size-3.5"
                          />
                          {chatCopy.dialogs.removeMember}
                        </Button>
                      )
                    ) : null}

                    {isSelf && isLastOwner && isTeamScope ? (
                      <span className="text-[11px] text-ink-400">
                        Last owner — add another owner first
                      </span>
                    ) : null}
                  </li>
                )
              })
            )}
          </ul>

          {canLeaveChannel || canLeaveTeam ? (
            <div className="mt-4 border-t border-line pt-3">
              {canLeaveTeam ? (
                viewerIsOnlyOwner ? (
                  <p className="text-[11px] leading-relaxed text-ink-400">
                    You are the only owner of {scopeLabel}. Make someone else an owner
                    before you leave.
                  </p>
                ) : confirmLeave === 'team' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-ink-600">
                      Leave {scopeLabel}? Its channels leave your sidebar.
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      loading={busyKey === 'leave-team'}
                      disabled={pending}
                      onClick={onLeaveTeam}
                    >
                      {chatCopy.dialogs.leaveTeam}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setConfirmLeave(null)}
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
                    onClick={() => setConfirmLeave('team')}
                    className="text-ink-600"
                  >
                    <LogOut aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                    {chatCopy.dialogs.leaveTeam}
                  </Button>
                )
              ) : null}

              {canLeaveChannel ? (
                confirmLeave === 'channel' ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-ink-600">
                      Leave #{channelLabel}? You can rejoin only if someone adds you back.
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      loading={busyKey === 'leave-channel'}
                      disabled={pending}
                      onClick={onLeaveChannel}
                    >
                      {chatCopy.channel.leaveChannel}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setConfirmLeave(null)}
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
                    onClick={() => setConfirmLeave('channel')}
                    className={cn('text-ink-600', canLeaveTeam && 'mt-1')}
                  >
                    <LogOut aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                    {chatCopy.channel.leaveChannel}
                  </Button>
                )
              ) : null}
            </div>
          ) : null}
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
