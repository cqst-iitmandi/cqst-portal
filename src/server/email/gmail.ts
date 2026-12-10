import 'server-only'

import { ImapFlow } from 'imapflow'
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser'
import { createTransport, type Transporter } from 'nodemailer'

import { env } from '@/lib/env'
import { sha256Hex } from '@/lib/crypto'

import {
  parseAuthenticationResults,
  type ParsedAuthenticationResults,
} from './auth-results'
import type {
  EmailAddress,
  EmailProvider,
  InboundAuthResult,
  InboundCursor,
  InboundMessage,
  InboundProvider,
  OutboundMessage,
  SendResult,
} from './types'

export { parseAuthenticationResults }
export type { ParsedAuthenticationResults }

/** Gmail's SMTP endpoint. Hard-coded: the launch transport is fixed. */
const SMTP_HOST = 'smtp.gmail.com'
const SMTP_PORT = 465

/** Gmail's IMAP endpoint (PLAN §4.1.10). */
const IMAP_HOST = 'imap.gmail.com'
const IMAP_PORT = 993

/** Hard ceiling per poll, independent of what a caller asks for (PLAN §5.4). */
const MAX_MESSAGES_PER_POLL = 50
const DEFAULT_MESSAGE_LIMIT = 25

/** The whole IMAP round trip must finish inside a Vercel cron invocation. */
const IMAP_OPERATION_TIMEOUT_MS = 25_000

/**
 * Strip characters that could start a new header line or break out of the
 * quoted display name. Every value that reaches a header goes through this:
 * subjects and addresses can contain applicant-supplied text.
 */
function sanitiseHeaderValue(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .trim()
}

function formatAddress(address: EmailAddress): string {
  const email = sanitiseHeaderValue(address.email)
  if (!address.name) return email
  const name = sanitiseHeaderValue(address.name)
  return name ? `"${name}" <${email}>` : email
}

function formatAddressList(addresses: EmailAddress[]): string {
  return addresses.map(formatAddress).join(', ')
}

function senderIdentity(): string {
  const user = env.gmailUser
  if (!user) return ''
  const name = sanitiseHeaderValue(env.emailFromName)
  return `"${name}" <${user}>`
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'Unknown transport error'
}

/**
 * Classify a nodemailer failure so the outbox can decide whether to retry.
 *
 * SMTP 4xx are transient (greylisting, throttling, "try again later");
 * 5xx are permanent (unknown recipient, policy refusal). Gmail's per-minute
 * throttle surfaces as 421/450/451/452, which must be retried with backoff
 * rather than dropped (PLAN §4.1.10). Never include credentials or the full
 * message in the stored error.
 */
function mapSmtpError(error: unknown): SendResult {
  const candidate = error as { code?: unknown; responseCode?: unknown; message?: unknown }
  const code =
    typeof candidate.code === 'string' ? candidate.code.toUpperCase() : undefined
  const responseCode =
    typeof candidate.responseCode === 'number' ? candidate.responseCode : undefined

  const retryableCodes = new Set([
    'ECONNECTION',
    'ETIMEDOUT',
    'ESOCKET',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'EPIPE',
  ])

  const retryable =
    responseCode !== undefined
      ? responseCode >= 400 && responseCode < 500
      : code !== undefined && retryableCodes.has(code)

  const detail = errorText(error).slice(0, 300)
  const prefix =
    responseCode !== undefined ? `SMTP ${responseCode}: ` : code ? `${code}: ` : ''

  return {
    ok: false,
    error: `${prefix}${detail}`,
    retryable,
  }
}

export class GmailSmtpProvider implements EmailProvider {
  readonly name = 'gmail-smtp'

  private transporter: Transporter | null = null

