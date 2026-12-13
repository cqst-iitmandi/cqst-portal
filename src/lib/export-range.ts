/**
 * The default range shown by the custom export form.
 *
 * The form's "today" is the centre's day, never the renderer's UTC day: before
 * 05:30 IST a UTC clock is still yesterday, so the default range ended on the
 * wrong date (audit 08 §3, §31). `src/lib/datetime.ts` owns the IST clock; this
 * module only shapes the two date inputs from it, so the arithmetic is pure and
 * testable.
 */

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

export interface ExportRange {
  from: string
  to: string
}

/** `2026-12-18` -> `2026-12-01`. An unusable key yields an empty input. */
export function monthStartFor(todayKey: string): string {
  if (!DATE_KEY.test(todayKey)) return ''
  return `${todayKey.slice(0, 7)}-01`
}

/** Month-to-date, ending on the given IST day. */
export function defaultExportRange(todayKey: string): ExportRange {
  return { from: monthStartFor(todayKey), to: DATE_KEY.test(todayKey) ? todayKey : '' }
}

/**
 * The range to show after "today" has moved (a session hydrated just before IST
 * midnight finishes just after it).
 *
 * A person who has already picked their own range keeps it untouched; only the
 * untouched defaults follow the clock. This is the render-time adjustment React
 * documents for derived-from-prop state, so it costs no effect pass.
 */
export function nextDefaultRange(
  current: ExportRange,
  previousToday: string,
  todayKey: string,
): ExportRange {
  const previous = defaultExportRange(previousToday)
  if (current.from !== previous.from || current.to !== previous.to) return current
  return defaultExportRange(todayKey)
}
