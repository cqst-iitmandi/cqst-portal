import { createElement } from 'react'
import { describe, expect, it } from 'vitest'

import { LeaveChairReviewEmail } from '@/emails/leave-chair-review'
import { LeaveDecisionEmail, previewApproved } from '@/emails/leave-decision'
import { LeaveRequestEmail, preview as leavePreview } from '@/emails/leave-request'
import { htmlToText, renderEmail } from '@/server/email/render'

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

  it('renders IIT Mandi ordinance metadata without leaking outstation contact or clinical details', async () => {
    const req = await renderEmail(
      createElement(LeaveRequestEmail, {
        ...leavePreview,
        orgCode: 'CQST',
        leaveType: 'Medical Leave',
        sanctioningAuthority: 'dean_academics',
        leavingStation: true,
        taDutyHeld: true,
      }),
    )
    expect(req.html).toContain('Dean (Academics) via Chairperson, CQST')
    expect(req.html).toContain('Leaving station (details in portal)')
    expect(req.html).toContain('Held — alternate arrangement in portal')
    expect(req.text).toContain('Dean (Academics) via Chairperson, CQST')

    const chair = await renderEmail(
      createElement(LeaveChairReviewEmail, {
        reference: 'CQST/LV/2026/0099',
        applicantName: 'Ananya Sharma',
        advisorName: 'Prof. R. Venkatesan',
        leaveType: 'Medical Leave',
        startsOn: 'Mon 12 Jan 2027',
        endsOn: 'Wed 14 Jan 2027',
        totalDays: 3,
        sanctioningAuthority: 'dean_academics',
        leavingStation: true,
        taDutyHeld: true,
        balance: { entitled: 30, used: 9, pending: 3, available: 18 },
        actionUrl: 'https://portal.example.edu/api/action?t=token',
        portalUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0099',
      }),
    )
    expect(chair.html).toContain('chair endorsement required for Dean (Academics)')
    expect(chair.html).toContain('Endorse, return or reject')
    expect(chair.text).toContain('Endorse, return or reject')

    const decision = await renderEmail(
      createElement(LeaveDecisionEmail, {
        reference: 'CQST/LV/2026/0099',
        orgCode: 'CQST',
        applicantName: 'Ananya Sharma',
        leaveType: 'Medical Leave',
        startsOn: 'Mon 12 Jan 2027',
        endsOn: 'Wed 14 Jan 2027',
        totalDays: 3,
        decision: 'approved',
        decidedBy: 'Prof. Meera Iyer, Chairperson',
        sanctioningAuthority: 'dean_academics',
        leavingStation: false,
        taDutyHeld: false,
        balance: { entitled: 30, used: 9, pending: 0, available: 21 },
        recordUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0099/record',
        portalUrl: 'https://portal.example.edu/leave/CQST-LV-2026-0099',
      }),
    )
    expect(decision.html).toContain(
      'Endorsed by Chairperson, CQST (for Dean (Academics) sanction)',
    )
    expect(decision.html).toContain(
      'https://portal.example.edu/leave/CQST-LV-2026-0099/record',
    )
    expect(decision.text).toContain('View official decision record')
  })

  it('brands a message from the org it is given, never CQST', async () => {
    const { html, text } = await renderEmail(
      createElement(LeaveDecisionEmail, {
        ...previewApproved,
        reference: 'SCEE/LV/2027/0007',
        orgCode: 'SCEE',
        portalUrl: 'https://portal.example.edu/leave/SCEE-LV-2027-0007',
        recordUrl: 'https://portal.example.edu/leave/SCEE-LV-2027-0007/record',
      }),
    )

    expect(html).toContain('Chairperson, SCEE')
    expect(html).toContain('This is an automated message from the SCEE Portal.')
    expect(html).not.toContain('CQST')
    expect(text).not.toContain('CQST')
  })

  it('is neutral when no org was resolved', async () => {
    const props = {
      ...previewApproved,
      orgCode: null,
      reference: 'LV/2027/0007',
      portalUrl: 'https://portal.example.edu/leave/LV-2027-0007',
      recordUrl: 'https://portal.example.edu/leave/LV-2027-0007/record',
    }
    const { html } = await renderEmail(createElement(LeaveDecisionEmail, props))

    expect(html).toContain('Chairperson, Portal')
    expect(html).toContain('This is an automated message from the Portal.')
    expect(html).not.toContain('CQST')
  })
})
