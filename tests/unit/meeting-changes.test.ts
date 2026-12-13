import { describe, expect, it } from 'vitest'

import {
  hasMaterialMeetingChange,
  meetingChangeKinds,
  type MeetingSnapshot,
} from '@/components/meetings/changes'

const ist = (date: string, time = '10:00'): string =>
  new Date(`${date}T${time}:00+05:30`).toISOString()

function meeting(overrides: Partial<MeetingSnapshot> = {}): MeetingSnapshot {
  return {
    title: 'Reading group',
    agenda: 'Paper 3',
    startsAt: ist('2026-12-18', '10:00'),
    endsAt: ist('2026-12-18', '11:00'),
    roomId: 'room-1',
    joinUrl: null,
    ...overrides,
  }
}

describe('meetingChangeKinds', () => {
  it('reports no change for the same values', () => {
    expect(meetingChangeKinds(meeting(), meeting())).toEqual([])
  })

  it('treats a trimmed agenda edit as an agenda change only', () => {
    const kinds = meetingChangeKinds(meeting(), meeting({ agenda: '  Paper 3  ' }))
    expect(kinds).toEqual([])
  })

  it('detects a moved start or end as one time change', () => {
    expect(
      meetingChangeKinds(meeting(), meeting({ startsAt: ist('2026-12-18', '10:30') })),
    ).toEqual(['time'])
    expect(
      meetingChangeKinds(meeting(), meeting({ endsAt: ist('2026-12-18', '11:30') })),
    ).toEqual(['time'])
  })

  it('detects room, title and join-link changes', () => {
    expect(meetingChangeKinds(meeting(), meeting({ roomId: 'room-2' }))).toEqual([
      'room',
    ])
    expect(meetingChangeKinds(meeting(), meeting({ title: 'Reading group (moved)' }))).toEqual(
      ['title'],
    )
    expect(
      meetingChangeKinds(meeting(), meeting({ joinUrl: 'https://meet.example.org/x' })),
    ).toEqual(['link'])
  })

  it('lists several changes together', () => {
    const kinds = meetingChangeKinds(
      meeting(),
      meeting({ title: 'New title', startsAt: ist('2026-12-19'), agenda: 'Paper 4' }),
    )

    expect(kinds).toContain('title')
    expect(kinds).toContain('time')
    expect(kinds).toContain('agenda')
  })
})

describe('hasMaterialMeetingChange', () => {
  it('does not mail for an agenda-only edit', () => {
    expect(hasMaterialMeetingChange(['agenda'])).toBe(false)
    expect(meetingChangeKinds(meeting(), meeting({ agenda: 'Paper 4' }))).toEqual([
      'agenda',
    ])
  })

  it('treats a time, room, title or link change as material', () => {
    expect(hasMaterialMeetingChange(['time'])).toBe(true)
    expect(hasMaterialMeetingChange(['room'])).toBe(true)
    expect(hasMaterialMeetingChange(['title'])).toBe(true)
    expect(hasMaterialMeetingChange(['link'])).toBe(true)
    expect(hasMaterialMeetingChange(['agenda', 'time'])).toBe(true)
  })

  it('is false when nothing changed', () => {
    expect(hasMaterialMeetingChange([])).toBe(false)
  })
})
