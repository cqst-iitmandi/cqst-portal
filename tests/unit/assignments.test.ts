import { describe, expect, it } from 'vitest'

import {
  assignmentKindLabel,
  assignmentLifecycle,
  assignmentStatusLabel,
  assignmentStatusStamp,
  canSuperviseAssignments,
  formatAssignmentDate,
  latestLiveEnd,
  remainingDays,
  type AssignmentRecord,
  type AssignmentWindow,
} from '@/lib/assignments'
import { accessEndsMessage, lifecycleNote, remainingDaysMessage } from '@/components/student-access/copy'

const TODAY = '2026-12-13'

function window(overrides: Partial<AssignmentWindow> = {}): AssignmentWindow {
  return {
    startsOn: '2026-08-01',
    endsOn: '2027-05-31',
    status: 'active',
    ...overrides,
  }
}

function record(overrides: Partial<AssignmentRecord> = {}): AssignmentRecord {
  return {
    id: 'assignment-1',
    kind: 'mtp',
    internshipKind: null,
    title: 'Supervised project',
    term: '2026-27 H2',
    personName: 'Student Name',
    leadName: 'Guide Name',
    orgName: 'CQST',
    stipendAmount: null,
    ...window(),
    ...overrides,
  }
}

describe('assignment lifecycle (0049)', () => {
  it('treats a dated row inside its range as live, including the last day', () => {
    expect(assignmentLifecycle(window(), TODAY)).toBe('live')
    expect(
      assignmentLifecycle(window({ startsOn: TODAY, endsOn: TODAY }), TODAY),
    ).toBe('live')
  })

  it('treats an open-ended active internship as live', () => {
    expect(assignmentLifecycle(window({ endsOn: null }), TODAY)).toBe('live')
  })

  it('is upcoming before the start date', () => {
    expect(
      assignmentLifecycle(window({ startsOn: '2027-01-05', endsOn: '2027-05-31' }), TODAY),
    ).toBe('upcoming')
  })

  it('has ended the day after the inclusive end date', () => {
    expect(
      assignmentLifecycle(window({ endsOn: '2026-12-12' }), TODAY),
    ).toBe('ended')
  })

  it('treats a completed or cancelled row as closed whatever its dates', () => {
    expect(assignmentLifecycle(window({ status: 'completed' }), TODAY)).toBe('closed')
    expect(assignmentLifecycle(window({ status: 'cancelled' }), TODAY)).toBe('closed')
  })
})

describe('remaining days', () => {
  it('counts whole days after today and reports the last day as zero', () => {
    expect(remainingDays('2026-12-14', TODAY)).toBe(1)
    expect(remainingDays('2026-12-20', TODAY)).toBe(7)
    expect(remainingDays(TODAY, TODAY)).toBe(0)
  })

  it('never goes negative once the end date has passed', () => {
    expect(remainingDays('2026-12-01', TODAY)).toBe(0)
  })

  it('returns null when there is no end date or the date is unusable', () => {
    expect(remainingDays(null, TODAY)).toBeNull()
    expect(remainingDays('not-a-date', TODAY)).toBeNull()
    expect(remainingDays('2027-01-01', 'not-a-date')).toBeNull()
  })
})

describe('latest live end', () => {
  it('returns the furthest end date among live rows only', () => {
    const rows: AssignmentWindow[] = [
      window({ endsOn: '2027-05-31' }),
      window({ startsOn: '2026-01-01', endsOn: '2027-07-31' }),
      window({ startsOn: '2027-01-05', endsOn: '2027-12-31' }),
      window({ status: 'cancelled', endsOn: '2028-01-01' }),
    ]
    expect(latestLiveEnd(rows, TODAY)).toBe('2027-07-31')
  })

  it('is null when the only live row is open-ended', () => {
    expect(latestLiveEnd([window({ endsOn: null })], TODAY)).toBeNull()
  })

  it('is null with no rows', () => {
    expect(latestLiveEnd([], TODAY)).toBeNull()
  })
})

describe('presentation helpers', () => {
  it('formats an ISO day without shifting it', () => {
    expect(formatAssignmentDate('2027-05-31')).toBe('31 May 2027')
    expect(formatAssignmentDate(null)).toBe('—')
    expect(formatAssignmentDate('not-a-date')).toBe('not-a-date')
  })

  it('names the assignment kind and status', () => {
    expect(assignmentKindLabel('mtp', null)).toBe('MTP')
    expect(assignmentKindLabel('internship', 'external')).toBe('Internship · external')
    expect(assignmentKindLabel('internship', 'internal')).toBe('Internship · internal')
    expect(assignmentKindLabel('internship', null)).toBe('Internship')

    expect(assignmentStatusLabel('active')).toBe('Active')
    expect(assignmentStatusLabel('completed')).toBe('Completed')
    expect(assignmentStatusLabel('cancelled')).toBe('Cancelled')
    expect(assignmentStatusLabel('something_else')).toBe('something_else')
  })

  it('maps status to a stamp tone', () => {
    expect(assignmentStatusStamp('active')).toBe('approved')
    expect(assignmentStatusStamp('cancelled')).toBe('rejected')
    expect(assignmentStatusStamp('completed')).toBe('neutral')
  })
})

describe('supervisor roles', () => {
  it('allows the roles that can carry an assignment', () => {
    expect(canSuperviseAssignments(['prof'])).toBe(true)
    expect(canSuperviseAssignments(['chair'])).toBe(true)
    expect(canSuperviseAssignments(['office'])).toBe(true)
    expect(canSuperviseAssignments(['super_admin'])).toBe(true)
  })

  it('does not treat a general member as a supervisor', () => {
    expect(canSuperviseAssignments(['phd'])).toBe(false)
    expect(canSuperviseAssignments(['btech'])).toBe(false)
    expect(canSuperviseAssignments(['intern'])).toBe(false)
    expect(canSuperviseAssignments([])).toBe(false)
  })
})

describe('access-end copy', () => {
  it('says "ends today" on the inclusive last day, not "0 days remain"', () => {
    expect(accessEndsMessage(TODAY, TODAY)).toBe('Access ends today.')
  })

  it('names the date and the whole days left', () => {
    expect(accessEndsMessage('2026-12-20', TODAY)).toBe(
      'Access ends on 20 Dec 2026 — 7 days remain.',
    )
    expect(accessEndsMessage('2026-12-14', TODAY)).toBe(
      'Access ends on 14 Dec 2026 — 1 day remains.',
    )
  })

  it('is honest about an open-ended assignment and an ended date', () => {
    expect(accessEndsMessage(null, TODAY)).toContain('open-ended')
    expect(accessEndsMessage('2026-12-01', TODAY)).toBe('Access ended on 1 Dec 2026.')
  })

  it('gives the compact remaining-days value', () => {
    expect(remainingDaysMessage(TODAY, TODAY)).toBe('Ends today')
    expect(remainingDaysMessage('2026-12-14', TODAY)).toBe('1 day')
    expect(remainingDaysMessage('2026-12-20', TODAY)).toBe('7 days')
    expect(remainingDaysMessage(null, TODAY)).toBe('No end date set')
  })

  it('gives a past row a history line instead of an access warning', () => {
    expect(
      lifecycleNote(record({ status: 'completed', endsOn: '2026-11-30' }), TODAY),
    ).toBe('Completed — access has ended.')
    expect(
      lifecycleNote(record({ startsOn: '2027-01-05', endsOn: '2027-05-31' }), TODAY),
    ).toBe('Access begins on 5 Jan 2027.')
  })
})
