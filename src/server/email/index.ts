import 'server-only'

import { env } from '@/lib/env'

import { GmailImapProvider, GmailSmtpProvider } from './gmail'
import { SmtpProvider } from './smtp'
import type { EmailProvider, InboundProvider } from './types'

export type {
  EmailAddress,
  EmailAttachment,
  InboundAuthResult,
  InboundCursor,
  InboundMessage,
  InboundProvider,
  OutboundMessage,
  SendResult,
  EmailProvider,
} from './types'

/**
 * Raised when the configured adapter exists in the plan but has no
 * implementation yet. Deliberately loud: faking a provider would silently
 * accept mail that is never delivered.
 */
export class NotConfiguredError extends Error {
  readonly adapter: string

  constructor(adapter: string) {
    super(
      `Email adapter "${adapter}" is not implemented. It is reserved for the domain upgrade: ` +
        'Resend and Postmark require a verified sending domain, which this deployment does not own yet. ' +
        'The launch transport is Gmail — set EMAIL_PROVIDER=gmail and configure ' +
        'GMAIL_USER / GMAIL_APP_PASSWORD.',
    )
    this.name = 'NotConfiguredError'
    this.adapter = adapter
  }
}

// One instance per process: the SMTP provider caches its transport, and the
// IMAP provider is stateless but cheap to reuse.
let smtpProvider: EmailProvider | null = null
let inboundProvider: InboundProvider | null = null

export function getEmailProvider(): EmailProvider {
  switch (env.emailProvider) {
    case 'gmail':
      smtpProvider ??= new GmailSmtpProvider()
      return smtpProvider
    case 'resend':
    case 'postmark':
      throw new NotConfiguredError(env.emailProvider)
    case 'smtp':
      smtpProvider ??= new SmtpProvider()
      return smtpProvider
    default:
      // EMAIL_PROVIDER is env input, so the union above cannot be trusted at
      // runtime; fail loudly instead of returning undefined to the dispatcher.
      throw new Error(
        `Unknown EMAIL_PROVIDER "${String(env.emailProvider)}". Supported values: gmail, smtp.`,
      )
  }
}

export function getInboundProvider(): InboundProvider {
  switch (env.emailProvider) {
    case 'gmail':
      inboundProvider ??= new GmailImapProvider()
      return inboundProvider
    case 'resend':
    case 'postmark':
    case 'smtp':
      throw new NotConfiguredError(env.emailProvider)
    default:
      throw new Error(
        `Unknown EMAIL_PROVIDER "${String(env.emailProvider)}". Supported values: gmail.`,
      )
  }
}
