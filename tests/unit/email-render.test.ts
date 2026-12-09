import { createElement } from 'react'
import { describe, expect, it } from 'vitest'

import { LeaveRequestEmail, preview as leavePreview } from '@/emails/leave-request'
import {
  buildLeaveSubmittedEmail,
  buildReplyAddress,
  type LeaveEmailContext,
} from '@/server/email/compose'
import { htmlToText, renderEmail } from '@/server/email/render'

function sampleContext(overrides: Partial<LeaveEmailContext> = {}): LeaveEmailContext {
  return {
    ref: 'CQST/LV/2026/0042',
    applicantName: 'Ananya Sharma',
    applicantEmail: 'ananya@iitmandi.ac.in',
    advisorName: 'Prof. R. Venkatesan',
    advisorEmail: 'advisor@iitmandi.ac.in',
    chairName: 'Prof. Meera Iyer',
    chairEmail: 'chair@iitmandi.ac.in',
    leaveType: 'Casual Leave',
    startsOn: '2027-01-12',
    endsOn: '2027-01-14',
    totalDays: 3,
    reason: 'Family function.',
    balance: { entitled: 30, used: 9, pending: 3, available: 18 },
    actionUrl: 'https://portal.example.edu/api/action?t=token',
    portalUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0042',
    ...overrides,
  }
}

describe('htmlToText', () => {
  it('strips tags and decodes entities', () => {
    const text = htmlToText('<p>Hello &amp; welcome &mdash; today</p>')
    expect(text).toBe('Hello & welcome — today')
  })

  it('keeps link destinations visible in the text part', () => {
    const text = htmlToText('<p><a href="https://example.test/act?t=1">Confirm</a></p>')
    expect(text).toContain('Confirm (https://example.test/act?t=1)')
  })

  it('drops scripts, styles and the head', () => {
    const text = htmlToText(
      '<html><head><style>p{color:red}</style><title>t</title></head><body><p>Visible</p><script>alert(1)</script></body></html>',
    )
    expect(text).toBe('Visible')
    expect(text).not.toContain('alert')
    expect(text).not.toContain('color:red')
  })

  it('renders table rows one per line', () => {
    const text = htmlToText(
      '<table><tr><td>Dates:</td><td>12 Jan</td></tr><tr><td>Days:</td><td>3</td></tr></table>',
    )
    expect(text).toContain('Dates: 12 Jan')
    expect(text).toContain('Days: 3')
  })
})

describe('renderEmail', () => {
  it('renders the leave template to html and text without external CSS', async () => {
    const { html, text } = await renderEmail(
      createElement(LeaveRequestEmail, leavePreview),
    )

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true)
    expect(html).toContain('<table')
    expect(html).toContain('role="presentation"')
    expect(html).toContain('CQST/LV/2026/0042')
    expect(html).toContain(leavePreview.actionUrl)
    expect(html).not.toContain('<style')
    expect(html).not.toContain('class=')

    expect(text).toContain('CQST/LV/2026/0042')
    expect(text).toContain('Annual leave balance')
    expect(text).toContain(leavePreview.actionUrl)
    expect(text).not.toContain('<')
  })
})

describe('buildLeaveSubmittedEmail', () => {
  it('addresses the advisor, copies the applicant and tags the subject', () => {
    const ctx = sampleContext()
    const message = buildLeaveSubmittedEmail(ctx)

    expect(message.to).toEqual([
      { email: 'advisor@iitmandi.ac.in', name: 'Prof. R. Venkatesan' },
    ])
    expect(message.cc).toEqual([
      { email: 'ananya@iitmandi.ac.in', name: 'Ananya Sharma' },
    ])
    expect(message.subject).toContain('[CQST/LV/2026/0042]')
    expect(message.headers?.['X-CQST-Stage']).toBe('advisor')
    expect(message.headers?.['Auto-Submitted']).toBe('auto-generated')
    expect(message.attachments).toEqual([])
    expect(message.html).toContain(ctx.actionUrl)
    expect(message.html).toContain('12 Jan 2027')
    expect(message.text).toContain('Review and decide')
  })

  it('sets the plus-addressed Reply-To when the caller supplies one', () => {
    const replyTo = buildReplyAddress({ user: 'cqst.internal@gmail.com', token: 'corr-123' })
    const message = buildLeaveSubmittedEmail(sampleContext({ replyTo }))

    expect(message.replyTo).toEqual({
      email: 'cqst.internal+corr-123@gmail.com',
      name: 'CQST Portal',
    })
  })
})
