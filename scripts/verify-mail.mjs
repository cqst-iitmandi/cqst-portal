#!/usr/bin/env node
/**
 * Verifies the SMTP credentials without sending anything unless --send is given.
 *
 *   node --env-file=.env.local scripts/verify-mail.mjs
 *   node --env-file=.env.local scripts/verify-mail.mjs --send
 */
import nodemailer from 'nodemailer'

const user = process.env.GMAIL_USER
const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '')

if (!user || !pass) {
  console.error('GMAIL_USER and GMAIL_APP_PASSWORD must be set.')
  process.exit(1)
}

const transport = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  auth: { user, pass },
})

try {
  await transport.verify()
  console.log(`SMTP authentication OK for ${user}`)
} catch (error) {
  console.error(`SMTP authentication FAILED: ${error.message}`)
  process.exit(1)
}

if (process.argv.includes('--send')) {
  const toArg = process.argv.find((value) => value.startsWith('--to='))
  const recipient = toArg ? toArg.slice('--to='.length) : user

  try {
    const info = await transport.sendMail({
      from: `"CQST Portal" <${user}>`,
      to: recipient,
      subject: '[CQST Portal] SMTP verification',
      text: 'This message confirms that the CQST Portal can send mail from this account.',
      html: '<p>This message confirms that the <strong>CQST Portal</strong> can send mail from this account.</p>',
    })
    console.log(`Test message sent to ${recipient}: ${info.messageId}`)
  } catch (error) {
    console.error(`Send failed: ${error.message}`)
    process.exit(1)
  }
}

transport.close()
