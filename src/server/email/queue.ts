import 'server-only'

import { randomUUID } from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'
import type { Json } from '@/types/database'
import { getEmailProvider } from './index'
import type { EmailAddress } from './types'

export interface QueueEmailInput {
  to: EmailAddress[]
  subject: string
  text: string
  html: string
  template?: string
  entityType?: string
  entityId?: string
  /**
   * Store a redacted copy in `email_outbox`. Used for OTP mail, where the code
   * must not be readable by another role through the mail ledger.
   */
  redactPayload?: boolean
}

/**
 * Persists an outbound message in `email_outbox` and attempts immediate
 * delivery when an email provider is configured. If immediate delivery fails
 * or credentials are absent, the row remains queued/failed for `/api/cron/dispatch`.
 */
export async function queueAndSendEmail(input: QueueEmailInput): Promise<{
  queued: boolean
  sent: boolean
  outboxIds: number[]
}> {
  if (input.to.length === 0) {
    return { queued: false, sent: false, outboxIds: [] }
  }

  const admin = createAdminClient()
  const outboxIds: number[] = []
  let anySent = false

  const payload: Json = {
    text: input.redactPayload ? '[redacted: sensitive message]' : input.text,
    html: input.redactPayload ? '[redacted: sensitive message]' : input.html,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
  }

  for (const recipient of input.to) {
    const { data: row } = await admin
      .from('email_outbox')
      .insert({
        to_email: recipient.email,
        subject: input.subject,
        template: input.template ?? 'notification',
        payload,
        status: 'queued',
      })
      .select('id')
      .maybeSingle()

    if (row?.id) outboxIds.push(row.id)
  }

  const mailConfigured = Boolean(
    (env.gmailUser && env.gmailAppPassword) ||
      (env.gmailUser && env.gmailOauthClientId && env.gmailOauthRefreshToken) ||
      (env.smtpHost && env.smtpUser && env.smtpPassword),
  )

  if (!mailConfigured) {
    return { queued: outboxIds.length > 0, sent: false, outboxIds }
  }

  try {
    const provider = getEmailProvider()
    const result = await provider.send({
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    })

    if (result.ok) {
      anySent = true
      if (outboxIds.length > 0) {
        await admin
          .from('email_outbox')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            claimed_at: null,
            claimed_by: null,
          })
          .in('id', outboxIds)
      }
    } else if (outboxIds.length > 0) {
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          last_error: result.error ?? 'Send failed',
          attempts: 1,
        })
        .in('id', outboxIds)
    }
  } catch (err) {
    if (outboxIds.length > 0) {
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          last_error: err instanceof Error ? err.message.slice(0, 500) : 'Send error',
          attempts: 1,
        })
        .in('id', outboxIds)
    }
  }

  return { queued: outboxIds.length > 0, sent: anySent, outboxIds }
}

/**
 * Drains queued/retryable rows from `email_outbox` in batches.
 * Used by `/api/cron/dispatch`.
 */
export async function processEmailOutbox(limit = 20): Promise<{
  processed: number
  sent: number
  failed: number
}> {
  const admin = createAdminClient()
  const nowIso = new Date().toISOString()
  const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`

  // Return abandoned leases to the retry pool. Without this a crash after the
  // claim left rows in `sending` for ever, because neither select branch ever
  // looks at them again.
  await admin
    .from('email_outbox')
    .update({ status: 'failed', claimed_at: null, last_error: 'lease expired' })
    .eq('status', 'sending')
    .lt('claimed_at', new Date(Date.now() - 10 * 60_000).toISOString())

  const { data: rows } = await admin
    .from('email_outbox')
    .select('id, to_email, subject, payload, attempts')
    .in('status', ['queued', 'failed'])
    .lt('attempts', 5)
    .lte('scheduled_for', nowIso)
    .order('scheduled_for', { ascending: true })
    .limit(limit)

  const batch = rows ?? []
  if (batch.length === 0) {
    return { processed: 0, sent: 0, failed: 0 }
  }

  const provider = getEmailProvider()
  let sent = 0
  let failed = 0

  for (const row of batch) {
    const nextAttempt = (row.attempts ?? 0) + 1

    // Claim atomically: only the worker whose update matches a still-claimable
    // row owns it. Two overlapping cron runs can no longer double-send.
    const { data: claimed } = await admin
      .from('email_outbox')
      .update({
        status: 'sending',
        attempts: nextAttempt,
        claimed_at: nowIso,
        claimed_by: workerId,
      })
      .eq('id', row.id)
      .in('status', ['queued', 'failed'])
      .select('id')
      .maybeSingle()

    if (!claimed) continue

    const payloadObj =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, Json | undefined>)
        : {}
    const text = typeof payloadObj.text === 'string' ? payloadObj.text : ''
    const html = typeof payloadObj.html === 'string' ? payloadObj.html : `<p>${text}</p>`

    try {
      const result = await provider.send({
        to: [{ email: row.to_email }],
        subject: row.subject,
        text,
        html,
      })

      if (result.ok) {
        sent += 1
        await admin
          .from('email_outbox')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            claimed_at: null,
            claimed_by: null,
          })
          .eq('id', row.id)
      } else {
        failed += 1
        await admin
          .from('email_outbox')
          .update({
            status: 'failed',
            last_error: result.error ?? 'Provider rejected message',
            claimed_at: null,
            claimed_by: null,
          })
          .eq('id', row.id)
      }
    } catch (err) {
      failed += 1
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          last_error: err instanceof Error ? err.message.slice(0, 500) : 'Unknown error',
          claimed_at: null,
          claimed_by: null,
        })
        .eq('id', row.id)
    }
  }

  return { processed: batch.length, sent, failed }
}
