import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { committeeKindDescription } from '@/components/committees/format'
import { pageTitleForPath } from '@/components/layout/page-titles'
import { progressCopy } from '@/components/progress/copy'
import {
  annualReportLabel,
  annualReportWindowRange,
  annualReportWindowState,
  isAnnualReportForWindow,
  type AnnualReportWindow,
} from '@/components/progress/window'

/**
 * The report surface is annual, not a monthly cadence.
 *
 * These pin the office window (reused `review_cycles`), the one-report-per-year
 * rule and the copy, so a later edit cannot quietly turn the page back into a
 * continuous progress tracker or let the form invent its own period.
 */

const WINDOW: AnnualReportWindow = {
  id: '11111111-1111-4111-8111-111111111111',
  year: 2026,
  kind: 'dc',
  opensOn: '2026-11-01',
  closesOn: '2026-11-30',
  graceUntil: null,
  frozenAt: null,
}

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('annualReportWindowState', () => {
  it('is not-set when the office has published no window', () => {
    expect(annualReportWindowState(null, '2026-11-15')).toBe('not-set')
  })

  it('is upcoming before the opening day', () => {
    expect(annualReportWindowState(WINDOW, '2026-10-31')).toBe('upcoming')
  })

  it('is open from the first day through the last day', () => {
    expect(annualReportWindowState(WINDOW, '2026-11-01')).toBe('open')
    expect(annualReportWindowState(WINDOW, '2026-11-30')).toBe('open')
  })

  it('honours a grace day and then closes', () => {
    const withGrace = { ...WINDOW, graceUntil: '2026-12-05' }
    expect(annualReportWindowState(withGrace, '2026-12-05')).toBe('open')
    expect(annualReportWindowState(withGrace, '2026-12-06')).toBe('closed')
  })

  it('is closed after the ordinary last day', () => {
    expect(annualReportWindowState(WINDOW, '2026-12-01')).toBe('closed')
  })

  it('is frozen whenever the office froze the window, whatever the dates', () => {
    const frozen = { ...WINDOW, frozenAt: '2026-11-10T05:00:00.000Z' }
    expect(annualReportWindowState(frozen, '2026-11-15')).toBe('frozen')
  })
})

describe('annual report labels', () => {
  it('names the committee and the year', () => {
    expect(annualReportLabel('dc', 2026)).toBe('DC annual report 2026')
    expect(annualReportLabel('apc', 2026)).toBe('APC annual report 2026')
  })

  it('shows the office window including grace', () => {
    expect(annualReportWindowRange(WINDOW)).toBe('1 Nov 2026 – 30 Nov 2026')
    expect(
      annualReportWindowRange({ ...WINDOW, graceUntil: '2026-12-05' }),
    ).toBe('1 Nov 2026 – 5 Dec 2026')
  })
})

describe('isAnnualReportForWindow', () => {
  it('matches the recorded cycle', () => {
    expect(
      isAnnualReportForWindow(
        { reviewCycleId: WINDOW.id, periodStart: null },
        WINDOW,
      ),
    ).toBe(true)
  })

  it('treats a pre-window report whose period starts in the year as that year', () => {
    expect(
      isAnnualReportForWindow(
        { reviewCycleId: null, periodStart: '2026-01-01' },
        WINDOW,
      ),
    ).toBe(true)
  })

  it('rejects another year or another cycle', () => {
    expect(
      isAnnualReportForWindow(
        { reviewCycleId: null, periodStart: '2025-01-01' },
        WINDOW,
      ),
    ).toBe(false)
    expect(
      isAnnualReportForWindow(
        { reviewCycleId: '22222222-2222-4222-8222-222222222222', periodStart: '2026-01-01' },
        WINDOW,
      ),
    ).toBe(false)
  })
})

describe('the surface is annual, not monthly', () => {
  it('describes one report inside the office window', () => {
    expect(progressCopy.description).toMatch(/one report window each year/i)
    expect(progressCopy.description.toLowerCase()).not.toMatch(/six-monthly|monthly/)
    expect(progressCopy.title).toMatch(/annual/i)
  })

  it('describes the committees as annual review bodies', () => {
    for (const kind of ['dc', 'apc'] as const) {
      expect(committeeKindDescription(kind).toLowerCase()).toContain('annual')
      expect(committeeKindDescription(kind).toLowerCase()).not.toContain('six-monthly')
    }
  })

  it('names the page even if the sidebar link is removed', () => {
    expect(pageTitleForPath('/progress')?.label).toBe('Annual DC/APC report')
  })

  it('derives the period and the cycle on the server, never from the form', () => {
    const action = read('src/server/actions/progress.ts')
    expect(action).toContain('review_cycle_id: window.id')
    expect(action).toContain('period_label: periodLabel')
    expect(action).toContain('annualReportLabel(window.kind, window.year)')
    expect(action).toContain('REPORT_ALREADY_FILED_MESSAGE')
    expect(action).not.toContain("formData.get('periodLabel')")

    const form = read('src/components/progress/submit-form.tsx')
    expect(form).not.toContain('periodStart')
    expect(form).not.toContain('periodEnd')
  })
})
