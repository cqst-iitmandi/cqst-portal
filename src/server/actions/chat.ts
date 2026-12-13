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
 * silently match zero rows; the service role is confined to the row this action
 * just created, matched on `created_by` as well as `id`.
 */
async function deleteChannelForRollback(
  channelId: string,
  creatorId: string,
): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { error } = await admin
      .from('chat_channels')
      .delete()
      .eq('id', channelId)
      .eq('created_by', creatorId)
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

/**
 * Members of one channel who are active in the channel's org.
 *
 * The insert policy on `chat_channel_members` (0027) only asks whether the
 * caller may manage the channel, so a member row can name a person from another
 * org. The restrictive org policy stops them reading the channel, but the push
 * fan-out below is a service-role read and would still send them the message
 * preview (audit 09 F7). Filtering here keeps the notification inside the
 * tenant.
 */
async function channelPushRecipients(
  channelId: string,
  orgId: string | null,
  excludeUserId: string,
): Promise<string[]> {
  const admin = createAdminClient()

  const { data: members } = await admin
    .from('chat_channel_members')
    .select('user_id')
    .eq('channel_id', channelId)

  const candidates = (members ?? [])
    .map((member) => member.user_id)
    .filter((userId) => userId !== excludeUserId)

  if (!orgId || candidates.length === 0) return candidates

  const { data: orgMembers } = await admin
    .from('org_memberships')
    .select('user_id')
    .eq('org_id', orgId)
    .eq('status', 'active')
    .in('user_id', candidates)

  const inOrg = new Set((orgMembers ?? []).map((row) => row.user_id))
  return candidates.filter((userId) => inOrg.has(userId))
}

export async function createChatChannelAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  // A channel is written into the caller's active org (0060 restrictive
  // policy), so there must be one to write into before anything else happens.
  if (!session.orgId) {
    return { ok: false, message: 'Choose an organisation before creating a channel.' }
  }

  const parsed = createChannelSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid channel.' }
  }

  const admin = createAdminClient()

  // Every named member must be active in the channel's org; otherwise the row
  // is a dangling membership that only serves to leak a push.
  const requestedMembers = [...new Set(parsed.data.memberIds)].filter(
    (id) => id !== session.id,
  )

  if (requestedMembers.length > 0) {
    const { data: memberships } = await admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', session.orgId)
      .eq('status', 'active')
      .in('user_id', requestedMembers)

    const allowed = new Set((memberships ?? []).map((row) => row.user_id))
    if (requestedMembers.some((id) => !allowed.has(id))) {
      return {
        ok: false,
        message: 'Every member must be an active member of this organisation.',
      }
    }
  }

  // A group-linked channel is visible to that group, so the caller must be able
  // to see it (advisor or member), mirroring `app.can_view_chat_channel`.
  if (parsed.data.groupId) {
    const { data: group } = await admin
      .from('prof_groups')
      .select('id, advisor_id')
      .eq('id', parsed.data.groupId)
      .maybeSingle()

    if (!group) {
      return { ok: false, message: 'That research group does not exist.' }
    }

    if (group.advisor_id !== session.id) {
      const { data: profile } = await admin
        .from('profiles')
        .select('group_id')
        .eq('id', session.id)
        .maybeSingle()

      if (profile?.group_id !== group.id) {
        return {
          ok: false,
          message: 'You can only link a channel to a group you belong to.',
        }
      }
    }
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
    if (error) {
      console.error('chat channel insert failed:', error.code ?? 'unknown', error.message)
    }
    return { ok: false, message: 'Could not create the channel. Please try again.' }
  }

  // The creator is enrolled by the database trigger, so re-adding them here would
  // trip the unique constraint. Dedupe as well: a repeated id in the payload is
  // harmless but would fail the batch insert.
  const memberIds = requestedMembers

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
      const rolledBack = await deleteChannelForRollback(data.id, session.id)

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

  if (error) {
    console.error('chat message insert failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The message could not be sent. Please try again.' }
  }

  // Chat is deliberately email-free: members get a push (and the in-app
  // channel), never a mail per message. The recipient list is read with the
  // service role, so it is filtered to the sender's org before a body preview
  // leaves the tenant.
  try {
    const [{ data: channel }, recipients] = await Promise.all([
      supabase
        .from('chat_channels')
        .select('name')
        .eq('id', parsed.data.channelId)
        .maybeSingle(),
      channelPushRecipients(parsed.data.channelId, session.orgId, session.id),
    ])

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
