import 'server-only'

import { createTransport, type Transporter } from 'nodemailer'

import { env } from '@/lib/env'
import type { EmailProvider, OutboundMessage, SendResult } from './types'

/**
 * Generic SMTP adapter.
 *
 * Exists because Google App Passwords are unavailable on some managed accounts.
 * Any provider that speaks SMTP works here — the IIT Mandi relay, Brevo,
 * Mailgun, Postmark's SMTP endpoint — without touching application code.
 *
 * Configure with SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS.
 */
export class SmtpProvider implements EmailProvider {
  readonly name = 'smtp'

  private transporter: Transporter | null = null

  private getTransporter(): Transporter | null {
    const host = env.smtpHost
    const user = env.smtpUser
    const pass = env.smtpPassword

    if (!host || !user || !pass) return null

    if (!this.transporter) {
      this.transporter = createTransport({
        host,
        port: env.smtpPort,
        secure: env.smtpSecure,
        auth: { user, pass },
        tls: { minVersion: 'TLSv1.2' },
      })
    }

    return this.transporter
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const transporter = this.getTransporter()
    if (!transporter) {
      return {
        ok: false,
        error: 'SMTP is not configured (SMTP_HOST / SMTP_USER / SMTP_PASS).',
        retryable: false,
      }
    }

    try {
      const info = await transporter.sendMail({
        from: {
          name: env.emailFromName,
          address: env.smtpUser ?? env.gmailUser ?? 'no-reply@localhost',
        },
        to: message.to.map((address) => ({
          name: address.name,
          address: address.email,
        })),
        cc: message.cc?.map((a) => ({ name: a.name, address: a.email })),
        bcc: message.bcc?.map((a) => ({ name: a.name, address: a.email })),
        replyTo: message.replyTo
          ? { name: message.replyTo.name, address: message.replyTo.email }
          : undefined,
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
        attachments: message.attachments?.map((attachment) => ({
          filename: attachment.filename,
          content: attachment.content,
          contentType: attachment.contentType,
        })),
      })

      return { ok: true, providerId: info.messageId }
    } catch (error) {
      const responseCode =
        typeof error === 'object' && error !== null && 'responseCode' in error
          ? Number((error as { responseCode?: number }).responseCode)
          : 0

      return {
        ok: false,
        error: error instanceof Error ? error.message : 'SMTP send failed',
        retryable:
          responseCode >= 400 && responseCode < 500 ? true : responseCode === 0,
      }
    }
  }
}
