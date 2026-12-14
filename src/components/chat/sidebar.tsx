'use client'

import { useId, useState } from 'react'
import {
  BellOff,
  ChevronDown,
  ChevronRight,
  Hash,
  Lock,
  Plus,
  Search,
  SquarePen,
  Users,
} from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { chatCopy } from './copy'
import { PresenceIndicator } from './presence-indicator'
import type { ChatSidebarChannel, ChatSidebarData, ChatSidebarTeam } from './types'

export interface ChatSidebarProps {
  data: ChatSidebarData
  activeChannelId: string | null
  /** Realtime presence, by user id. Empty until the first presence sync. */
  onlineUserIds: ReadonlySet<string>
  currentUserId: string
  canCreateTeam: boolean
  /** A failed directory read: member pickers cannot offer anyone. */
  peopleError?: boolean
  onSelectChannel: (channelId: string) => void
  onCreateTeam: () => void
  onCreateChannel: (teamId: string) => void
  onNewChat: () => void
  onSearch: () => void
  /** Present in the mobile drawer, where choosing a row closes the rail. */
  onClose?: () => void
  className?: string
}

/** A direct message is named by its people; a channel by its own name. */
export function directMessageLabel(
  channel: ChatSidebarChannel,
  currentUserId: string,
): string {
  const others = channel.people.filter((person) => person.id !== currentUserId)
  const people = others.length > 0 ? others : channel.people
  if (people.length === 0) return channel.name ?? 'Direct message'
  return people.map((person) => person.fullName).join(', ')
}

function channelLabel(channel: ChatSidebarChannel, currentUserId: string): string {
  if (channel.kind === 'dm' || channel.kind === 'group_dm') {
    return directMessageLabel(channel, currentUserId)
  }
  return channel.name ?? 'Channel'
}

function UnreadBadge({ count, muted }: { count: number; muted: boolean }) {
  if (count <= 0) return null
  return (
    <span className="ml-auto flex shrink-0 items-center">
      <span className="sr-only">{chatCopy.sidebar.unreadLabel(count)}</span>
      <Badge
        aria-hidden="true"
        className={cn(
          'border-gold-300 bg-gold-50 font-semibold text-ink',
          muted && 'border-line bg-paper text-ink-300',
        )}
      >
        {count > 99 ? '99+' : count}
      </Badge>
    </span>
  )
}

interface ChannelRowProps {
  channel: ChatSidebarChannel
  label: string
  active: boolean
  currentUserId: string
  onlineUserIds: ReadonlySet<string>
  onSelect: (channelId: string) => void
}

function ChannelRow({
  channel,
  label,
  active,
  currentUserId,
  onlineUserIds,
  onSelect,
}: ChannelRowProps) {
  const unread = channel.unreadCount > 0 && !channel.muted
  const isDirect = channel.kind === 'dm' || channel.kind === 'group_dm'
  const firstOther = channel.people.find((person) => person.id !== currentUserId)

  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(channel.id)}
        aria-current={active ? 'page' : undefined}
        title={channel.archived ? chatCopy.channel.archived : undefined}
        className={cn(
          'flex w-full items-center gap-2 rounded-xs py-1.5 pr-2 pl-8 text-left text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold',
          active
            ? 'bg-gold-100 font-medium text-ink'
            : 'text-ink-600 hover:bg-surface hover:text-ink',
          !active && unread && 'font-semibold text-ink',
          channel.archived && 'opacity-65',
        )}
      >
        {isDirect ? (
          <span className="relative flex shrink-0">
            <Avatar name={firstOther?.fullName ?? label} size="sm" />
            {firstOther ? (
              <span className="absolute -right-0.5 -bottom-0.5">
                <PresenceIndicator
                  name={firstOther.fullName}
                  online={onlineUserIds.has(firstOther.id)}
                  compact
                />
              </span>
            ) : null}
          </span>
        ) : channel.kind === 'private' ? (
          <Lock
            aria-hidden="true"
            strokeWidth={1.75}
            className="size-3.5 shrink-0 text-ink-300"
          />
        ) : (
          <Hash
            aria-hidden="true"
            strokeWidth={1.75}
            className="size-3.5 shrink-0 text-ink-300"
          />
        )}

        <span className="min-w-0 flex-1 truncate">{label}</span>

        {channel.muted ? (
          <span className="flex shrink-0 items-center">
            <BellOff
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-3 text-ink-300"
            />
            <span className="sr-only">{chatCopy.sidebar.muted}</span>
          </span>
        ) : null}

        <UnreadBadge count={channel.unreadCount} muted={channel.muted} />
      </button>
    </li>
  )
}

