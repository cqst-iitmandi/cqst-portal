import { authFile, istDate } from './fixtures/env'
import { TINY_PDF, expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Bill → office return → claimant correction → resubmit.
 *
 * A bill routes to the office in one stage. Returning it opens the correction
 * form; resubmitting bumps the attempt and puts it back in the office queue.
 */
test.describe('claim correction loop', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: authFile('scholar') })

  test('office returns a bill, the scholar corrects it, and it is resubmitted', async ({
    page,
    browser,
  }) => {
    const title = `E2E travel claim ${Date.now()}`

    await page.goto('/claims/new')
    await waitForHydration(page)

    await page.getByLabel('What is this claim for?').fill(title)
    await page.getByLabel('Date incurred').fill(istDate(-1))
    await page.getByLabel('Description').fill('E2E rail ticket to the conference')
    await page.getByLabel('Amount').fill('1250')
    await page.getByLabel('Receipt').setInputFiles({
      name: 'e2e-receipt.pdf',
      mimeType: 'application/pdf',
      buffer: TINY_PDF,
    })

    await page.getByRole('button', { name: 'Submit bills' }).click()
    await page.waitForURL(/\/claims\/[0-9a-f-]{36}/, {
      waitUntil: 'commit',
      timeout: 120_000,
    })
    const claimPath = new URL(page.url()).pathname

    // Office: return for correction with a reason.
    const officeContext = await browser.newContext({
      storageState: authFile('office'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const officePage = await officeContext.newPage()
    await officePage.goto(claimPath, { waitUntil: 'domcontentloaded' })
    await waitForHydration(officePage)
    await officePage
      .getByLabel('Comments')
      .fill('E2E return: correct the amount before this is paid.')
    const returnForCorrection = officePage.getByRole('button', {
      name: 'Return for correction',
    })
    await waitForAction(returnForCorrection)
    await returnForCorrection.click()
    await expect(officePage.getByText(/Awaiting the claimant/)).toBeVisible()
    await officeContext.close()

    // Scholar: correct the amount and resubmit.
    await page.goto(claimPath)
    await waitForHydration(page)
    await expect(page.getByText('Returned for correction', { exact: true })).toBeVisible()

    await page.getByLabel('Amount').fill('999.50')
    const resubmit = page.getByRole('button', { name: 'Resubmit claim' })
    await waitForAction(resubmit)
    await resubmit.click()

    await expect(page.getByText('Attempt 2')).toBeVisible()
    await expect(page.getByText('Returned for correction')).toHaveCount(0)
  })
})
