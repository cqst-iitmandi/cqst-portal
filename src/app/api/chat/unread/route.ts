import type { NextRequest } from 'next/server'

import { requestMatchesEtag, unreadCountEtag } from '@/lib/notification-bell'
import { createClient } from '@/lib/supabase/server'
import { readChatUnreadTotal } from '@/server/queries/chat-unread'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The Chat nav badge's unread total, as a cacheable GET
 * (docs/CHAT_TEAMS_REWRITE.md §7).
 *
 * The count is `app.chat_unread_count(channel)` summed over the caller's
 * visible channels (0078 §3), so a private channel the caller cannot see can
 * never contribute, and nothing is counted from another person's read state.
 * The handler adds no role branch: the policies decide who sees which channel.
 *
 * `ETag`/`304` makes a one-minute poll cheap — an unchanged count costs headers
 * only — and the tag carries a fingerprint of the user id as well as the count,
 * so no shared cache can validate one person's tag against another's body. The
 * response is `private` and must revalidate, never `no-store`, which would
 * forbid storing the validator and defeat the 304.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    // Anonymous callers get no count at all: the badge only renders inside the
    // signed-in shell, and an unauthenticated number would be meaningless.
    if (!user) return emptyResponse(401)

    const count = await readChatUnreadTotal(supabase, user.id)

    // A failed read must not look like "nothing unread": the badge keeps its
    // last known value and the next tick retries.
    if (count === null) return emptyResponse(503)

    const etag = unreadCountEtag(user.id, count)
    const headers: Record<string, string> = {
      etag,
      // `private`: the body is per-person. `no-cache`: a stored copy must be
      // revalidated, which is exactly the 304 path. `Vary: Cookie` keeps an
      // intermediary from mixing two sessions.
      'cache-control': 'private, no-cache, max-age=0, must-revalidate',
      vary: 'Cookie',
    }

    if (requestMatchesEtag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers })
    }

    return Response.json(
      { ok: true, count },
      {
        status: 200,
        headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
      },
    )
  } catch (error) {
    // A cookie/session read or the client itself can throw (Supabase
    // unreachable, a rotated key, a fresh deploy without env). That is a read
    // failure: 503 with no body, never a 500 page that leaks a stack trace.
    console.error(
      'chat unread unavailable:',
      error instanceof Error ? error.message : error,
    )
    return emptyResponse(503)
  }
}

/** Headers for answers that carry no count: never cached, never shared. */
function emptyResponse(status: number): Response {
  return new Response(null, {
    status,
    headers: { 'cache-control': 'no-store', vary: 'Cookie' },
  })
}
