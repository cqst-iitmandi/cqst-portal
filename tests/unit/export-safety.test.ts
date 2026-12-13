import { describe, expect, it } from 'vitest'

import {
  buildExportMeta,
  csvCell,
  csvRow,
  currentQuarter,
  EXPORT_MAX_RANGE_DAYS,
  exportTotalLabel,
  ExportError,
  inclusiveDaySpan,
  quarterRange,
  validateExportRange,
} from '@/server/reports/export-safety'

/**
 * The export contract that has no database in it.
 *
 * Three audit findings live here: a `'use server'` builder could be called with
 * a century-wide range (audit 08 §5), a capped register printed its cap as the
 * total (§5), and a CSV cell beginning `= + - @` is executed by Excel (§6).
 * These tests pin the rules so the route and the action cannot drift apart.
 */

function expectExportError(fn: () => unknown, status: number): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(ExportError)
    expect((error as ExportError).status).toBe(status)
    return
  }
  throw new Error('expected an ExportError')
}

describe('validateExportRange', () => {
  it('accepts a quarter and a full leap year', () => {
    expect(validateExportRange('2026-01-01', '2026-03-31')).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    })
    expect(validateExportRange('2024-01-01', '2024-12-31')).toEqual({
      from: '2024-01-01',
      to: '2024-12-31',
    })
  })

  it('trims the values a query string carries', () => {
    expect(validateExportRange(' 2026-01-01 ', '2026-01-31 ')).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    })
  })

  it('rejects a reversed range', () => {
    expectExportError(() => validateExportRange('2026-02-01', '2026-01-01'), 400)
  })

  it('rejects malformed and impossible dates', () => {
    expectExportError(() => validateExportRange('01-01-2026', '2026-12-31'), 400)
    expectExportError(() => validateExportRange('2026-02-30', '2026-12-31'), 400)
    expectExportError(() => validateExportRange('2026-13-01', '2026-12-31'), 400)
  })

  it('rejects a non-string payload, as a direct action call would send', () => {
    expectExportError(() => validateExportRange(undefined, undefined), 400)
    expectExportError(() => validateExportRange(20260101, 20261231), 400)
    expectExportError(() => validateExportRange({ from: '2026-01-01' }, null), 400)
  })

  it('rejects a range that starts before the portal existed', () => {
    expectExportError(() => validateExportRange('1900-01-01', '1901-01-01'), 422)
  })

  it('rejects an oversized range rather than truncating it silently', () => {
    const from = '2024-01-01'
    const beyond = '2025-01-01'
    expect(inclusiveDaySpan(from, beyond)).toBe(EXPORT_MAX_RANGE_DAYS + 1)
    expectExportError(() => validateExportRange(from, beyond), 422)
  })
})

describe('inclusiveDaySpan', () => {
  it('counts both ends', () => {
    expect(inclusiveDaySpan('2026-01-01', '2026-01-01')).toBe(1)
    expect(inclusiveDaySpan('2026-01-01', '2026-01-31')).toBe(31)
    expect(inclusiveDaySpan('2024-02-28', '2024-03-01')).toBe(3)
  })

  it('returns 0 for an unusable pair', () => {
    expect(inclusiveDaySpan('2026-02-01', '2026-01-01')).toBe(0)
    expect(inclusiveDaySpan('nope', '2026-01-01')).toBe(0)
  })
})

