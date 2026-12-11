'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { notifyUsersPush } from '@/server/push/send'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Only the two WhatsApp URL shapes we can safely render as an href. Anything
 * else (including `javascript:`) is rejected at the boundary rather than being
 * stored and escaped later.
 */
const WHATSAPP_LINK = /^https:\/\/(?:chat\.whatsapp\.com|wa\.me)\/[^\s"'<>]+$/i
const WHATSAPP_NUMBER = /^\+?\d{7,15}$/

const createChannelSchema = z.object({
  channelType: z.enum(['group', 'whatsapp_bridge', 'support', 'direct']).default('group'),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional(),
  groupId: z.string().regex(UUID, 'Invalid research group.').optional(),
  whatsappGroupLink: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((value) => (value ? value : null))
    .refine(
      (value) => value === null || WHATSAPP_LINK.test(value),
      'Use a https://chat.whatsapp.com/... or https://wa.me/... link.',
    ),
  whatsappNumber: z
    .string()
    .trim()
    .max(30)
    .optional()
    .transform((value) => (value ? value.replace(/[\s().-]/g, '') : null))
    .refine(
      (value) => value === null || WHATSAPP_NUMBER.test(value),
      'Enter a WhatsApp number in digits, with an optional leading +.',
    ),
  memberIds: z.array(z.string().regex(UUID, 'Invalid member.')).max(50).default([]),
})

const sendMessageSchema = z.object({
  channelId: z.string().regex(UUID),
  body: z.string().trim().min(1).max(4000),
})

/**
 * Removes a channel created moments ago when its member batch failed. There is
 * no DELETE policy on `chat_channels` (0027), so a user-scoped delete would
 * silently match zero rows; the service role is confined to this one id.
 */
async function deleteChannelForRollback(channelId: string): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { error } = await admin.from('chat_channels').delete().eq('id', channelId)
    if (error) {
      console.error('chat channel rollback failed:', error.message)
      return false
    }
    return true
  } catch (error) {
    console.error(
      'chat channel rollback failed:',
      error instanceof Error ? error.message : error,
    )
    return false
  }
}

export async function createChatChannelAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = createChannelSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid channel.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('chat_channels')
    .insert({
      channel_type: parsed.data.channelType,
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      group_id: parsed.data.groupId ?? null,
      whatsapp_group_link: parsed.data.whatsappGroupLink,
      whatsapp_number: parsed.data.whatsappNumber,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not create channel.' }
  }

  // The creator is enrolled by the database trigger, so re-adding them here would
  // trip the unique constraint. Dedupe as well: a repeated id in the payload is
  // harmless but would fail the batch insert.
  const memberIds = [...new Set(parsed.data.memberIds)].filter((id) => id !== session.id)

  if (memberIds.length > 0) {
    const { error: memberError } = await supabase.from('chat_channel_members').insert(
      memberIds.map((userId) => ({
        channel_id: data.id,
        user_id: userId,
        added_by: session.id,
      })),
    )

    if (memberError) {
      console.error('chat channel member insert failed:', memberError.message)

      // Compensating cleanup. `chat_channels` has no DELETE policy (0027), so a
      // user-scoped delete would match zero rows without an error; the service
      // role is used only to remove the row this action just inserted.
      const rolledBack = await deleteChannelForRollback(data.id)

      if (!rolledBack) {
        return {
          ok: false,
          message:
            'The channel was created, but its members could not be added, and the channel could not be rolled back. Ask office or a super admin to remove it, then try again.',
        }
      }

      return {
        ok: false,
        message:
          'Could not add the selected members, so the channel was not created. Please try again.',
      }
    }
  }

  revalidatePath('/chat')
  return { ok: true, id: data.id }
}

export async function sendChatMessageAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = sendMessageSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid message.' }
  }

  const supabase = await createClient()
  const { error } = await supabase.from('chat_messages').insert({
    channel_id: parsed.data.channelId,
    sender_id: session.id,
    body: parsed.data.body,
  })

  if (error) return { ok: false, message: error.message }

  // Chat is deliberately email-free: members get a push (and the in-app
  // channel), never a mail per message.
  try {
    const admin = createAdminClient()
    const [{ data: members }, { data: channel }] = await Promise.all([
      admin
        .from('chat_channel_members')
        .select('user_id')
        .eq('channel_id', parsed.data.channelId),
      supabase
        .from('chat_channels')
        .select('name')
        .eq('id', parsed.data.channelId)
        .maybeSingle(),
    ])

    const recipients = (members ?? [])
      .map((member) => member.user_id)
      .filter((userId) => userId !== session.id)

    if (recipients.length > 0) {
      await notifyUsersPush(recipients, {
        title: channel?.name ?? 'New chat message',
        body: `${session.fullName}: ${parsed.data.body.slice(0, 120)}`,
        url: '/chat',
        tag: `chat-${parsed.data.channelId}`,
      })
    }
  } catch {
    // Push is best-effort; the message is already stored.
  }

  revalidatePath('/chat')
  return { ok: true }
}
