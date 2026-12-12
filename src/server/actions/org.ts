'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { setActiveOrg } from '@/lib/org'

const codeSchema = z
  .string()
  .trim()
  .min(2, 'Choose a valid organisation.')
  .max(24, 'Choose a valid organisation.')
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/, 'Choose a valid organisation.')

/**
 * Switch the org the portal chrome renders.
 *
 * Presentation only: the accepted code is re-resolved against the caller's
 * active memberships (`setActiveOrg`), and Postgres still scopes every read and
 * write through RLS. A code the person does not belong to is rejected without
 * revealing whether the org exists.
 */
export async function setActiveOrgAction(
  code: string,
): Promise<{ ok: boolean; message?: string }> {
  const parsed = codeSchema.safeParse(code)
  if (!parsed.success) {
    return { ok: false, message: 'Choose a valid organisation.' }
  }

  const result = await setActiveOrg(parsed.data)
  if (!result.ok) {
    return { ok: false, message: result.message }
  }

  revalidatePath('/', 'layout')
  return { ok: true }
}
