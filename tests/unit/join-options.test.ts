import { describe, expect, it } from 'vitest'

import { isJoinGuideId, toFacultyOptions, toGuideOptions } from '@/app/join/guide-options'

const GUIDE = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

describe('toFacultyOptions', () => {
  it('sends only an id and a display name', () => {
    const rows = [
      { id: GUIDE, full_name: 'Dr Rao', group_id: 'group-1', email: 'rao@cqst' },
    ]

    const options = toFacultyOptions(rows)

    expect(options).toEqual([{ id: GUIDE, fullName: 'Dr Rao' }])
    expect(Object.keys(options[0] ?? {})).toEqual(['id', 'fullName'])
  })

  it('deduplicates repeated grants and drops blank names', () => {
    const rows = [
      { id: GUIDE, full_name: 'Dr Rao' },
      { id: GUIDE, full_name: 'Dr Rao' },
      { id: OTHER, full_name: '   ' },
    ]

    expect(toFacultyOptions(rows)).toEqual([{ id: GUIDE, fullName: 'Dr Rao' }])
  })

  it('sorts by display name', () => {
    const rows = [
      { id: OTHER, full_name: 'Prof Zeta' },
      { id: GUIDE, full_name: 'Dr Alpha' },
    ]

    expect(toFacultyOptions(rows).map((row) => row.fullName)).toEqual([
      'Dr Alpha',
      'Prof Zeta',
    ])
  })
})

describe('toGuideOptions', () => {
  it('returns only the chosen guide groups and projects', () => {
    const groups = [
      { id: 'g1', name: 'Quantum Optics', advisor_id: GUIDE },
      { id: 'g2', name: 'Other Group', advisor_id: OTHER },
      { id: 'g3', name: 'No Advisor', advisor_id: null },
    ]
    const projects = [
      {
        id: 'p1',
        code: 'QST-01',
        title: 'Quantum sensing',
        pi_id: GUIDE,
        agency: 'ANRF',
      },
      {
        id: 'p2',
        code: 'QST-02',
        title: 'Other project',
        pi_id: OTHER,
        agency: 'DST',
      },
    ]

    const options = toGuideOptions(groups, projects, GUIDE)

    expect(options.groups).toEqual([{ id: 'g1', name: 'Quantum Optics' }])
    expect(options.projects).toEqual([
      { id: 'p1', code: 'QST-01', title: 'Quantum sensing' },
    ])
  })

  it('never carries agency, PI or advisor internals to the browser', () => {
    const groups = [{ id: 'g1', name: 'Quantum Optics', advisor_id: GUIDE }]
    const projects = [
      {
        id: 'p1',
        code: 'QST-01',
        title: 'Quantum sensing',
        pi_id: GUIDE,
        agency: 'ANRF',
      },
    ]

    const options = toGuideOptions(groups, projects, GUIDE)

    expect(Object.keys(options.groups[0] ?? {})).toEqual(['id', 'name'])
    expect(Object.keys(options.projects[0] ?? {})).toEqual(['id', 'code', 'title'])
    expect(JSON.stringify(options)).not.toContain('ANRF')
    expect(JSON.stringify(options)).not.toContain('pi_id')
    expect(JSON.stringify(options)).not.toContain('advisor_id')
  })

  it('returns empty lists for a guide with no rows', () => {
    expect(toGuideOptions([], [], GUIDE)).toEqual({ groups: [], projects: [] })
    expect(toGuideOptions(undefined, undefined, GUIDE)).toEqual({
      groups: [],
      projects: [],
    })
  })
})

describe('isJoinGuideId', () => {
  it('accepts a UUID and rejects anything else', () => {
    expect(isJoinGuideId(GUIDE)).toBe(true)
    expect(isJoinGuideId('all')).toBe(false)
    expect(isJoinGuideId('')).toBe(false)
    expect(isJoinGuideId(null)).toBe(false)
  })
})