interface TeamSectionProps {
  team: ChatSidebarTeam
  expanded: boolean
  activeChannelId: string | null
  idPrefix: string
  currentUserId: string
  onlineUserIds: ReadonlySet<string>
  onToggle: (teamId: string) => void
  onSelectChannel: (channelId: string) => void
  onCreateChannel: (teamId: string) => void
}

function TeamSection({
  team,
  expanded,
  activeChannelId,
  idPrefix,
  currentUserId,
  onlineUserIds,
  onToggle,
  onSelectChannel,
  onCreateChannel,
}: TeamSectionProps) {
  const regionId = `${idPrefix}-team-${team.id}`
  const unread = team.channels.reduce((total, channel) => total + channel.unreadCount, 0)

  return (
    <li>
      <div className="group flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => onToggle(team.id)}
          aria-expanded={expanded}
          aria-controls={regionId}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xs px-1.5 py-1.5 text-left text-[12px] font-semibold tracking-wide text-ink-500 uppercase transition-colors hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
        >
          {expanded ? (
            <ChevronDown
              aria-hidden="true"
              strokeWidth={2}
              className="size-3.5 shrink-0"
            />
          ) : (
            <ChevronRight
              aria-hidden="true"
              strokeWidth={2}
              className="size-3.5 shrink-0"
            />
          )}
          {team.visibility === 'private' ? (
            <Lock aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
          ) : (
            <Users aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate">{team.name}</span>
          {!expanded && unread > 0 ? (
            <span className="shrink-0">
              <span className="sr-only">{chatCopy.sidebar.unreadLabel(unread)}</span>
              <span aria-hidden="true" className="size-1.5 rounded-full bg-gold-600" />
            </span>
          ) : null}
          {team.role === 'owner' ? (
            <span className="sr-only">{chatCopy.members.owner}</span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => onCreateChannel(team.id)}
          aria-label={`${chatCopy.sidebar.createChannel}: ${team.name}`}
          title={chatCopy.sidebar.createChannel}
          className="flex size-6 shrink-0 items-center justify-center rounded-xs text-ink-400 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-surface hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
        >
          <Plus aria-hidden="true" strokeWidth={2} className="size-3.5" />
        </button>
      </div>

      <div id={regionId} hidden={!expanded}>
        {team.channels.length === 0 ? (
          <p className="py-1.5 pr-2 pl-8 text-[12px] text-ink-400">
            {chatCopy.sidebar.emptyChannels}
          </p>
        ) : (
          <ul aria-label={`${team.name} channels`}>
            {team.channels.map((channel) => (
              <ChannelRow
                key={channel.id}
                channel={channel}
                label={channelLabel(channel, currentUserId)}
                active={channel.id === activeChannelId}
                currentUserId={currentUserId}
                onlineUserIds={onlineUserIds}
                onSelect={onSelectChannel}
              />
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

/**
 * The workspace rail: team accordion, indented channels, then direct messages.
 *
 * Collapse is local to the rail (a person's scanning preference, not server
 * state): every team starts expanded, so the open channel is on screen after any
 * navigation — including one that arrived from search or a dialog — and the
 * accordion only remembers what someone chose to hide.
 */
export function ChatSidebar({
  data,
  activeChannelId,
  onlineUserIds,
  currentUserId,
  canCreateTeam,
  peopleError = false,
  onSelectChannel,
  onCreateTeam,
  onCreateChannel,
  onNewChat,
  onSearch,
  onClose,
  className,
}: ChatSidebarProps) {
  const idPrefix = useId()

  // Teams start expanded, like the product this mirrors; the accordion only
  // remembers what a person chose to collapse. No effect watches the open
  // channel: the active row is always in the DOM, so it can never be hidden by
  // a navigation that arrived from search or a dialog.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())

  function toggleTeam(teamId: string) {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(teamId)) next.delete(teamId)
      else next.add(teamId)
      return next
    })
  }

  function select(channelId: string) {
    onSelectChannel(channelId)
    onClose?.()
  }

  return (
    <nav
      aria-label="Chat"
      className={cn('flex h-full min-h-0 flex-col bg-paper', className)}
    >
      <div className="shrink-0 space-y-2 border-b border-line px-3 py-3">
        <div className="flex items-center gap-1">
          <h2 className="min-w-0 flex-1 truncate font-display text-base text-ink">
            {chatCopy.sidebar.title}
          </h2>
          <button
            type="button"
            onClick={onSearch}
            aria-label={chatCopy.search.title}
            title={chatCopy.search.title}
            className="flex size-7 items-center justify-center rounded-xs text-ink-500 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
          >
            <Search aria-hidden="true" strokeWidth={1.75} className="size-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onNewChat()
            onClose?.()
          }}
          className="flex h-8 w-full items-center justify-center gap-2 rounded-xs border border-line bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:border-line-strong hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
        >
          <SquarePen aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {chatCopy.sidebar.newMessage}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {peopleError ? (
          <p
            role="status"
            className="mb-2 border-l-2 border-warning bg-warning-soft/40 px-2 py-1.5 text-[11px] leading-relaxed text-ink-600"
          >
            People could not be loaded, so member pickers are unavailable right now.
          </p>
        ) : null}

        <section aria-labelledby={`${idPrefix}-teams-heading`}>
          <div className="flex items-center gap-1 px-1.5 pb-1">
            <h3
              id={`${idPrefix}-teams-heading`}
              className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-ink-400 uppercase"
            >
              {chatCopy.sidebar.teamsHeading}
            </h3>
            {canCreateTeam ? (
              <button
                type="button"
                onClick={onCreateTeam}
                aria-label={chatCopy.sidebar.createTeam}
                title={chatCopy.sidebar.createTeam}
                className="flex size-5 items-center justify-center rounded-xs text-ink-400 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
              >
                <Plus aria-hidden="true" strokeWidth={2} className="size-3.5" />
              </button>
            ) : null}
          </div>

          {data.teams.length === 0 ? (
            <div className="px-1.5 py-2">
              <p className="text-[12px] font-medium text-ink-600">
                {chatCopy.sidebar.emptyTeamsTitle}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
                {chatCopy.sidebar.emptyTeamsHint}
              </p>
            </div>
          ) : (
            <ul className="space-y-1">
              {data.teams.map((team) => (
                <TeamSection
                  key={team.id}
                  team={team}
                  expanded={!collapsed.has(team.id)}
                  activeChannelId={activeChannelId}
                  idPrefix={idPrefix}
                  currentUserId={currentUserId}
                  onlineUserIds={onlineUserIds}
                  onToggle={toggleTeam}
                  onSelectChannel={select}
                  onCreateChannel={(teamId) => {
                    onCreateChannel(teamId)
                    onClose?.()
                  }}
                />
              ))}
            </ul>
          )}
        </section>

        <section
          aria-labelledby={`${idPrefix}-direct-heading`}
          className="mt-5 border-t border-line pt-3"
        >
          <div className="flex items-center gap-1 px-1.5 pb-1">
            <h3
              id={`${idPrefix}-direct-heading`}
              className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-ink-400 uppercase"
            >
              {chatCopy.sidebar.directHeading}
            </h3>
            <button
              type="button"
              onClick={() => {
                onNewChat()
                onClose?.()
              }}
              aria-label={chatCopy.sidebar.newMessage}
              className="flex size-5 items-center justify-center rounded-xs text-ink-400 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold"
            >
              <Plus aria-hidden="true" strokeWidth={2} className="size-3.5" />
            </button>
          </div>

          {data.directMessages.length === 0 ? (
            <div className="px-1.5 py-2">
              <p className="text-[12px] font-medium text-ink-600">
                {chatCopy.sidebar.emptyDmsTitle}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
                {chatCopy.sidebar.emptyDmsHint}
              </p>
            </div>
          ) : (
            <ul aria-label={chatCopy.sidebar.directHeading}>
              {data.directMessages.map((channel) => (
                <ChannelRow
                  key={channel.id}
                  channel={channel}
                  label={channelLabel(channel, currentUserId)}
                  active={channel.id === activeChannelId}
                  currentUserId={currentUserId}
                  onlineUserIds={onlineUserIds}
                  onSelect={select}
                />
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="shrink-0 border-t border-line px-3 py-2 text-[10px] leading-relaxed text-ink-400">
        {data.unreadTotal > 0
          ? chatCopy.sidebar.unreadLabel(data.unreadTotal)
          : 'Everything is read.'}
      </p>
    </nav>
  )
}
