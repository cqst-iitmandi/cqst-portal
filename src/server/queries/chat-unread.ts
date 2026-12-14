import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import { normaliseUnreadCount } from '@/lib/chat/unread'
import { cacheKey, cacheGetJson, cacheSetJson } from '@/server/cache'
import { createClient } from '@/lib/supabase/server'
import type { Database } from '@/types/database'

/**
 * The nav badge's unread total (0078 §3, docs/CHAT_TEAMS_REWRITE.md §7).
 *
 * The number is the sum of `app.chat_unread_count(channel)` over the channels
 * this person can see. Visibility stays a database decision: the channel list is
 * read on the request-scoped client, so `chat_channels_select`
 * (`app.can_view_chat_channel`) drops every channel the caller is not entitled
 * to, and the per-channel helper applies the same rule to the messages (own
 * rows, soft-deleted rows and anything at or before `last_read_at` are out).
 *
 * Each channel costs one RPC, so the list is bounded: a badge is a hint, not an
 * audit. Past the limit it under-reports rather than turning a one-minute poll
 * into a fan-out of hundreds of reads.
 */
export const CHAT_UNREAD_CHANNEL_LIMIT = 50

/**
 * `app.chat_unread_count` arrives with migration 0078, which also regenerates
 * the hand-written `Database` type. Until that lands the call is narrowed
 * locally instead of editing a shared type file from this branch.
 */
interface ChatUnreadRpcClient {
  rpc(
    fn: 'chat_unread_count',
    args: { p_channel: string },
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>
}

/**
 * The total on a client that is already authenticated.
 *
 * `null` means "the read failed" and must never be rendered as zero: a badge
 * that silently reports nothing hides messages. The route turns it into a 503;
 * the layout leaves the badge unset and the client retries on its next tick.
 */
export async function readChatUnreadTotal(
  supabase: SupabaseClient<Database>,
  userId?: string,
): Promise<number | null> {
  // A badge may be a few seconds stale; it may never be the reason a poll
  // costs one RPC per channel across every open tab.
  const key = userId ? cacheKey('chat-unread', userId) : null
  if (key) {
    const hit = await cacheGetJson<number>(key)
    if (typeof hit === 'number') return normaliseUnreadCount(hit)
  }

  const total = await readChatUnreadTotalUncached(supabase)
  if (key && total !== null) await cacheSetJson(key, total, 10)
  return total
}

async function readChatUnreadTotalUncached(
  supabase: SupabaseClient<Database>,
): Promise<number | null> {
  const { data: channels, error } = await supabase
    .from('chat_channels')
    .select('id')
    .order('created_at', { ascending: false })
    .limit(CHAT_UNREAD_CHANNEL_LIMIT)

  if (error) return null

  const ids = (channels ?? []).map((channel) => channel.id)
  if (ids.length === 0) return 0

  const rpc = supabase as unknown as ChatUnreadRpcClient
  const results = await Promise.all(
    ids.map((channel) => rpc.rpc('chat_unread_count', { p_channel: channel })),
  )

  let total = 0
  for (const result of results) {
    if (result.error) return null
    // Shared with the rail and the query layer: `null`/`NaN`/a negative SQL
    // answer is not a count, and the sum is clamped to the same ceiling.
    total += normaliseUnreadCount(result.data)
  }

  return normaliseUnreadCount(total)
}

/**
 * The layout's first-paint total, so the badge is correct before the client
 * polls. `null` when the read fails (including a deploy where 0078 has not been
 * applied yet), never a fabricated `0`.
 */
export async function loadChatUnreadTotal(): Promise<number | null> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return null
    return await readChatUnreadTotal(supabase, user.id)
  } catch {
    return null
  }
}
