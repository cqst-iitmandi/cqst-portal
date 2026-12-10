import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const subscriptionSchema = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({
    p256dh: z.string().min(20).max(512),
    auth: z.string().min(8).max(256),
  }),
})

const deleteSchema = z.object({
  endpoint: z.url().max(2048),
})

/**
 * Stores this device's push subscription for the signed-in active user.
 *
 * The endpoint is unique across the table, so a re-subscribe (or the same
 * browser signing in as someone else) updates the row instead of duplicating
 * it. After verifying `auth.getUser()` and `profiles.status === 'active'`,
 * the upsert uses the admin client so shared-browser endpoints can transfer
 * ownership without tripping `push_update_own` RLS.
 */
export async function POST(request: Request): Promise<Response> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('status')
    .eq('id', user.id)
    .maybeSingle()

  if (profile?.status !== 'active') {
    return Response.json(
      { ok: false, error: 'Only active accounts can subscribe to push notifications.' },
      { status: 403 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON.' }, { status: 400 })
  }

  const parsed = subscriptionSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: 'Invalid subscription.' },
      { status: 422 },
    )
  }

  const admin = createAdminClient()
  const { error } = await admin.from('push_subscriptions').upsert(
    {
      user_id: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      user_agent: request.headers.get('user-agent')?.slice(0, 400) ?? null,
      last_seen_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' },
  )

  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 400 })
  }

  return Response.json({ ok: true })
}

/** Removes this device's subscription (used when notifications are turned off). */
export async function DELETE(request: Request): Promise<Response> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('status')
    .eq('id', user.id)
    .maybeSingle()

  if (profile?.status !== 'active') {
    return Response.json(
      { ok: false, error: 'Only active accounts can manage push subscriptions.' },
      { status: 403 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON.' }, { status: 400 })
  }

  const parsed = deleteSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ ok: false, error: 'Endpoint required.' }, { status: 422 })
  }

  const { error } = await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', user.id)
    .eq('endpoint', parsed.data.endpoint)

  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 400 })
  }

  return Response.json({ ok: true })
}
