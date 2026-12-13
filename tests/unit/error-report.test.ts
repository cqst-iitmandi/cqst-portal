import { describe, expect, it } from 'vitest'

import {
  INCIDENT_FORM_PATH,
  digestOf,
  incidentReportPath,
  safeReportRef,
} from '@/lib/error-report'

/**
 * The crash page is the one screen a hostile string could reach (a digest is
 * server-produced, but the page must not trust it). Only a short opaque token
 * is echoed, pre-filled or linked (audit 08 §36).
 */

describe('safeReportRef', () => {
  it('keeps a normal Next digest', () => {
    expect(safeReportRef('1234567890')).toBe('1234567890')
    expect(safeReportRef('aBc_-123456')).toBe('aBc_-123456')
  })

  it('trims incidental whitespace', () => {
    expect(safeReportRef('  1234567890  ')).toBe('1234567890')
  })

  it('refuses a message, a path or a query string', () => {
    expect(safeReportRef('Database error saving new user')).toBeNull()
    expect(safeReportRef('/admin/users?x=1')).toBeNull()
    expect(safeReportRef('../../etc/passwd')).toBeNull()
    expect(safeReportRef('javascript:alert(1)')).toBeNull()
  })

  it('refuses something too short to be a digest, or absurdly long', () => {
    expect(safeReportRef('abc')).toBeNull()
    expect(safeReportRef('a'.repeat(65))).toBeNull()
  })

  it('refuses a missing value', () => {
    expect(safeReportRef(undefined)).toBeNull()
    expect(safeReportRef(null)).toBeNull()
    expect(safeReportRef('')).toBeNull()
  })
})

describe('digestOf', () => {
  it('reads the digest of a forwarded Error', () => {
    expect(digestOf(Object.assign(new Error('boom'), { digest: '1234567890' }))).toBe(
      '1234567890',
    )
  })

  it('refuses a raw thrown value, which is what a Client Component sends', () => {
    expect(digestOf('boom')).toBeNull()
    expect(digestOf(null)).toBeNull()
    expect(digestOf(undefined)).toBeNull()
    expect(digestOf(42)).toBeNull()
    expect(digestOf(new Error('no digest here'))).toBeNull()
  })

  it('refuses a digest-shaped message', () => {
    expect(digestOf({ digest: 'not a digest' })).toBeNull()
    expect(digestOf({ digest: 1234567890 })).toBeNull()
  })
})

describe('incidentReportPath', () => {
  it('links to the fixed incident form when there is no usable reference', () => {
    expect(incidentReportPath(undefined)).toBe(INCIDENT_FORM_PATH)
    expect(incidentReportPath('not a digest at all')).toBe(INCIDENT_FORM_PATH)
    expect(INCIDENT_FORM_PATH).toBe('/bugs')
  })

  it('pre-fills only the opaque reference', () => {
    expect(incidentReportPath('1234567890')).toBe('/bugs?ref=1234567890')
  })

  it('cannot be redirected off-site', () => {
    const path = incidentReportPath('//attacker.example')
    expect(path).toBe(INCIDENT_FORM_PATH)
    expect(path.startsWith('/')).toBe(true)
  })
})
