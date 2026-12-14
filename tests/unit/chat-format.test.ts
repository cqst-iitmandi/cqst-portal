import { describe, expect, it } from 'vitest'

import { extractMentionTokens, formatChatBody, type ChatSegment } from '@/lib/chat/format'

/**
 * The pure tokenizer behind chat bodies (docs/CHAT_TEAMS_REWRITE.md §6).
 *
 * `formatChatBody` never returns HTML: an input shaped like a tag is a `text`
 * segment, and only the declared segment types can become a link or emphasis
 * element in the component. The assertions below pin that contract.
 */

function textOf(segments: readonly ChatSegment[]): string {
  return segments.map((segment) => ('text' in segment ? segment.text : '\n')).join('')
}

function findByType<K extends ChatSegment['type']>(
  segments: readonly ChatSegment[],
  type: K,
): Extract<ChatSegment, { type: K }> | undefined {
  return segments.find(
    (segment): segment is Extract<ChatSegment, { type: K }> => segment.type === type,
  )
}

describe('formatChatBody', () => {
  it('returns plain text untouched', () => {
    const segments = formatChatBody('Morning all, the run is booked.')

    expect(segments).toEqual([{ type: 'text', text: 'Morning all, the run is booked.' }])
    expect(textOf(segments)).toBe('Morning all, the run is booked.')
  })

  it('renders **bold** as a bold segment without the markers', () => {
    const segments = formatChatBody('a **strong claim** here')
    const bold = findByType(segments, 'bold')

    expect(bold).toEqual({ type: 'bold', text: 'strong claim' })
    expect(textOf(segments)).toBe('a strong claim here')
    expect(
      segments.every((segment) => !('text' in segment) || !segment.text.includes('**')),
    ).toBe(true)
  })

  it('renders _italic_ at a word boundary', () => {
    const segments = formatChatBody('an _aside_ in prose')

    expect(findByType(segments, 'italic')).toEqual({ type: 'italic', text: 'aside' })
    expect(textOf(segments)).toBe('an aside in prose')
  })

  it('leaves snake_case alone', () => {
    const segments = formatChatBody('set snake_case_here in the config')

    expect(findByType(segments, 'italic')).toBeUndefined()
    expect(textOf(segments)).toBe('set snake_case_here in the config')
  })

  it('renders `code`', () => {
    const segments = formatChatBody('run `npm test` first')

    expect(findByType(segments, 'code')).toEqual({ type: 'code', text: 'npm test' })
    expect(textOf(segments)).toBe('run npm test first')
  })

  it('linkifies a bare https URL and keeps the href equal to the text', () => {
    const url = 'https://example.com/report?a=1&b=2#top'
    const segments = formatChatBody(`notes: ${url} read it`)
    const link = findByType(segments, 'link')

    expect(link).toEqual({ type: 'link', text: url, href: url })
    expect(textOf(segments)).toBe(`notes: ${url} read it`)
  })

  it('keeps trailing sentence punctuation out of the link', () => {
    const segments = formatChatBody('see https://example.com/x.')

    expect(findByType(segments, 'link')?.href).toBe('https://example.com/x')
    expect(textOf(segments)).toBe('see https://example.com/x.')
  })

  it('never turns a javascript: URL into a link', () => {
    const segments = formatChatBody('javascript:alert(1)')

    expect(findByType(segments, 'link')).toBeUndefined()
    expect(textOf(segments)).toBe('javascript:alert(1)')
  })

  it('marks an @mention and leaves the following punctuation as text', () => {
    const segments = formatChatBody('ping @guide: about the viva slot')

    expect(findByType(segments, 'mention')).toEqual({
      type: 'mention',
      text: '@guide',
    })
    expect(textOf(segments)).toBe('ping @guide: about the viva slot')
  })

  it('keeps newlines as explicit breaks, including CRLF', () => {
    const segments = formatChatBody('line one\nline two\r\nline three')

    expect(segments.filter((segment) => segment.type === 'break')).toHaveLength(2)
    expect(textOf(segments)).toBe('line one\nline two\nline three')
  })

  it('keeps an unclosed marker literal instead of swallowing the rest', () => {
    const segments = formatChatBody('**draft only')

    expect(findByType(segments, 'bold')).toBeUndefined()
    expect(textOf(segments)).toBe('**draft only')
  })

  it('keeps XSS-shaped input as text with no link segment', () => {
    const attacks = [
      '<img src=x onerror="alert(1)">',
      '<script>alert(1)</script>',
      '[click](javascript:alert(1))',
    ]

    for (const attack of attacks) {
      const segments = formatChatBody(attack)

      expect(segments.every((segment) => segment.type === 'text')).toBe(true)
      expect(findByType(segments, 'link')).toBeUndefined()
      expect(textOf(segments)).toBe(attack)
    }
  })

  it('formats a mixed message in one pass', () => {
    const segments = formatChatBody(
      '**deadline** moved to https://cqst.test/x — ping @chair',
    )

    expect(findByType(segments, 'bold')?.text).toBe('deadline')
    expect(findByType(segments, 'link')?.href).toBe('https://cqst.test/x')
    expect(findByType(segments, 'mention')?.text).toBe('@chair')

    const order = segments.map((segment) => segment.type)
    expect(order.indexOf('bold')).toBeLessThan(order.indexOf('link'))
    expect(order.indexOf('link')).toBeLessThan(order.indexOf('mention'))
  })

  it('bounds the tokenizer at the stored body limit', () => {
    const long = 'a'.repeat(8_500)
    expect(textOf(formatChatBody(long))).toHaveLength(8_000)
  })
})

describe('extractMentionTokens', () => {
  it('lower-cases, de-duplicates and keeps word boundaries', () => {
    expect(extractMentionTokens('@Guide and @chair, cc @guide')).toEqual([
      'guide',
      'chair',
    ])
  })

  it('ignores an @ that is not at a word start', () => {
    expect(extractMentionTokens('mail e2e.scholar@local.test')).toEqual([])
  })

  it('returns nothing for a body without mentions', () => {
    expect(extractMentionTokens('no mentions here')).toEqual([])
  })
})
