import { describe, expect, it } from 'vitest'

import { notificationListHref } from '@/components/notifications/paging'

describe('notification list pagination href', () => {
  it('keeps the all filter out of the URL', () => {
    expect(notificationListHref({ filter: 'all' })).toBe('/notifications')
    expect(notificationListHref({ filter: null })).toBe('/notifications')
  })

  it('preserves a category filter', () => {
    expect(notificationListHref({ filter: 'unread' })).toBe(
      '/notifications?filter=unread',
    )
  })

  it('carries the keyset cursor instead of an offset', () => {
    expect(
      notificationListHref({ filter: 'decision', before: '2026-12-13T04:30:00.000Z' }),
    ).toBe('/notifications?filter=decision&before=2026-12-13T04%3A30%3A00.000Z')
  })

  it('encodes a cursor without a filter', () => {
    expect(notificationListHref({ before: '2026-12-13T04:30:00.000Z' })).toBe(
      '/notifications?before=2026-12-13T04%3A30%3A00.000Z',
    )
  })
})
