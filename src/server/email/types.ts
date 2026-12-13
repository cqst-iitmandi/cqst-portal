/**
 * Transport-neutral email contracts.
 *
 * Business code depends on these interfaces only; the Gmail adapter and any
 * future domain-verified adapter (Resend, Postmark, institutional SMTP) are
 * interchangeable (PLAN §4.1.10).
 */

export interface EmailAddress {
  email: string
  name?: string
}

/** A portal member resolved for delivery. */
export interface PortalRecipient {
  id: string
  email: string
  name: string
}

export interface EmailAttachment {
  filename: string
  content: Buffer
  contentType: string
}

export interface OutboundMessage {
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  html: string
  text: string
  replyTo?: EmailAddress
  headers?: Record<string, string>
  attachments?: EmailAttachment[]
}

export interface SendResult {
  ok: boolean
  providerId?: string
  error?: string
  /** True when the same message may be retried without change. */
  retryable?: boolean
}

export interface EmailProvider {
  readonly name: string
  send(message: OutboundMessage): Promise<SendResult>
}

export interface InboundAuthResult {
  spf?: string
  dkim?: string
  dmarc?: string
  spamScore?: number
}

export interface InboundMessage {
  /** RFC 5322 Message-ID, normally including angle brackets. */
  messageId: string
  inReplyTo?: string
  references: string[]
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  subject: string
  text: string
  html?: string
  attachments: Array<{
    filename: string
    content: Buffer
    contentType: string
    size: number
  }>
  raw: Buffer
  receivedAt: Date
  auth: InboundAuthResult
  headers: Record<string, string>
}

/**
 * IMAP position marker. `uidValidity` changes if the server renumbers the
 * mailbox; a stored cursor is discarded when it does, because the UIDs are no
 * longer comparable.
 */
export interface InboundCursor {
  uidValidity: string
  uidNext: number
}

export interface InboundProvider {
  readonly name: string
  fetchSince(
    cursor: InboundCursor | null,
    limit?: number,
  ): Promise<{ cursor: InboundCursor; messages: InboundMessage[] }>
}
