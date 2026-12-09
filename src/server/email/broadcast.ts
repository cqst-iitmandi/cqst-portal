import type { EmailAddress, OutboundMessage } from './types'

/**
 * Group communication.
 *
 * Reminders, announcements and digests are *one* email with the audience in a
 * single header — not one message per person. That keeps the mailbox's daily
 * quota intact and gives every recipient the same message id, which matters
 * for threading and for the correspondence record.
 *
 * Privacy note: `cc` exposes every address to every recipient. For an internal
 * institute list that is usually acceptable, but a student cohort may not want
 * their addresses shared. The `privacy` switch defaults to `cc` because that is
 * the requested behaviour; set it to `bcc` for anything sensitive.
 */

export interface BroadcastInput {
  subject: string
  html: string
  text: string
  recipients: EmailAddress[]
  /**
   * `cc` (default) or `bcc`. BCC delivers the same message without disclosing
   * the audience.
   */
  privacy?: 'cc' | 'bcc'
  /**
   * When set, every message is addressed To this mailbox and the audience goes
   * into Cc/Bcc. Useful for announcements, where no single member should be the
   * addressee.
   */
  fixedTo?: EmailAddress
  replyTo?: EmailAddress
  headers?: Record<string, string>
  /**
   * Gmail accepts roughly 100 recipients per message. 90 leaves headroom for
   * the fixed To and any Cc duplication.
   */
  maxRecipientsPerMessage?: number
}

const DEFAULT_MAX_RECIPIENTS = 90

export function dedupeRecipients(
  recipients: readonly EmailAddress[],
): EmailAddress[] {
  const seen = new Set<string>()
  const result: EmailAddress[] = []

  for (const recipient of recipients) {
    const email = recipient.email.trim().toLowerCase()
    if (!email || !email.includes('@')) continue
    if (seen.has(email)) continue
    seen.add(email)
    result.push({ email, ...(recipient.name ? { name: recipient.name } : {}) })
  }

  return result
}

/**
 * Builds one or more messages covering the audience. More than one is returned
 * only when the audience exceeds the per-message recipient cap.
 */
export function buildBroadcastMessages(input: BroadcastInput): OutboundMessage[] {
  const privacy = input.privacy ?? 'cc'
  const audience = dedupeRecipients(input.recipients)

  if (audience.length === 0) {
    throw new Error('A group message needs at least one recipient.')
  }

  const cap = Math.max(1, input.maxRecipientsPerMessage ?? DEFAULT_MAX_RECIPIENTS)
  const chunks = chunk(audience, cap)

  return chunks.map((chunk) => {
    const headers: Record<string, string> = {
      // Marks the message as bulk so auto-responders and our own loop guard
      // leave it alone.
      Precedence: 'bulk',
      ...input.headers,
    }

    if (input.fixedTo) {
      return {
        to: [input.fixedTo],
        ...(privacy === 'cc'
          ? { cc: chunk }
          : { bcc: chunk }),
        subject: input.subject,
        html: input.html,
        text: input.text,
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        headers,
      }
    }

    const [first, ...rest] = chunk
    if (!first) {
      throw new Error('Empty recipient chunk — this should be unreachable.')
    }

    return {
      to: [first],
      ...(privacy === 'cc' ? { cc: rest } : { bcc: rest }),
      subject: input.subject,
      html: input.html,
      text: input.text,
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      headers,
    }
  })
}

/** Total recipients across the messages, for logging and quota accounting. */
export function recipientCount(messages: readonly OutboundMessage[]): number {
  return messages.reduce(
    (total, message) =>
      total +
      message.to.length +
      (message.cc?.length ?? 0) +
      (message.bcc?.length ?? 0),
    0,
  )
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}
