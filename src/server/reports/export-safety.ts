import { todayIST } from '@/server/services/leave-policy'

/**
 * Rules shared by every register export (`/api/export/*` and the account CSV).
 *
 * Three problems this module exists to close (audit 07 C2, audit 08 §5–§6):
 *   - a caller could ask for a century of rows through the `'use server'`
 *     builder, bypassing the route's own range check;
 *   - the register silently stopped at 5 000 rows and printed that count as a
 *     total;
 *   - a CSV cell beginning `= + - @` is evaluated by Excel, and the only
 *     user-controlled cell is a person's own full name.
 *
 * Pure functions only — no database, no framework — so the contract is pinned
 * by `tests/unit/export-safety.test.ts`. The guard that needs a session lives in
 * `export-guard.ts`.
 */

/** Hard ceiling applied to every export query. The file states when it bites. */
export const EXPORT_ROW_LIMIT = 5_000

/** Longest window one export may cover: a full year, leap day included. */
export const EXPORT_MAX_RANGE_DAYS = 366

/** No register predates the portal; an earlier bound is a probe, not a request. */
export const EXPORT_EARLIEST_DATE = '2000-01-01'

export type ExportErrorStatus = 400 | 401 | 403 | 422 | 500

/**
 * A refusal whose message is safe to show the caller.
 *
 * Every export path catches this and returns `message` verbatim; any other
 * error is logged and turned into a generic sentence, so a Postgres detail
 * never reaches the browser.
 */
export class ExportError extends Error {
  readonly status: ExportErrorStatus

  constructor(message: string, status: ExportErrorStatus) {
    super(message)
    this.name = 'ExportError'
    this.status = status
  }
}

export interface ExportRange {
  /** Inclusive ISO `YYYY-MM-DD`. */
  from: string
  /** Inclusive ISO `YYYY-MM-DD`. */
  to: string
}

/** What the file and the response headers say about completeness. */
export interface ExportMeta {
  orgId: string
  orgCode: string
  from: string | null
  to: string | null
  /** Rows written to the file. */
  rows: number
  /** Rows matching the filters in the database. */
  totalRows: number
  /** `true` when the database holds more rows than the file carries. */
  truncated: boolean
  /** The ceiling that produced `truncated`. */
  limit: number
  generatedAt: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Whole days between two ISO dates, inclusive. `0` for an unusable pair. */
export function inclusiveDaySpan(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0
  return Math.floor((end - start) / 86_400_000) + 1
}

/**
 * Validate a requested window. Accepts `unknown` because a Server Action body is
 * untyped at the boundary and this is the first thing that touches it.
 */
export function validateExportRange(rawFrom: unknown, rawTo: unknown): ExportRange {
  if (typeof rawFrom !== 'string' || typeof rawTo !== 'string') {
    throw new ExportError('Provide both an export start date and an end date.', 400)
  }

  const from = rawFrom.trim()
  const to = rawTo.trim()

  if (!isIsoDate(from) || !isIsoDate(to)) {
    throw new ExportError('Export dates must be valid ISO YYYY-MM-DD values.', 400)
  }
  if (from > to) {
    throw new ExportError('The export start date must be on or before the end date.', 400)
  }
  if (from < EXPORT_EARLIEST_DATE) {
    throw new ExportError(
      `The export range cannot start before ${EXPORT_EARLIEST_DATE}.`,
      422,
    )
  }

  const span = inclusiveDaySpan(from, to)
  if (span > EXPORT_MAX_RANGE_DAYS) {
    throw new ExportError(
      `The export range may cover at most ${EXPORT_MAX_RANGE_DAYS} days. Export a quarter or a year at a time.`,
      422,
    )
  }

  return { from, to }
}

/** Assemble the completeness record; `truncated` is derived, never supplied. */
export function buildExportMeta(args: {
  orgId: string
  orgCode: string
  from?: string | null
  to?: string | null
  rows: number
  totalRows?: number | null
  limit?: number
  generatedAt?: string
}): ExportMeta {
  const totalRows =
    typeof args.totalRows === 'number' && Number.isFinite(args.totalRows)
      ? Math.max(args.totalRows, args.rows)
      : args.rows

  return {
    orgId: args.orgId,
    orgCode: args.orgCode,
    from: args.from ?? null,
    to: args.to ?? null,
    rows: args.rows,
    totalRows,
    truncated: totalRows > args.rows,
    limit: args.limit ?? EXPORT_ROW_LIMIT,
    generatedAt: args.generatedAt ?? new Date().toISOString(),
  }
}

/**
 * The spreadsheet's total row. A capped file says so in the cell the reader
 * looks at, instead of calling 5 000 rows the total.
 */
export function exportTotalLabel(
  meta: Pick<ExportMeta, 'rows' | 'totalRows' | 'truncated'>,
): string {
  const singular = meta.rows === 1 ? 'record' : 'records'
  if (!meta.truncated) return `Total (${meta.rows} ${singular})`
  return `Total for the first ${meta.rows} of ${meta.totalRows} records — export truncated`
}

/**
 * Spreadsheet formula prefixes. A leading `=` `+` `-` or `@` (optionally after
 * whitespace) is executed by Excel/Sheets; a leading tab or CR can be used to
 * smuggle one past a naive check.
 */
const CSV_FORMULA_PREFIX = /^\s*[=+\-@]/u
const CSV_CONTROL_PREFIX = /^[\t\r]/u

/**
 * One CSV cell. Formula-leading text is prefixed with `'` (the spreadsheet's
 * own "treat as text" marker) before the usual quote/escape pass, so a name is
 * never evaluated as a formula. SpreadsheetML exports are **not** affected:
 * they emit `ss:Type="String"` and must not be altered.
 */
export function csvCell(value: string): string {
  const text = typeof value === 'string' ? value : String(value ?? '')
  const defused =
    CSV_FORMULA_PREFIX.test(text) || CSV_CONTROL_PREFIX.test(text) ? `'${text}` : text

  return /[",\r\n]/.test(defused) ? `"${defused.replaceAll('"', '""')}"` : defused
}

export function csvRow(cells: readonly string[]): string {
  return cells.map(csvCell).join(',')
}

/** Quarter and year of "today", in the centre's time zone rather than UTC. */
export function currentQuarter(now: Date = new Date()): {
  quarter: number
  year: number
} {
  const today = todayIST(now)
  const month = Number(today.slice(5, 7))
  return {
    quarter: Math.floor((month - 1) / 3) + 1,
    year: Number(today.slice(0, 4)),
  }
}

/** First and last day of a calendar quarter. */
export function quarterRange(quarter: number, year: number): ExportRange {
  const start = new Date(Date.UTC(year, (quarter - 1) * 3, 1))
  const end = new Date(Date.UTC(year, quarter * 3, 0))
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  }
}
