import type { NextRequest } from 'next/server'

import { requestMatchesEtag, unreadCountEtag } from '@/lib/notification-bell'
import { createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The bell's unread count, as a cacheable GET (audit 08 §15).
 *
 * Visibility is decided by the database, not by this handler: the read runs on
 * the request-scoped client, so `notifications_select` (0048) limits the
 * result to `app.can_access_portal()` and the caller's own rows. A blocked
 * account, a scholar, an office seat and a super_admin all get the same answer
 * because they all go through the same policy — no role branch is added here.
 *
 * `ETag`/`304` is what makes a one-minute poll cheap: an unchanged count costs
 * headers only, and the tag is per-person so no shared cache can cross the
 * streams. The response is `private` and must revalidate, never `no-store`
 * (which would forbid storing the validator and defeat the 304).
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    // Anonymous callers get no count at all; the shell only renders the bell
    // for a signed-in member.
    if (!user) {
      return new Response(null, {
        status: 401,
        headers: { 'cache-control': 'no-store', vary: 'Cookie' },
      })
    }

    const { count, error } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null)

    if (error) {
      // A failed read must not look like "nothing unread": the client keeps its
      // last known value and retries on the next tick.
      return new Response(null, {
        status: 503,
        headers: { 'cache-control': 'no-store', vary: 'Cookie' },
      })
    }

    const unread = count ?? 0
    const etag = unreadCountEtag(user.id, unread)

    const baseHeaders: Record<string, string> = {
      etag,
      // `private`: the body is per-person. `no-cache`: a stored copy must be
      // revalidated, which is exactly the 304 path. `Vary: Cookie` keeps an
      // intermediary from mixing two sessions.
      'cache-control': 'private, no-cache, max-age=0, must-revalidate',
      vary: 'Cookie',
    }

    if (requestMatchesEtag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers: baseHeaders })
    }

    return Response.json(
      { ok: true, count: unread },
      {
        status: 200,
        headers: { ...baseHeaders, 'content-type': 'application/json; charset=utf-8' },
      },
    )
  } catch (error) {
    // A cookie/session read can throw (Supabase unreachable, a rotated key, a
    // missing env in a fresh deploy). That is a read failure like any other:
    // 503 with no body, never a 500 page that leaks a stack trace, and never a
    // fabricated `count: 0` that would hide a notification.
    console.error(
      'unread count unavailable:',
      error instanceof Error ? error.message : error,
    )
    return new Response(null, {
      status: 503,
      headers: { 'cache-control': 'no-store', vary: 'Cookie' },
    })
  }
}
