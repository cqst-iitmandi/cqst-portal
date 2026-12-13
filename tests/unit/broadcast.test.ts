import { describe, expect, it } from 'vitest'

import {
  buildBroadcastMessages,
  dedupeRecipients,
  recipientCount,
} from '@/server/email/broadcast'

const person = (email: string, name?: string) => ({ email, ...(name ? { name } : {}) })

const base = {
  subject: '[CQST/NOTICE/2026/0007] Centre seminar moved to 3 pm',
  html: '<p>Seminar moved.</p>',
  text: 'Seminar moved.',
}

describe('dedupeRecipients', () => {
  it('removes duplicates regardless of case', () => {
    const result = dedupeRecipients([
      person('A@iitmandi.ac.in'),
      person('a@iitmandi.ac.in'),
      person('b@iitmandi.ac.in'),
    ])
    expect(result.map((r) => r.email)).toEqual([
      'a@iitmandi.ac.in',
      'b@iitmandi.ac.in',
    ])
  })

  it('drops malformed addresses', () => {
    expect(dedupeRecipients([person('nope'), person('ok@x.ac.in')])).toHaveLength(1)
  })
})

describe('buildBroadcastMessages', () => {
  it('sends one message with the audience in Cc by default', () => {
    const messages = buildBroadcastMessages({
      ...base,
      recipients: [person('a@x.ac.in'), person('b@x.ac.in'), person('c@x.ac.in')],
    })

    expect(messages).toHaveLength(1)
    const message = messages[0]
    expect(message?.to).toHaveLength(1)
    expect(message?.to[0]?.email).toBe('a@x.ac.in')
    expect(message?.cc?.map((r) => r.email)).toEqual(['b@x.ac.in', 'c@x.ac.in'])
    expect(message?.bcc).toBeUndefined()
  })

  it('uses Bcc when privacy is bcc', () => {
    const messages = buildBroadcastMessages({
      ...base,
      privacy: 'bcc',
      recipients: [person('a@x.ac.in'), person('b@x.ac.in')],
    })
    expect(messages[0]?.cc).toBeUndefined()
    expect(messages[0]?.bcc?.map((r) => r.email)).toEqual(['b@x.ac.in'])
  })

  it('addresses the fixed mailbox and puts everyone in Cc', () => {
    const messages = buildBroadcastMessages({
      ...base,
      fixedTo: person('cqst.internal@gmail.com'),
      recipients: [person('a@x.ac.in'), person('b@x.ac.in')],
    })
    expect(messages[0]?.to[0]?.email).toBe('cqst.internal@gmail.com')
    expect(messages[0]?.cc).toHaveLength(2)
  })

  it('splits an audience above the per-message cap', () => {
    const recipients = Array.from({ length: 200 }, (_, i) =>
      person(`user${i}@x.ac.in`),
    )
    const messages = buildBroadcastMessages({ ...base, recipients })
    expect(messages).toHaveLength(3)
    expect(recipientCount(messages)).toBe(200)
  })

  it('never exposes a bulk audience in To', () => {
    const recipients = Array.from({ length: 120 }, (_, i) =>
      person(`user${i}@x.ac.in`),
    )
    const messages = buildBroadcastMessages({
      ...base,
      privacy: 'bcc',
      fixedTo: person('cqst.internal@gmail.com'),
      maxRecipientsPerMessage: 40,
      recipients,
    })

    expect(messages).toHaveLength(3)
    for (const message of messages) {
      expect(message.to.map((r) => r.email)).toEqual(['cqst.internal@gmail.com'])
      expect(message.cc).toBeUndefined()
      expect(message.bcc?.length).toBeLessThanOrEqual(40)
    }
    expect(recipientCount(messages)).toBe(123)
  })

  it('marks bulk mail so auto-responders ignore it', () => {
    const messages = buildBroadcastMessages({
      ...base,
      recipients: [person('a@x.ac.in')],
    })
    expect(messages[0]?.headers?.Precedence).toBe('bulk')
  })

  it('refuses an empty audience', () => {
    expect(() => buildBroadcastMessages({ ...base, recipients: [] })).toThrow()
  })
})
