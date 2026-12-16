import { describe, expect, it } from 'vitest'

import { istDateKey } from '@/components/calendar/format'
import {
  academicToItem,
  bookingToItem,
  claimCycleToItem,
  eventDraftToItem,
  eventToItem,
  hallBlockToItem,
  isAcademicItemVisibleTo,
  meetingToItem,
  officeRequestToItem,
  reviewCycleToItem,
  taskSourceFor,
  taskToItem,
  type CalendarViewer,
} from '@/components/calendar/mapping'

const ist = (date: string, time = '10:00'): string =>
  new Date(`${date}T${time}:00+05:30`).toISOString()

function viewer(overrides: Partial<CalendarViewer> = {}): CalendarViewer {
  return {
    id: 'u1',
    roles: ['phd'],
    groupIds: new Set(['g1']),
    projectIds: new Set(['p1']),
    ...overrides,
  }
}

describe('isAcademicItemVisibleTo', () => {
  it('shows an untargeted item to everyone', () => {
    expect(
      isAcademicItemVisibleTo({ target_group_id: null, target_roles: [] }, viewer()),
    ).toBe(true)
  })

  it('shows a group item only to that group', () => {
    expect(
      isAcademicItemVisibleTo({ target_group_id: 'g1', target_roles: [] }, viewer()),
    ).toBe(true)
    expect(
      isAcademicItemVisibleTo({ target_group_id: 'g2', target_roles: [] }, viewer()),
    ).toBe(false)
  })

  it('shows a role item only to that role', () => {
    expect(
      isAcademicItemVisibleTo({ target_group_id: null, target_roles: ['prof'] }, viewer()),
    ).toBe(false)
    expect(
      isAcademicItemVisibleTo({ target_group_id: null, target_roles: ['phd'] }, viewer()),
    ).toBe(true)
  })

  it('lets the group target win when both are set, matching the notify rule', () => {
    expect(
      isAcademicItemVisibleTo({ target_group_id: 'g1', target_roles: ['prof'] }, viewer()),
    ).toBe(true)
  })
})

describe('taskSourceFor', () => {
  const base = {
    group_id: null,
    project_id: null,
    assigned_to: null,
    created_by: 'someone-else',
  }

  it('treats a task assigned to the viewer as personal', () => {
    expect(taskSourceFor({ ...base, assigned_to: 'u1' }, viewer())).toBe('personal')
  })

  it('treats a task the viewer created as personal', () => {
    expect(taskSourceFor({ ...base, created_by: 'u1' }, viewer())).toBe('personal')
  })

  it('hides another person’s unshared task, even from staff', () => {
    expect(taskSourceFor(base, viewer({ roles: ['office'] }))).toBeNull()
  })

  it('shows a group task to a member', () => {
    expect(taskSourceFor({ ...base, group_id: 'g1' }, viewer())).toBe('group')
  })

  it('shows a project task to a member', () => {
    expect(taskSourceFor({ ...base, project_id: 'p1' }, viewer())).toBe('group')
  })

  it('does not turn a group task into a personal one when the viewer is outside it', () => {
    expect(
      taskSourceFor({ ...base, group_id: 'g2', assigned_to: 'u1' }, viewer()),
    ).toBeNull()
  })
})

describe('row to item mapping', () => {
  it('places an all-day event at IST midnight and keeps a multi-day range', () => {
    const mapped = eventToItem({
      id: 'e1',
      slug: 'winter-school',
      title: 'Winter school',
      kind: 'workshop',
      starts_at: ist('2026-12-18', '00:00'),
      ends_at: ist('2026-12-20', '23:59'),
      all_day: true,
      location: 'LT-1',
    })

    expect(mapped.source).toBe('event')
    expect(mapped.allDay).toBe(true)
    expect(istDateKey(mapped.startsAt)).toBe('2026-12-18')
    expect(mapped.endsOnKey).toBe('2026-12-20')
    expect(mapped.href).toBe('/calendar/winter-school')
    expect(mapped.detail).toBe('Workshop · LT-1')
  })

  it('keeps a meeting’s room as its detail line', () => {    const mapped = meetingToItem(
      {
        id: 'm1',
        title: 'Group review',
        starts_at: ist('2026-12-18', '15:00'),
        ends_at: ist('2026-12-18', '16:00'),
      },
      'Seminar room',
      null,
    )

    expect(mapped.source).toBe('meeting')
    expect(mapped.detail).toBe('Seminar room')
  })

  it('skips an office request that has no needed-by date', () => {
    expect(
      officeRequestToItem({
        id: 'r1',
        ref: 'CQST/REQ/2026/0001',
        title: 'Projector',
        category: 'procurement',
        status: 'open',
        needed_by: null,
      }),
    ).toBeNull()
  })

  it('skips a decided-away office request', () => {
    expect(
      officeRequestToItem({
        id: 'r1',
        ref: null,
        title: 'Projector',
        category: 'procurement',
        status: 'cancelled',
        needed_by: '2026-12-20',
      }),
    ).toBeNull()
  })

  it('puts a live office request on its needed-by day', () => {
    const mapped = officeRequestToItem({
      id: 'r1',
      ref: 'CQST/REQ/2026/0001',
      title: 'Projector',
      category: 'procurement',
      status: 'approved',
      needed_by: '2026-12-20',
    })

    expect(mapped).not.toBeNull()
    expect(mapped?.source).toBe('office')
    expect(mapped?.allDay).toBe(true)
    expect(istDateKey(mapped?.startsAt ?? '')).toBe('2026-12-20')
    expect(mapped?.href).toBe('/requests/r1')
  })

  it('marks a personal task private and leaves a group task shared', () => {
    const row = {
      id: 't1',
      title: 'Read chapter 3',
      category: 'reading' as const,
      priority: 'normal' as const,
      due_at: ist('2026-12-18', '17:00'),
    }

    expect(taskToItem(row, 'personal', null)?.private).toBe(true)
    expect(taskToItem(row, 'group', 'CQST-AI')?.private).toBe(false)
    expect(taskToItem({ ...row, due_at: null }, 'personal', null)).toBeNull()
  })

  it('links an academic item to the calendar list', () => {
    const mapped = academicToItem({
      id: 'a1',
      item_type: 'holiday',
      title: 'Winter break',
      starts_on: '2026-12-19',
      ends_on: '2026-12-28',
    })

    expect(mapped.source).toBe('holiday')
    expect(mapped.endsOnKey).toBe('2026-12-28')
    expect(mapped.href).toBe('/calendar')
  })

  it('renders DC and APC review windows as office deadlines', () => {
    const mapped = reviewCycleToItem({
      id: 'c1',
      year: 2026,
      kind: 'dc',
      closes_on: '2026-12-31',
    })

    expect(mapped.source).toBe('office')
    expect(mapped.title).toContain('DC')
    expect(mapped.href).toBe('/progress')
  })

  it('renders a claim window close as an office deadline', () => {
    const mapped = claimCycleToItem({
      id: 'c2',
      year: 2026,
      closes_on: '2027-01-15',
    })

    expect(mapped.source).toBe('office')
    expect(mapped.href).toBe('/claims')
  })
})