  private getTransporter(): Transporter | null {
    const user = env.gmailUser
    const pass = env.gmailAppPassword

    if (!user) return null

    /*
     * Two ways to authenticate. App Passwords require 2-Step Verification and
     * are unavailable on some managed accounts; OAuth2 works where the App
     * Password page refuses. OAuth2 is used when its three values are present.
     */
    const clientId = process.env.GMAIL_OAUTH_CLIENT_ID
    const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET
    const refreshToken = process.env.GMAIL_OAUTH_REFRESH_TOKEN

    const auth =
      clientId && clientSecret && refreshToken
        ? {
            type: 'OAuth2' as const,
            user,
            clientId,
            clientSecret,
            refreshToken,
          }
        : pass
          ? { user, pass }
          : null

    if (!auth) return null

    if (!this.transporter) {
      // `pool` is intentionally off: each cron invocation is short-lived and a
      // pooled socket would outlive the serverless function. Credentials are
      // never logged — the transport has no logger configured.
      this.transporter = createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: true,
        auth,
      })
    }
    return this.transporter
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const transporter = this.getTransporter()
    if (!transporter) {
      return {
        ok: false,
        error:
          'Gmail SMTP is not configured: set GMAIL_USER and GMAIL_APP_PASSWORD (see .env.example).',
        retryable: false,
      }
    }

    try {
      const info = (await transporter.sendMail({
        from: senderIdentity(),
        to: formatAddressList(message.to),
        cc:
          message.cc && message.cc.length > 0 ? formatAddressList(message.cc) : undefined,
        bcc:
          message.bcc && message.bcc.length > 0
            ? formatAddressList(message.bcc)
            : undefined,
        replyTo: message.replyTo ? formatAddress(message.replyTo) : undefined,
        subject: sanitiseHeaderValue(message.subject),
        text: message.text,
        html: message.html,
        headers: message.headers,
        attachments: message.attachments?.map((attachment) => ({
          filename: sanitiseHeaderValue(attachment.filename),
          content: attachment.content,
          contentType: attachment.contentType,
        })),
      })) as { messageId?: unknown }

      return {
        ok: true,
        providerId: typeof info.messageId === 'string' ? info.messageId : undefined,
      }
    } catch (error) {
      return mapSmtpError(error)
    }
  }
}

/** mailparser exposes address objects; the ledger wants a flat list. */
function addressesOf(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!value) return []
  const groups = Array.isArray(value) ? value : [value]
  const result: EmailAddress[] = []
  for (const group of groups) {
    for (const entry of group.value) {
      if (!entry.address) continue
      result.push({
        email: entry.address,
        name: entry.name ? entry.name : undefined,
      })
    }
  }
  return result
}

function singleAddress(value: AddressObject | undefined): EmailAddress {
  const first = addressesOf(value)[0]
  return first ?? { email: 'unparseable@cqst.local' }
}

function firstHeaderValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') return entry
    }
  }
  return undefined
}

function headersToRecord(parsed: ParsedMail): Record<string, string> {
  const record: Record<string, string> = {}
  for (const [key, value] of parsed.headers) {
    const text = firstHeaderValue(value)
    if (text !== undefined) record[key.toLowerCase()] = text.slice(0, 2000)
  }
  return record
}

function splitReferences(parsed: ParsedMail): string[] {
  const raw = parsed.references
  if (!raw) return []
  const parts = Array.isArray(raw) ? raw : [raw]
  return parts
    .flatMap((part) => part.split(/\s+/))
    .map((part) => part.trim())
    .filter(Boolean)
}