describe('csvCell', () => {
  it('defuses every formula prefix, including a DDE payload', () => {
    expect(csvCell('=HYPERLINK("http://attacker.example","Open")')).toBe(
      `"'=HYPERLINK(""http://attacker.example"",""Open"")"`,
    )
    expect(csvCell("=cmd|'/c calc'!A0")).toBe("'=cmd|'/c calc'!A0")
    expect(csvCell('+1+1')).toBe("'+1+1")
    expect(csvCell('-2+3')).toBe("'-2+3")
    expect(csvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")
  })

  it('defuses a formula hidden behind whitespace or a control character', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1")
    expect(csvCell('\t=1+1')).toBe("'\t=1+1")
    expect(csvCell('\r=1+1')).toBe('"\'\r=1+1"')
  })

  it('quotes delimiters and doubles embedded quotes', () => {
    expect(csvCell('Varma, D. S. N.')).toBe('"Varma, D. S. N."')
    expect(csvCell('he said "no"')).toBe('"he said ""no"""')
  })

  it('leaves ordinary values untouched', () => {
    expect(csvCell('Dandu S N Venkata Pavan Raghavendra Varma')).toBe(
      'Dandu S N Venkata Pavan Raghavendra Varma',
    )
    expect(csvCell('2026-12-13')).toBe('2026-12-13')
    expect(csvCell('s26072@students.iitmandi.ac.in')).toBe(
      's26072@students.iitmandi.ac.in',
    )
  })
})

describe('csvRow', () => {
  it('joins the defused cells with commas', () => {
    expect(csvRow(['=1+1', 'ok', 'a,b'])).toBe(`'=1+1,ok,"a,b"`)
  })
})

describe('buildExportMeta / exportTotalLabel', () => {
  it('reports a complete file as complete', () => {
    const meta = buildExportMeta({
      orgId: 'org-1',
      orgCode: 'CQST',
      from: '2026-01-01',
      to: '2026-03-31',
      rows: 12,
      totalRows: 12,
      generatedAt: '2026-12-13T00:00:00.000Z',
    })

    expect(meta.truncated).toBe(false)
    expect(meta.totalRows).toBe(12)
    expect(exportTotalLabel(meta)).toBe('Total (12 records)')
  })

  it('reports a capped file as truncated, not as the total', () => {
    const meta = buildExportMeta({
      orgId: 'org-1',
      orgCode: 'CQST',
      from: '2026-01-01',
      to: '2026-12-31',
      rows: 5_000,
      totalRows: 7_312,
      generatedAt: '2026-12-13T00:00:00.000Z',
    })

    expect(meta.truncated).toBe(true)
    expect(meta.totalRows).toBe(7_312)
    expect(exportTotalLabel(meta)).toContain('first 5000 of 7312')
    expect(exportTotalLabel(meta)).toContain('truncated')
  })

  it('never claims fewer total rows than rows shown', () => {
    const meta = buildExportMeta({
      orgId: 'org-1',
      orgCode: 'CQST',
      rows: 4,
      totalRows: 2,
    })
    expect(meta.totalRows).toBe(4)
    expect(meta.truncated).toBe(false)
  })

  it('accepts a null count, as a failed count returns', () => {
    const meta = buildExportMeta({
      orgId: 'org-1',
      orgCode: 'CQST',
      rows: 3,
      totalRows: null,
    })
    expect(meta.totalRows).toBe(3)
    expect(meta.truncated).toBe(false)
    expect(meta.limit).toBe(5_000)
  })
})

describe('currentQuarter / quarterRange', () => {
  it('uses IST, so 00:30 on 1 April is Q2', () => {
    expect(currentQuarter(new Date('2026-03-31T19:00:00Z'))).toEqual({
      quarter: 2,
      year: 2026,
    })
  })

  it('is still Q1 at 22:30 IST on 31 March', () => {
    expect(currentQuarter(new Date('2026-03-31T17:00:00Z'))).toEqual({
      quarter: 1,
      year: 2026,
    })
  })

  it('maps a quarter to its first and last day', () => {
    expect(quarterRange(1, 2026)).toEqual({ from: '2026-01-01', to: '2026-03-31' })
    expect(quarterRange(4, 2026)).toEqual({ from: '2026-10-01', to: '2026-12-31' })
    expect(quarterRange(1, 2024)).toEqual({ from: '2024-01-01', to: '2024-03-31' })
  })
})