describe('hall bookings and blocks', () => {
  const booking = {
    id: 'b1',
    requested_by: 'u2',
    title: 'PhD defence — Rohan Iyer',
    purpose: 'Doctoral thesis defence',
    requester_name: 'Rohan Iyer',
    starts_at: ist('2026-12-18', '10:00'),
    ends_at: ist('2026-12-18', '12:00'),
    status: 'confirmed' as const,
  }

  it('names the booking, who booked it and the purpose for every member', () => {
    const mapped = bookingToItem(booking, 'Common Hall', viewer())

    expect(mapped.source).toBe('booking')
    expect(mapped.title).toBe(booking.title)
    expect(mapped.detail).toBe(
      'Common Hall · By Rohan Iyer · For: Doctoral thesis defence',
    )
    expect(mapped.href).toBe('/bookings')
  })

  it('shows the viewer’s own booking by name and links to it', () => {
    const mapped = bookingToItem(
      { ...booking, requested_by: 'u1' },
      'Common Hall',
      viewer(),
    )

    expect(mapped.title).toBe(booking.title)
    expect(mapped.href).toBe('/bookings/b1')
  })

  it('lets the office read every booking', () => {
    const mapped = bookingToItem(booking, 'Common Hall', viewer({ roles: ['office'] }))

    expect(mapped.title).toBe(booking.title)
    expect(mapped.href).toBe('/bookings/b1')
  })

  it('marks a pending hold as awaiting the office', () => {
    const mapped = bookingToItem(
      { ...booking, status: 'requested' },
      'Seminar room',
      viewer(),
    )

    expect(mapped.detail).toBe(
      'Seminar room · By Rohan Iyer · For: Doctoral thesis defence · requested, awaiting the office',
    )
  })

  it('falls back to a generic title for a masked placeholder', () => {
    const mapped = bookingToItem(
      { ...booking, title: 'Booked' },
      'Common Hall',
      viewer({ roles: ['office'] }),
    )

    expect(mapped.title).toBe('Hall booking')
    expect(mapped.href).toBe('/bookings')
  })

  it('renders a maintenance block as its own source with the reason', () => {
    const mapped = hallBlockToItem(
      {
        id: 'blk1',
        room_id: 'room-1',
        starts_at: ist('2026-12-20', '08:00'),
        ends_at: ist('2026-12-20', '18:00'),
        reason: 'Floor polishing',
      },
      'Common Hall',
    )

    expect(mapped.source).toBe('hall-blocked')
    expect(mapped.title).toBe('Hall blocked — Common Hall')
    expect(mapped.detail).toBe('Floor polishing')
    expect(mapped.href).toBe('/bookings')
  })
})

describe('event drafts', () => {
  const row = {
    id: 'e2',
    slug: 'draft-talk',
    title: 'Unconfirmed talk',
    kind: 'talk',
    starts_at: ist('2026-12-19', '11:00'),
    ends_at: ist('2026-12-19', '12:00'),
    all_day: false,
    location: 'A14',
  }

  it('gives a draft its own source, a Draft tag and private visibility', () => {
    const mapped = eventDraftToItem(row)
    expect(mapped.source).toBe('event-draft')
    expect(mapped.private).toBe(true)
    expect(mapped.detail).toBe('Draft · Talk · A14')
    expect(mapped.href).toBe('/calendar/draft-talk')
  })

  it('leaves a published event centre-wide', () => {
    const mapped = eventToItem(row)
    expect(mapped.source).toBe('event')
    expect(mapped.private).toBe(false)
    expect(mapped.detail).not.toContain('Draft')
  })
})
