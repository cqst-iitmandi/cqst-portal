import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const root = process.cwd()

function source(relative: string): string {
  return readFileSync(join(root, relative), 'utf8')
}

describe('in-app notification deep links', () => {
  it('threads the caller deepLink through queueAndSendEmail', () => {
    const queue = source('src/server/email/queue.ts')
    expect(queue).toContain('deepLink?: string | null')
    expect(queue).toContain("deep_link: input.deepLink ?? '/notifications'")
    expect(queue).toContain("deepLink: input.deepLink ?? '/notifications'")
    // A notification row must not hard-code the bell as its destination.
    expect(queue).not.toMatch(/deep_link:\s*'\/notifications',\s*\n\s*record_type/)
  })

  it('sends guide approval and office review notices to the screen that holds the record', () => {
    const onboarding = source('src/server/actions/onboarding.ts')
    expect(onboarding).toContain("deepLink: '/approvals#guide-onboarding-heading'")
    expect(onboarding).toContain("deepLink: '/admin/onboarding'")
  })

  it('points the Approvals page at the guide queue anchor', () => {
    const approvals = source('src/app/(app)/approvals/page.tsx')
    expect(approvals).toContain('id="guide-onboarding-heading"')
  })

  it('repairs existing guide-invite notifications in a migration', () => {
    const migration = source('supabase/migrations/0090_notification_links.sql')
    expect(migration).toContain("'onboarding.guide-invite:%'")
    expect(migration).toContain("'/approvals#guide-onboarding-heading'")
  })
})
