/**
 * Chat body formatting — a pure tokenizer, never HTML.
 *
 * The server stores exactly what the person typed; this module turns it into
 * typed segments that a React component renders as text. There is no
 * `dangerouslySetInnerHTML` anywhere in chat: a body containing `<script>` is a
 * plain `text` segment, and only the segment *types* below can become a link or
 * an emphasis element.
 *
 * Supported, in this order of precedence:
 *
 *   `code`            inline code, no nested formatting inside
 *   **bold**          strong text
 *   _italic_          emphasis (underscore must open at a word boundary)
 *   https://…         bare http(s) link, rendered with rel="noreferrer noopener"
 *   @mention          a mention token; resolution happens on the server action
 *    newline          a `break` segment
 *
 * An unterminated marker is literal text: "2 * 3" is not emphasis, and an
 * apostrophe never opens italics (the contract asks for `_italic_`, not
 * `*italic*`, precisely so `snake_case` stays intact).
 */

export type ChatSegment =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'bold'; readonly text: string }
  | { readonly type: 'italic'; readonly text: string }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'mention'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string }
  | { readonly type: 'break' }

/** Mirrors `chat_messages.body` (0078) and bounds the tokenizer's work. */
export const MAX_CHAT_BODY_LENGTH = 8000

const LINK_PATTERN = /^https?:\/\/[^\s<>"'`]+/i
const MENTION_PATTERN = /^@[A-Za-z0-9][A-Za-z0-9._'-]*/

/** Trailing punctuation belongs to the sentence, not to the URL. */
const LINK_TRAILING = /[.,;:!?)\]]+$/

function isBoundary(value: string | undefined): boolean {
  return value === undefined || /\s|[([{]/.test(value)
}

export function formatChatBody(input: string): ChatSegment[] {
  const text = input.slice(0, MAX_CHAT_BODY_LENGTH)
  const segments: ChatSegment[] = []

  let pending = ''
  function flush(): void {
    if (pending.length > 0) {
      segments.push({ type: 'text', text: pending })
      pending = ''
    }
  }

  let index = 0
  while (index < text.length) {
    const char = text[index] ?? ''

    if (char === '\n' || char === '\r') {
      flush()
      segments.push({ type: 'break' })
      index += char === '\r' && text[index + 1] === '\n' ? 2 : 1
      continue
    }

    if (char === '`') {
      const end = text.indexOf('`', index + 1)
      if (end > index + 1) {
        flush()
        segments.push({ type: 'code', text: text.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }

    if (char === '*' && text[index + 1] === '*') {
      const end = text.indexOf('**', index + 2)
      if (end > index + 2) {
        flush()
        segments.push({ type: 'bold', text: text.slice(index + 2, end) })
        index = end + 2
        continue
      }
    }

    if (char === '_' && isBoundary(text[index - 1]) && text[index + 1] !== ' ') {
      const end = text.indexOf('_', index + 1)
      if (end > index + 1 && text[end - 1] !== ' ') {
        flush()
        segments.push({ type: 'italic', text: text.slice(index + 1, end) })
        index = end + 1
        continue
      }
    }

    if (
      (char === 'h' || char === 'H') &&
      isBoundary(text[index - 1]) &&
      (text[index + 1] === 't' || text[index + 1] === 'T')
    ) {
      const match = LINK_PATTERN.exec(text.slice(index))
      if (match) {
        const raw = match[0]
        const href = raw.replace(LINK_TRAILING, '')
        // A bare scheme with no host is not a link.
        if (/^https?:\/\/[^\s]+$/i.test(href) && href.length > 'https://'.length) {
          flush()
          segments.push({ type: 'link', text: href, href })
          pending += raw.slice(href.length)
          index += raw.length
          continue
        }
      }
    }

    if (char === '@') {
      const match = MENTION_PATTERN.exec(text.slice(index))
      if (match) {
        flush()
        segments.push({ type: 'mention', text: match[0] })
        index += match[0].length
        continue
      }
    }

    pending += char
    index += 1
  }

  flush()
  return segments
}

/**
 * The mention tokens a body contains, lower-cased and de-duplicated.
 *
 * Resolution against channel members happens in the action; this only reads
 * the same grammar the renderer highlights, so a rendered mention and a
 * notification cannot disagree about what counts as one.
 */
export function extractMentionTokens(input: string): string[] {
  const tokens = new Set<string>()
  const pattern = /(^|[\s([{])@([A-Za-z0-9][A-Za-z0-9._'-]*)/g
  for (const match of input.matchAll(pattern)) {
    const token = match[2]
    if (token) tokens.add(token.toLowerCase())
  }
  return [...tokens]
}
