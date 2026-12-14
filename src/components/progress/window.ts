import {
  committeeKindShort,
  day,
  type CommitteeKind,
} from '@/components/committees/format'

/**
 * The office-set DC/APC annual report window.
 *
 * The window is one `review_cycles` row for the scholar's committee kind and
 * the current calendar year. The office and the chair set it in Operations;
 * `app.report_cycle_open()` in Postgres is the authority during submission.
 * This module only mirrors that rule so the page can explain why the form is
 * or is not available, and so the answer is unit-testable.
 */
export interface AnnualReportWindow {
  id: string
  year: number
  kind: CommitteeKind
  /** First day a report may be filed, inclusive (`YYYY-MM-DD`). */
  opensOn: string
  /** Last day of the ordinary window, inclusive. */
  closesOn: string
  /** Last day a late report is still accepted, inclusive. */
  graceUntil: string | null
  /** Set when the office froze the window. */
  frozenAt: string | null
}

export type AnnualReportWindowState =
  | 'not-set'
  | 'upcoming'
  | 'open'
  | 'closed'
  | 'frozen'

/** The last day a report is accepted, ordinary or grace. */
export function annualReportLastDay(window: AnnualReportWindow): string {
  return window.graceUntil ?? window.closesOn
}

/** Where the scholar's report window stands on `today` (`YYYY-MM-DD`, IST). */
export function annualReportWindowState(
  window: AnnualReportWindow | null,
  today: string,
): AnnualReportWindowState {
  if (!window) return 'not-set'
  if (window.frozenAt) return 'frozen'
  if (today < window.opensOn) return 'upcoming'
  if (today > annualReportLastDay(window)) return 'closed'
  return 'open'
}

/** `DC annual report 2026`. Also used as the stored `period_label`. */
export function annualReportLabel(kind: CommitteeKind, year: number): string {
  return `${committeeKindShort(kind)} annual report ${year}`
}

/** `1 Jan 2026 – 31 Jan 2026`, with the grace day when one is set. */
export function annualReportWindowRange(window: AnnualReportWindow): string {
  return `${day(window.opensOn)} – ${day(annualReportLastDay(window))}`
}

/**
 * True when the report answers this annual window.
 *
 * New submissions carry `review_cycle_id`. Rows filed before the window was
 * recorded have no cycle id, so a report whose period starts in the window's
 * year is counted as that year's report.
 */
export function isAnnualReportForWindow(
  report: { reviewCycleId: string | null; periodStart: string | null },
  window: AnnualReportWindow,
): boolean {
  if (report.reviewCycleId) return report.reviewCycleId === window.id
  return report.periodStart?.slice(0, 4) === String(window.year)
}
