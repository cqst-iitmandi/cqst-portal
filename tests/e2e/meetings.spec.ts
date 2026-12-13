import { FIXTURE, authFile, istDateTimeLocal } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Meeting → minutes → approval.
 *
 * The seed creates a meeting that ended an hour ago with the guide and chair as
 * invitees. The guide (organiser) files the minutes; the chair approves them,
 * because the author may not approve their own minutes.
 */
test.describe('meeting minutes', () => {
  test.use({ storageState: authFile('guide') })

  test('the organiser files minutes and the chair approves them', async ({
    page,
    browser,
  }) => {
    // The seed fixes the id, so the spec does not depend on the meeting list's
    // client-side navigation being hydrated.
    const meetingPath = `/meetings/${FIXTURE.meetingId}`
    await page.goto(meetingPath)
    await waitForHydration(page)

    await expect(page.getByRole('heading', { name: FIXTURE.meetingTitle })).toBeVisible()

    await page
      .getByPlaceholder('Discussion summary…')
      .fill('E2E minutes: the group agreed on the next measurement run.')
    const submitMinutes = page.getByRole('button', { name: 'Submit minutes' })
    await waitForAction(submitMinutes)
    await submitMinutes.click()

    await expect(page.getByText('Minutes submitted for approval.')).toBeVisible()
    await expect(page.getByText('pending approval', { exact: true })).toBeVisible()

    const chairContext = await browser.newContext({
      storageState: authFile('chair'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const chairPage = await chairContext.newPage()
    await chairPage.goto(meetingPath, { waitUntil: 'domcontentloaded' })
    await waitForHydration(chairPage)
    const approveMom = chairPage.getByRole('button', { name: 'Approve MoM' })
    await waitForAction(approveMom)
    await approveMom.click()

    await expect(chairPage.getByText('approved', { exact: true })).toBeVisible()
    await chairContext.close()
  })
})

/**
 * Reschedule in place (0063). Cancelling and recreating a meeting used to be the
 * only way to change it; the edit page keeps the reference and the guest list and
 * moves the meeting instead.
 */
test.describe('meeting edit', () => {
  test.use({ storageState: authFile('guide') })

  test('a called meeting can be rescheduled and renamed without cancelling', async ({
    page,
  }) => {
    const title = `E2E Reschedule ${Date.now()}`
    const movedTitle = `${title} moved`

    await page.goto('/meetings/new')
    await waitForHydration(page)
    await page.getByLabel('Title').fill(title)
    await page.getByLabel('Starts').fill(istDateTimeLocal(3, 10))
    await page.getByLabel('Ends').fill(istDateTimeLocal(3, 11))
    await page.getByRole('button', { name: 'Call the meeting' }).click()

    await page.waitForURL(/\/meetings\/[0-9a-f-]{36}/, {
      waitUntil: 'commit',
      timeout: 120_000,
    })
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await page.getByRole('link', { name: 'Edit meeting' }).click()
    await waitForHydration(page)
    await expect(
      page.locator('#main').getByRole('heading', { name: 'Edit meeting' }),
    ).toBeVisible()

    await page.getByLabel('Title').fill(movedTitle)
    await page.getByLabel('Starts').fill(istDateTimeLocal(3, 12))
    await page.getByLabel('Ends').fill(istDateTimeLocal(3, 13))
    await page.getByRole('button', { name: 'Save changes' }).click()

    // Same record, new title and window: the detail page shows the move and the
    // meeting was not cancelled.
    await expect(page.getByRole('heading', { name: movedTitle })).toBeVisible()
    await expect(page.getByText('12:00–13:00').first()).toBeVisible()
    await expect(page.getByText('Scheduled').first()).toBeVisible()
  })
})
