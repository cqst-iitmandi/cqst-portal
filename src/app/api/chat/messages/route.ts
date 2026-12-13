import type { NextRequest } from 'next/server'

import { createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

/**
 * A one-row cursor for the chat poll.
 *
 * The old client called `router.refresh()` every 6 s, which re-rendered the
 * whole server tree (5 queries plus the layout) whether or not anything had
 * changed (audit 08 §16). This endpoint answers "is there a newer message?"
 * from a single indexed read and lets the client refresh only on a change.
 *
 * Authenticated through the user's own client so the `chat_messages` RLS
 * policy decides whether the channel is visible: a guessed id returns empty,
 * not an error.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const channel = request.nextUrl.searchParams.get('channel') ?? ''
  if (!UUID.test(channel)) {
    return json({ ok: false, error: 'Unknown channel.' }, 400)
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) return json({ ok: false, error: 'Unauthorized.' }, 401)

  const { data, error } = await supabase
    .from('chat_messages')
    .select('created_at')
    .eq('channel_id', channel)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    return json({ ok: false, error: 'Chat cursor unavailable.' }, 503)
  }

  return json({ ok: true, latest: data?.created_at ?? null })
}