function parseSpamScore(headers: Record<string, string>): number | undefined {
  const raw = headers['x-spam-score']
  if (!raw) return undefined
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function fallbackMessage(raw: Buffer): InboundMessage {
  // Never drop evidence because a MIME body is hostile or broken. The ingest
  // layer quarantines this row instead of parsing it into a decision.
  return {
    messageId: `<${sha256Hex(raw).slice(0, 32)}@parse-error.cqst.local>`,
    references: [],
    from: { email: 'unparseable@cqst.local' },
    to: [],
    cc: [],
    subject: '(unparseable message)',
    text: '',
    attachments: [],
    raw,
    receivedAt: new Date(),
    auth: {},
    headers: { 'x-cqst-parse-error': '1' },
  }
}

async function toInboundMessage(raw: Buffer): Promise<InboundMessage> {
  let parsed: ParsedMail
  try {
    parsed = await simpleParser(raw)
  } catch {
    return fallbackMessage(raw)
  }

  const headers = headersToRecord(parsed)

  // `Authentication-Results` is prepended by the receiving MTA; `Received-SPF`
  // is the older fallback and only carries the SPF clause.
  const auth = parseAuthenticationResults(headers['authentication-results'] ?? '')
  const receivedSpf = headers['received-spf']
  if (!auth.spf && receivedSpf) {
    const spf = parseAuthenticationResults(`spf=${receivedSpf.split(/\s+/)[0] ?? ''}`)
    if (spf.spf) auth.spf = spf.spf
  }

  const authResult: InboundAuthResult = { ...auth }
  const spamScore = parseSpamScore(headers)
  if (spamScore !== undefined) authResult.spamScore = spamScore

  const messageId =
    parsed.messageId || `<${sha256Hex(raw).slice(0, 32)}@missing-message-id.cqst.local>`

  return {
    messageId,
    inReplyTo: parsed.inReplyTo || undefined,
    references: splitReferences(parsed),
    from: singleAddress(parsed.from),
    to: addressesOf(parsed.to),
    cc: addressesOf(parsed.cc),
    subject: parsed.subject ?? '',
    text: parsed.text ?? '',
    html: parsed.html ? parsed.html : undefined,
    attachments: parsed.attachments.map((attachment) => ({
      filename: attachment.filename ?? 'attachment',
      content: attachment.content,
      contentType: attachment.contentType || 'application/octet-stream',
      size:
        typeof attachment.size === 'number' ? attachment.size : attachment.content.length,
    })),
    raw,
    receivedAt: parsed.date ?? new Date(),
    auth: authResult,
    headers,
  }
}

/** Open the CQST label read-only, falling back to INBOX if the label is missing. */
async function openInboundMailbox(client: ImapFlow) {
  try {
    return await client.mailboxOpen(env.gmailInboundLabel, { readOnly: true })
  } catch {
    // A missing label is a setup mistake, not a reason to stop polling; the
    // fallback keeps the probe honest about what it actually read.
    return await client.mailboxOpen('INBOX', { readOnly: true })
  }
}

export class GmailImapProvider implements InboundProvider {
  readonly name = 'gmail-imap'

  async fetchSince(
    cursor: InboundCursor | null,
    limit = DEFAULT_MESSAGE_LIMIT,
  ): Promise<{ cursor: InboundCursor; messages: InboundMessage[] }> {
    const user = env.gmailUser
    const pass = env.gmailAppPassword
    if (!user || !pass) {
      throw new Error(
        'Gmail IMAP is not configured: set GMAIL_USER and GMAIL_APP_PASSWORD (see .env.example).',
      )
    }

    const take = Math.min(
      Math.max(Math.trunc(limit) || DEFAULT_MESSAGE_LIMIT, 1),
      MAX_MESSAGES_PER_POLL,
    )
    const client = new ImapFlow({
      host: IMAP_HOST,
      port: IMAP_PORT,
      secure: true,
      auth: { user, pass },
      // Any logger would eventually print mailbox commands and addresses.
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: IMAP_OPERATION_TIMEOUT_MS,
    })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      // Abort sockets; in-flight promises reject and the outer catch reports
      // the timeout instead of hanging a cron invocation.
      try {
        client.close()
      } catch {
        /* already closed */
      }
    }, IMAP_OPERATION_TIMEOUT_MS)

    try {
      await client.connect()

      // Read-only: fetching must never set \Seen or otherwise mutate the
      // mailbox, so the Gmail copy and the database copy stay identical.
      const mailbox = await openInboundMailbox(client)

      const uidValidity = mailbox.uidValidity.toString()
      const uidNext = mailbox.uidNext

      // A cursor from a different UIDVALIDITY numbering cannot be compared.
      const validCursor = cursor && cursor.uidValidity === uidValidity ? cursor : null
      const startUid = validCursor
        ? Math.max(1, Math.trunc(validCursor.uidNext))
        : Math.max(1, uidNext - MAX_MESSAGES_PER_POLL)

      const messages: InboundMessage[] = []
      let highestUid = startUid - 1

      if (mailbox.exists > 0 && (!validCursor || uidNext > validCursor.uidNext)) {
        const query = { uid: true, source: true, envelope: true, size: true } as const
        for await (const item of client.fetch(`${startUid}:*`, query, { uid: true })) {
          // RFC 3501 quirk: `n:*` also matches the highest UID when n is past
          // the end, so re-check the lower bound explicitly.
          if (item.uid < startUid) continue
          if (messages.length >= take) break
          if (!item.source) continue

          const message = await toInboundMessage(item.source)
          messages.push(message)
          if (item.uid > highestUid) highestUid = item.uid
        }
      }

      return {
        cursor: {
          uidValidity,
          // `uidNext` is the next UID the server will assign. Advancing past
          // the highest message we actually processed keeps the next poll
          // gap-free even if the mailbox received more mail meanwhile.
          uidNext: Math.max(highestUid + 1, validCursor?.uidNext ?? 1),
        },
        messages,
      }
    } catch (error) {
      if (timedOut) {
        throw new Error(
          `Inbound IMAP fetch timed out after ${IMAP_OPERATION_TIMEOUT_MS} ms.`,
        )
      }
      throw new Error(`Inbound IMAP fetch failed: ${errorText(error).slice(0, 300)}`)
    } finally {
      clearTimeout(timer)
      try {
        await client.logout()
      } catch {
        /* the connection may already be gone; nothing useful to do */
      }
    }
  }
}
