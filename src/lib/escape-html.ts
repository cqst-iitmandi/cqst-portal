/**
 * Escape a value for interpolation into an HTML string.
 *
 * The React Email templates escape automatically; the few plain-text actions
 * that build an inline `html:` body by hand must call this, otherwise a name,
 * title or comment can inject markup into an internal email.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Escape a value and turn newlines into `<br />`. */
export function escapeHtmlMultiline(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br />')
}
