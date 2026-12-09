'use server'

import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { sha256Hex } from '@/lib/crypto'
import { canRaiseFor } from '@/lib/access'
import { getSession } from '@/server/auth/session'

/**
 * Bill submission.
 *
 * The browser posts one FormData containing the header fields, a JSON array of
 * line items, and one file per item under `receipt_<index>`. Everything is
 * re-validated here: the client's file type, size and amount are all untrusted.
 *
 * Uploads go to the private `receipts` bucket under the claimant's uid, so even
 * if a path were guessed, the storage policy denies another user's read.
 */

const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_ITEMS = 30

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
}

const itemSchema = z.object({
  description: z.string().trim().min(2).max(300),
  category: z
    .enum(['travel', 'accommodation', 'registration', 'food', 'local_transport', 'materials', 'other'])
    .default('other'),
  amount: z.coerce.number().positive().max(500_000),
})

const headerSchema = z.object({
  title: z.string().trim().min(3).max(200),
  purpose: z.string().trim().max(2000).optional(),
  incurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date'),
})

export type ClaimResult =
  | { ok: true; id: string; ref: string }
  | { ok: false; message: string }

/** Magic-byte check: an extension is not evidence of a file's type. */
function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return 'application/pdf'
  }
  return null
}

export async function createClaimAction(formData: FormData): Promise<ClaimResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }

  const supabase = await createClient()

  /*
   * Proxy entry. Only the office (or the super admin as controller) may raise a
   * bill for someone else, and it must carry a reason. A professor raises only
   * their own bills.
   */
  const onBehalfOfRaw = String(formData.get('onBehalfOf') ?? '').trim()
  const note = String(formData.get('raisedByNote') ?? '').trim()
  const isProxy = onBehalfOfRaw.length > 0 && onBehalfOfRaw !== session.id

  if (isProxy) {
    if (!canRaiseFor(session.roles)) {
      return { ok: false, message: 'You cannot raise a bill for another person.' }
    }
    if (note.length < 5) {
      return {
        ok: false,
        message: 'Say why you are raising this bill on their behalf.',
      }
    }
  }

  const claimantId = isProxy ? onBehalfOfRaw : session.id

  const header = headerSchema.safeParse({
    title: formData.get('title'),
    purpose: formData.get('purpose') ?? undefined,
    incurredOn: formData.get('incurredOn'),
  })

  if (!header.success) {
    return { ok: false, message: header.error.issues[0]?.message ?? 'Check the form.' }
  }

  let rawItems: unknown
  try {
    rawItems = JSON.parse(String(formData.get('items') ?? '[]'))
  } catch {
    return { ok: false, message: 'The line items could not be read.' }
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, message: 'Add at least one bill.' }
  }

  if (rawItems.length > MAX_ITEMS) {
    return { ok: false, message: `A claim can hold at most ${MAX_ITEMS} bills.` }
  }

  const items: Array<z.infer<typeof itemSchema>> = []

  for (const [index, candidate] of rawItems.entries()) {
    const parsed = itemSchema.safeParse(candidate)
    if (!parsed.success) {
      return {
        ok: false,
        message: `Bill ${index + 1}: ${parsed.error.issues[0]?.message ?? 'invalid entry'}`,
      }
    }

    const file = formData.get(`receipt_${index}`)
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, message: `Bill ${index + 1} needs a receipt.` }
    }
    if (file.size > MAX_FILE_BYTES) {
      return { ok: false, message: `Bill ${index + 1}: the receipt is over 10 MB.` }
    }

    items.push(parsed.data)
  }

  const { data: claim, error: claimError } = await supabase
    .from('claims')
    .insert({
      claimant_id: claimantId,
      raised_by: session.id,
      on_behalf_of: claimantId,
      raised_by_note: isProxy ? note : null,
      title: header.data.title,
      purpose: header.data.purpose ?? null,
      incurred_on: header.data.incurredOn,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
    })
    .select('id, ref')
    .single()

  if (claimError || !claim) {
    return { ok: false, message: claimError?.message ?? 'Could not create the claim.' }
  }

  const uploaded: string[] = []

  try {
    for (const [index, item] of items.entries()) {
      const file = formData.get(`receipt_${index}`) as File
      const buffer = Buffer.from(await file.arrayBuffer())
      const mime = sniffMime(buffer)

      if (!mime) {
        throw new Error(`Bill ${index + 1}: the receipt must be a JPEG, PNG or PDF.`)
      }

      const extension = MIME_EXTENSION[mime]
      const path = `${session.id}/${claim.id}/${randomUUID()}.${extension}`

      const { error: uploadError } = await supabase.storage
        .from('receipts')
        .upload(path, buffer, { contentType: mime, upsert: false })

      if (uploadError) {
        throw new Error(`Bill ${index + 1}: upload failed.`)
      }

      uploaded.push(path)

      const { error: itemError } = await supabase.from('claim_items').insert({
        claim_id: claim.id,
        description: item.description,
        category: item.category,
        amount: item.amount,
        receipt_path: path,
        receipt_mime: mime,
        receipt_size: buffer.byteLength,
        receipt_sha256: sha256Hex(buffer),
      })

      if (itemError) throw new Error(`Bill ${index + 1}: could not be saved.`)
    }
  } catch (error) {
    // Leave nothing half-written: remove the claim (items cascade) and the files.
    await supabase.from('claims').delete().eq('id', claim.id)
    if (uploaded.length > 0) {
      await supabase.storage.from('receipts').remove(uploaded)
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'The claim could not be saved.',
    }
  }

  return { ok: true, id: claim.id, ref: claim.ref ?? claim.id }
}
