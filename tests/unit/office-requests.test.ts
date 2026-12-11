import { describe, expect, it } from 'vitest'

import {
  isRequestFilter,
  isRequestQueueFilter,
  matchesRequestFilter,
  requestCategoryLabel,
  requestStatusLabel,
  requestStatusVariant,
} from '@/components/requests/copy'
import { requestDay, requestMoney } from '@/components/requests/format'

const ALL_STATUSES = [
  'open',
  'under_review',
  'approved',
  'rejected',
  'fulfilled',
  'cancelled',
] as const

describe('office request filters', () => {
  it('splits every status into exactly one member filter', () => {
    for (const status of ALL_STATUSES) {
      const matches = ['open', 'decided'] as const
      const hits = matches.filter((filter) => matchesRequestFilter(status, filter))
      expect(hits).toHaveLength(1)
      expect(matchesRequestFilter(status, 'all')).toBe(true)
    }
  })

  it('keeps open and in-review requests under Open, closed ones under Decided', () => {
    expect(matchesRequestFilter('open', 'open')).toBe(true)
    expect(matchesRequestFilter('under_review', 'open')).toBe(true)
    expect(matchesRequestFilter('approved', 'open')).toBe(false)
    expect(matchesRequestFilter('cancelled', 'decided')).toBe(true)
  })

  it('rejects unknown query values instead of trusting them', () => {
    expect(isRequestFilter('open')).toBe(true)
    expect(isRequestFilter('bogus')).toBe(false)
    expect(isRequestFilter(undefined)).toBe(false)
    expect(isRequestQueueFilter('fulfilled')).toBe(true)
    expect(isRequestQueueFilter('bogus')).toBe(false)
  })
})

describe('office request labels', () => {
  it('labels every category and status, falling back to the raw value', () => {
    expect(requestCategoryLabel('procurement')).toBe('Procurement')
    expect(requestCategoryLabel('unknown-category')).toBe('unknown-category')
    expect(requestStatusLabel('under_review')).toBe('With the office')
    expect(requestStatusLabel('nonsense')).toBe('nonsense')
  })

  it('maps a decided request to a settled stamp and a live one to pending', () => {
    expect(requestStatusVariant('approved')).toBe('approved')
    expect(requestStatusVariant('fulfilled')).toBe('approved')
    expect(requestStatusVariant('rejected')).toBe('rejected')
    expect(requestStatusVariant('under_review')).toBe('info')
    expect(requestStatusVariant('cancelled')).toBe('neutral')
    expect(requestStatusVariant('open')).toBe('pending')
  })
})

describe('office request formatting', () => {
  it('renders a date column without shifting the day', () => {
    expect(requestDay('2026-12-09')).toBe('9 Dec 2026')
    expect(requestDay(null)).toBe('—')
  })

  it('renders an estimate in the request currency, and a dash when absent', () => {
    expect(requestMoney(25000, 'INR')).toContain('25,000')
    expect(requestMoney(null, 'INR')).toBe('—')
  })
})
