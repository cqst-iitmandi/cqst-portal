import { authFile, istDateTimeLocal } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Hall booking by a professor is auto-confirmed with a single confirmation. The
 * slot is far enough ahead that a stale local database is unlikely to hold it.
 */
test.describe('hall booking decision', () => {
  test.use({ storageState: authFile('guide') })

  test('a professor books the seminar room and it is confirmed immediately', async ({
    page,
  }) => {
    const title = `E2E booking ${Date.now()}`

    await page.goto('/bookings/new')
    await waitForHydration(page)

    await page.getByLabel('Room').selectOption({ label: 'Seminar Room' })
    await page.getByLabel('Title').fill(title)
    await page.getByLabel('Starts').fill(istDateTimeLocal(45, 14, 0))
    await page.getByLabel('Ends').fill(istDateTimeLocal(45, 15, 0))
    await page
      .getByLabel('Why — reason for booking')
      .fill('E2E fixture: a one-hour reading group for the booking flow.')

    const confirmBooking = page.getByRole('button', { name: 'Confirm booking' })
    await waitForAction(confirmBooking)
    await confirmBooking.click()
    await page.waitForURL(/\/bookings\/[0-9a-f-]{36}/, {
      waitUntil: 'commit',
      timeout: 120_000,
    })

    await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible()
  })
})
