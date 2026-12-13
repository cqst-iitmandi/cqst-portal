import { FIXTURE, authFile } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Platform console: the seeded CQST organisation, a new changelog entry, and
 * the notification bell reading a real unread row.
 */
test.describe('platform console and notifications', () => {
  test.use({ storageState: authFile('superadmin') })

  test('the super admin sees the org, publishes a changelog, and reads the bell', async ({
    page,
  }) => {
    const stamp = Date.now()
    const title = `E2E changelog ${stamp}`

    await page.goto('/admin/platform')
    await waitForHydration(page)

    await expect(
      page.locator('#main').getByRole('heading', { name: 'Platform console' }),
    ).toBeVisible()
    await expect(page.getByText(/Centre for Quantum Science/i).first()).toBeVisible()
    await expect(page.getByRole('link', { name: 'Organisations' })).toBeVisible()

    // A direct navigation is more reliable than the client-side tab link when
    // the dev server is still compiling the page.
    await page.goto('/admin/platform?tab=changelog')
    await waitForHydration(page)
    await expect(page.getByRole('heading', { name: 'Publish a changelog' })).toBeVisible()

    await page.locator('#changelog-title').fill(title)
    await page.locator('#changelog-version').fill(`e2e-${stamp}`)
    await page
      .locator('#changelog-body')
      .fill('E2E harness: a short release note published by the platform console.')

    const publish = page.getByRole('button', { name: 'Publish changelog' })
    await waitForAction(publish)
    await publish.click()

    await expect(
      page.getByRole('status').filter({ hasText: 'was published' }),
    ).toContainText('was published')
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible()

    // The bell is server-rendered from the unread count and opens the list.
    await page.goto('/dashboard')
    await waitForHydration(page)
    await page.getByRole('link', { name: /^Notifications, \d+ unread$/ }).click()
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    await expect(page.getByText(FIXTURE.notificationTitle)).toBeVisible()
  })
})
