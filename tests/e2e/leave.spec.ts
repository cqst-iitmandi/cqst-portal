import { authFile, istDate } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Scholar → guide → chair.
 *
 * The seed gives the scholar a live primary advisor (guide) and a 30-day
 * balance. The chair holds a live CQST seat. The request needs no document:
 * personal leave is a 30-day-quota type.
 */
test.describe('leave approval chain', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: authFile('scholar') })

  test('scholar submits, guide recommends, chair gives the final sanction', async ({
    page,
    browser,
  }) => {
    const startsOn = istDate(14)
    const endsOn = istDate(16)
    const reason = `E2E automated leave request ${Date.now()}`

    await page.goto('/leave/new')
    await waitForHydration(page)

    await page.locator('#leaveType').selectOption('personal')
    await page.locator('#startsOn').fill(startsOn)
    await page.locator('#endsOn').fill(endsOn)
    await page.locator('#reason').fill(reason)
    await page.locator('#priorSanctionAcknowledged').check()

    await page.getByRole('button', { name: 'Submit request' }).click()

    await expect(page.getByText('Request submitted')).toBeVisible()

    const reference = (
      await page
        .getByText(/CQST\/LV\/\d{4}\/\d+/)
        .first()
        .innerText()
    ).trim()
    const tail = reference.split('/').pop()
    expect(tail, `reference ${reference}`).toBeTruthy()

    // Guide: stage-one recommendation.
    const guideContext = await browser.newContext({
      storageState: authFile('guide'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const guidePage = await guideContext.newPage()
    await guidePage.goto(`/leave/${tail}`, { waitUntil: 'domcontentloaded' })
    await waitForHydration(guidePage)
    await expect(guidePage.getByRole('heading', { name: 'Personal Leave' })).toBeVisible()
    const recommend = guidePage.getByRole('button', { name: 'Recommend' })
    await waitForAction(recommend)
    await recommend.click()
    await expect(guidePage.getByText('With chair', { exact: true })).toBeVisible()
    await guideContext.close()

    // Chair: final sanction.
    const chairContext = await browser.newContext({
      storageState: authFile('chair'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const chairPage = await chairContext.newPage()
    await chairPage.goto(`/leave/${tail}`, { waitUntil: 'domcontentloaded' })
    await waitForHydration(chairPage)
    const approve = chairPage.getByRole('button', { name: /^Approve/ })
    await waitForAction(approve)
    await approve.click()
    await expect(chairPage.getByText('Approved', { exact: true }).first()).toBeVisible()
    await chairContext.close()
  })
})
