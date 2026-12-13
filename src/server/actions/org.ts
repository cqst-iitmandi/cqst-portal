'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { getSession } from '@/server/auth/session'
import { setActiveOrg } from '@/lib/org'

const codeSchema = z
  .string()
  .trim()
  .min(2, 'Choose a valid organisation.')
  .max(24, 'Choose a valid organisation.')
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/, 'Choose a valid organisation.')

/**
 * Switch the org the person is working in.
 *
 * The code is re-resolved against the caller's active memberships (`setActiveOrg`)
 * and the **org id** is stored; the next request carries it as `x-org-id`, which
 * `app.active_org_id()` (0061) validates against membership before it scopes a
 * write or defaulted `org_id`. A code the person does not belong to is rejected
 * without revealing whether the org exists, and an unauthenticated call never
 * reaches the cookie write.
 *
 * The layout revalidation plus the switcher's `router.refresh()` drop every
 * server-rendered surface that was painted for the previous org.
 */
export async function setActiveOrgAction(
  code: string,
): Promise<{ ok: boolean; message?: string }> {
  const parsed = codeSchema.safeParse(code)
  if (!parsed.success) {
    return { ok: false, message: 'Choose a valid organisation.' }
  }

  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Sign in again to switch organisation.' }
  }

  const result = await setActiveOrg(parsed.data)
  if (!result.ok) {
    return { ok: false, message: result.message }
  }

  revalidatePath('/', 'layout')
  return { ok: true }
}
