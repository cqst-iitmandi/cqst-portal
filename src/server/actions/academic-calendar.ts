'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import { hasAnyRole, isRoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { queueAndSendEmail } from '@/server/email/queue'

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
      const admin = createAdminClient()
      const recipientEmails = new Map<string, string>()

      if (parsed.data.targetGroupId) {
        const [{ data: group }, { data: members }] = await Promise.all([
          admin
            .from('prof_groups')
            .select('advisor_id')
            .eq('id', parsed.data.targetGroupId)
            .maybeSingle(),
          admin
            .from('profiles')
            .select('email, full_name')
            .eq('group_id', parsed.data.targetGroupId)
            .eq('status', 'active'),
        ])
        for (const m of members ?? []) recipientEmails.set(m.email, m.full_name)
        if (group?.advisor_id) {
          const { data: adv } = await admin
            .from('profiles')
            .select('email, full_name')
            .eq('id', group.advisor_id)
            .maybeSingle()
          if (adv?.email) recipientEmails.set(adv.email, adv.full_name)
        }
      } else if (validRoles.length > 0) {
        const { data: roleRows } = await admin
          .from('user_roles')
          .select('user_id')
          .in('role_key', validRoles)
        const ids = [...new Set((roleRows ?? []).map((r) => r.user_id))]
        if (ids.length > 0) {
          const { data: profiles } = await admin
            .from('profiles')
            .select('email, full_name')
            .in('id', ids)
            .eq('status', 'active')
          for (const p of profiles ?? []) recipientEmails.set(p.email, p.full_name)
        }
      } else {
        const { data: profiles } = await admin
          .from('profiles')
          .select('email, full_name')
          .eq('status', 'active')
          .limit(300)
        for (const p of profiles ?? []) recipientEmails.set(p.email, p.full_name)
      }

      const to = [...recipientEmails.entries()].map(([email, name]) => ({ email, name }))
      if (to.length > 0) {
        await queueAndSendEmail({
          to,
          subject: `[CQST Academic ${parsed.data.itemType.toUpperCase()}] ${parsed.data.title}`,
          template: 'academic-calendar',
          entityType: 'academic_calendar_item',
          entityId: data.id,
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
