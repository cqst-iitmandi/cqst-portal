'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { queueAndSendEmail } from '@/server/email/queue'
import {
  allActiveRecipients,
  byEmail,
  chairRecipients,
  groupMemberRecipients,
  officeRecipients,
  profileRecipient,
  roleRecipients,
} from '@/server/email/recipients'

import { actionEmailOrg } from './email-org'
import type { PortalRecipient } from '@/server/email/types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const createItemSchema = z
  .object({
    itemType: z.enum(['holiday', 'deadline', 'exam', 'notice']),
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(2000).optional(),
    startsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD.'),
    endsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD.'),
    targetGroupId: z.string().regex(UUID).optional(),
    targetRoles: z.array(z.string()).default([]),
    notifyEmail: z.boolean().default(true),
  })
  .refine((v) => v.endsOn >= v.startsOn, {
    message: 'End date must be on or after start date.',
    path: ['endsOn'],
  })

/**
 * Who an academic-calendar notice reaches: the selected research group (with
 * its guide), the selected role grants plus the live office/chair seats, or
 * every active member.
 *
 * Seat resolution is shared with workflow mail, so a seat transfer moves
 * calendar notices as well (audit 06 H7); the local `user_roles` query this
 * replaced kept mailing the previous holder.
 */
async function academicCalendarRecipients(
  groupId: string | null,
  roles: readonly RoleKey[],
  orgId: string | null,
): Promise<PortalRecipient[]> {
  if (groupId) {
    const admin = createAdminClient()
    const groupQuery = admin
      .from('prof_groups')
      .select('advisor_id')
      .eq('id', groupId)
    const { data: group } = await (orgId
      ? groupQuery.eq('org_id', orgId)
      : groupQuery
    ).maybeSingle()

    // A research group in another org is not a valid audience (0081): do not
    // mail its members from this org's calendar.
    if (!group) return []

    const [members, guide] = await Promise.all([
      groupMemberRecipients(groupId),
      profileRecipient(group.advisor_id ?? null),
    ])

    return byEmail([...members, ...(guide ? [guide] : [])])
  }

  if (roles.length > 0) {
    const [grants, seats] = await Promise.all([
      roleRecipients(roles),
      Promise.all([
        roles.includes('office') ? officeRecipients() : [],
        roles.includes('chair') ? chairRecipients() : [],
      ]),
    ])

    return byEmail([...grants, ...seats.flat()])
  }

  return allActiveRecipients()
}

export async function createAcademicCalendarItemAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])) {
    return { ok: false, message: 'Only the office or chair can manage the academic calendar.' }
  }

  const parsed = createItemSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid calendar item.' }
  }

  const validRoles = parsed.data.targetRoles.filter(isRoleKey)
  const supabase = await createClient()

  // A group target must be in the caller's org; `prof_groups` is RLS-scoped, so
  // another org's id resolves to nothing (0081).
  if (parsed.data.targetGroupId) {
    const { data: target } = await supabase
      .from('prof_groups')
      .select('id')
      .eq('id', parsed.data.targetGroupId)
      .maybeSingle()

    if (!target) {
      return { ok: false, message: 'Choose a research group in your organisation.' }
    }
  }

  const { data, error } = await supabase
    .from('academic_calendar_items')
    .insert({
      item_type: parsed.data.itemType,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      starts_on: parsed.data.startsOn,
      ends_on: parsed.data.endsOn,
      target_group_id: parsed.data.targetGroupId ?? null,
      target_roles: validRoles,
      notify_email: parsed.data.notifyEmail,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not save academic calendar item.' }
  }

  if (parsed.data.notifyEmail) {
    try {
      const recipients = await academicCalendarRecipients(
        parsed.data.targetGroupId ?? null,
        validRoles,
        session.orgId,
      )

      if (recipients.length > 0) {
        // The item is written into the caller's active org.
        const mail = await actionEmailOrg({ orgId: session.orgId })
        await queueAndSendEmail({
          to: recipients,
          subject: `[${mail.org.shortName} Academic ${parsed.data.itemType.toUpperCase()}] ${parsed.data.title}`,
          template: 'academic-calendar',
          entityType: 'academic_calendar_item',
          entityId: data.id,
          orgId: mail.orgId,
          text: `${parsed.data.title} (${parsed.data.startsOn} to ${parsed.data.endsOn})\n\n${parsed.data.description ?? ''}\n\nCalendar: ${env.appUrl}/calendar/academic`,
          html: `<p><strong>${escapeHtml(parsed.data.title)}</strong> (${parsed.data.startsOn} to ${parsed.data.endsOn})</p>${parsed.data.description ? `<p>${escapeHtmlMultiline(parsed.data.description)}</p>` : ''}<p><a href="${env.appUrl}/calendar/academic">View Academic Calendar</a></p>`,
        })
      }
    } catch {
      // Notification is best-effort.
    }
  }

  revalidatePath('/calendar')
  revalidatePath('/calendar/academic')
  return { ok: true, id: data.id }
}
