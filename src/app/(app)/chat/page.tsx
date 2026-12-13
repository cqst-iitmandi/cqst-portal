import type { Metadata } from 'next'
import Link from 'next/link'

import { ChatAutoRefresh } from '@/components/chat/auto-refresh'
import {
  NewChannelForm,
  SendMessageForm,
  type DirectoryPerson,
} from '@/components/chat/chat-client'
import { buttonVariants } from '@/components/ui/button'
import { InlineError } from '@/components/ui/inline-error'
import { istTime } from '@/lib/datetime'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Chat & WhatsApp' }

/**
 * Legacy rows predate validation in `createChatChannelAction`; never render a
 * stored link as an href unless it is one of the two WhatsApp shapes.
 */
function safeWhatsappHref(link: string | null): string | null {
  if (!link) return null
  return /^https:\/\/(?:chat\.whatsapp\.com|wa\.me)\//i.test(link) ? link : null
}

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string }>
}) {
  const session = await requirePageAccess('/chat')
  const { channel: selectedId } = await searchParams
  const supabase = await createClient()

  const [
    { data: channels, error: channelError },
    { data: directoryRows, error: directoryError },
  ] = await Promise.all([
    supabase
      .from('chat_channels')
      .select(
        'id, channel_type, name, description, whatsapp_group_link, whatsapp_number, created_by',
      )
      .order('created_at', { ascending: false })
      .limit(50),
    // Compact, non-sensitive list for the member picker. PII-free columns only.
    supabase
      .from('directory')
      .select('id, full_name')
      .order('full_name', { ascending: true })
      .limit(200),
  ])

  // A failed read is rendered as an error, never as "No channels yet"
  // (audit 08 §11): the operator needs to know the difference.
  const listError = channelError !== null || directoryError !== null
  const list = channelError ? [] : (channels ?? [])
  const activeChannel = list.find((c) => c.id === selectedId) ?? list[0] ?? null

  // `chat_channel_members_select` (0027) only exposes other members to someone
  // who can manage the channel, so a count for anyone else would be wrong.
  const canManageMembers =
    activeChannel !== null &&
    (activeChannel.created_by === session.id ||
      session.roles.some(
        (role) => role === 'office' || role === 'chair' || role === 'super_admin',
      ))

  const people: DirectoryPerson[] = directoryError
    ? []
    : (directoryRows ?? []).map((p) => ({
        id: p.id,
        full_name: p.full_name,
      }))
  const directoryNames = new Map(people.map((p) => [p.id, p.full_name]))

  const [{ data: messages, error: messageError }, { data: memberRows }] =
    await Promise.all([
      activeChannel
        ? supabase
            .from('chat_messages')
            .select('id, sender_id, body, created_at')
            .eq('channel_id', activeChannel.id)
            // Newest page, then reversed for display: ascending+limit showed the
            // first 100 messages and new ones never appeared.
            .order('created_at', { ascending: false })
            .limit(100)
        : Promise.resolve({
            data: [] as {
              id: string
              sender_id: string
              body: string
              created_at: string
            }[],
            error: null,
          }),
      activeChannel && canManageMembers
        ? supabase
            .from('chat_channel_members')
            .select('user_id')
            .eq('channel_id', activeChannel.id)
            .limit(100)
        : Promise.resolve({ data: [] as { user_id: string }[] }),
    ])

  const messageList = [...(messages ?? [])].reverse()
  const senderIds = [...new Set(messageList.map((m) => m.sender_id))]
  const { data: senderRows } =
    senderIds.length > 0
      ? await supabase.from('directory').select('id, full_name').in('id', senderIds)
      : { data: [] }

  const names = new Map((senderRows ?? []).map((p) => [p.id, p.full_name]))

  const memberIds = (memberRows ?? []).map((row) => row.user_id)
  const memberPreview = memberIds
    .slice(0, 4)
    .map((id) => directoryNames.get(id) ?? names.get(id) ?? 'Member')
  const remainingMembers = Math.max(0, memberIds.length - memberPreview.length)

  const whatsappHref = activeChannel
    ? safeWhatsappHref(activeChannel.whatsapp_group_link)
    : null
  const whatsappDigits = activeChannel?.whatsapp_number?.replace(/[^0-9]/g, '') ?? ''
  // RLS already hides channels a person cannot see; this only reflects whether the
  // account itself is allowed to write anything at all.
  const canPost = session.status === 'active'
  const latestMessageAt = messageList.at(-1)?.created_at ?? null

  return (
    <div className="space-y-6">
      {activeChannel && !messageError ? (
        <ChatAutoRefresh channelId={activeChannel.id} latestMessageAt={latestMessageAt} />
      ) : null}

      <header className="border-b border-line pb-5">
        <p className="text-stamp text-gold-700">Communication &amp; support</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Group Chat &amp; WhatsApp Groups
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          In-portal channels and direct WhatsApp group links for research groups, GPU
          coordination, and office support.
        </p>
      </header>

      {listError ? (
        <InlineError
          title="Chat could not be loaded"
          description="The channel list did not come back from the database. Nothing has been changed."
          retryHref="/chat"
        />
      ) : (
        <>
          {canPost ? <NewChannelForm people={people} /> : null}

          <div className="grid gap-6 md:grid-cols-3">
            <aside className="space-y-2 rounded-sm border border-line bg-surface p-3">
              <h2 className="px-2 text-[12px] font-semibold text-ink-400 uppercase">
                Channels
              </h2>
              {list.length === 0 ? (
                <p className="px-2 py-4 text-[12px] text-ink-400">No channels yet.</p>
              ) : (
                list.map((c) => {
                  const current = activeChannel?.id === c.id
                  return (
                    <Link
                      key={c.id}
                      href={`/chat?channel=${c.id}`}
                      aria-current={current ? 'page' : undefined}
                      className={`block rounded-xs px-3 py-2 text-[13px] ${
                        current ? 'bg-gold-100 font-medium text-ink' : 'hover:bg-paper'
                      }`}
                    >
                      <p>{c.name}</p>
                      <p className="text-[11px] text-ink-400">
                        {c.channel_type.replace('_', ' ')}
                      </p>
                    </Link>
                  )
                })
              )}
            </aside>

            <section className="space-y-4 rounded-sm border border-line bg-surface p-4 md:col-span-2">
              {activeChannel ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                    <div>
                      <h2 className="font-display text-lg text-ink">
                        {activeChannel.name}
                      </h2>
                      {activeChannel.description ? (
                        <p className="text-[12px] text-ink-500">
                          {activeChannel.description}
                        </p>
                      ) : null}
                      {memberIds.length > 0 ? (
                        <p className="mt-0.5 text-[11px] text-ink-400">
                          {memberIds.length}{' '}
                          {memberIds.length === 1 ? 'member' : 'members'}
                          {memberPreview.length > 0
                            ? ` · ${memberPreview.join(', ')}`
                            : ''}
                          {remainingMembers > 0 ? ` +${remainingMembers} more` : ''}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {whatsappHref ? (
                        <a
                          href={whatsappHref}
                          target="_blank"
                          rel="noreferrer"
                          className={buttonVariants({ variant: 'primary', size: 'sm' })}
                        >
                          Open WhatsApp Group
                        </a>
                      ) : null}
                      {whatsappDigits ? (
                        <a
                          href={`https://wa.me/${whatsappDigits}`}
                          target="_blank"
                          rel="noreferrer"
                          className={buttonVariants({ variant: 'outline', size: 'sm' })}
                        >
                          WhatsApp Support
                        </a>
                      ) : null}
                    </div>
                  </div>

                  <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
                    {messageError ? (
                      <InlineError
                        title="Messages could not be loaded"
                        description="The channel is intact; only this page of messages failed to arrive."
                        retryHref={
                          activeChannel ? `/chat?channel=${activeChannel.id}` : '/chat'
                        }
                      />
                    ) : messageList.length === 0 ? (
                      <p className="py-6 text-center text-[12px] text-ink-400">
                        No messages yet. Say hello.
                      </p>
                    ) : (
                      messageList.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px]"
                        >
                          <p className="text-[11px] font-medium text-ink-500">
                            {names.get(m.sender_id) ?? 'Member'} · {istTime(m.created_at)}
                          </p>
                          <p className="mt-0.5 whitespace-pre-wrap text-ink">{m.body}</p>
                        </div>
                      ))
                    )}
                  </div>

                  <SendMessageForm channelId={activeChannel.id} canPost={canPost} />
                </>
              ) : (
                <p className="py-10 text-center text-[13px] text-ink-400">
                  Create a channel or WhatsApp group bridge to start chatting.
                </p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
