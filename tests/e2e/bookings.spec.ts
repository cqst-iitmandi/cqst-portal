import { authFile, istDateTimeLocal } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Hall request → office decision.
 *
 * A professor's booking starts as `requested` (staff roles auto-confirm); the
 * office confirms it. The slot is far enough ahead that a stale local database
 * is unlikely to hold it.
 */
test.describe('hall booking decision', () => {
  test.use({ storageState: authFile('guide') })

  test('a professor requests the seminar room and the office confirms it', async ({
    page,
    browser,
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

    const requestRoom = page.getByRole('button', { name: 'Request the room' })
    await waitForAction(requestRoom)
    await requestRoom.click()
    // A cold dev compile of `/bookings/[id]` can take a while; the URL commits
    // before the page finishes loading.
    await page.waitForURL(/\/bookings\/[0-9a-f-]{36}/, {
      waitUntil: 'commit',
      timeout: 120_000,
    })
    const bookingPath = new URL(page.url()).pathname

    // The professor cannot confirm their own request.
    await expect(page.getByText('Requested', { exact: true }).first()).toBeVisible()

    const officeContext = await browser.newContext({
      storageState: authFile('office'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const officePage = await officeContext.newPage()
    await officePage.goto(bookingPath, { waitUntil: 'domcontentloaded' })
    await waitForHydration(officePage)
    await officePage
      .getByLabel('Decision note')
      .fill('E2E office: confirmed for the reading group.')
    const confirm = officePage.getByRole('button', { name: 'Confirm booking' })
    await waitForAction(confirm)
    await confirm.click()

    await expect(officePage.getByText('Confirmed', { exact: true }).first()).toBeVisible()
    await officeContext.close()
  })
})
