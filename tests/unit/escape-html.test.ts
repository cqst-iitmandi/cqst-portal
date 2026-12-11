import { describe, expect, it } from 'vitest'

import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'

describe('escapeHtml', () => {
  it('neutralises tags and attribute delimiters', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;',
    )
  })

  it('escapes ampersands before the entities it creates', () => {
    expect(escapeHtml('Tom & Jerry <3')).toBe('Tom &amp; Jerry &lt;3')
  })

  it('leaves ordinary text unchanged', () => {
    expect(escapeHtml('CQST leave request 2026')).toBe('CQST leave request 2026')
  })

  it('keeps newlines as explicit breaks when asked', () => {
    expect(escapeHtmlMultiline('line one\nline <two>')).toBe('line one<br />line &lt;two&gt;')
  })
})
