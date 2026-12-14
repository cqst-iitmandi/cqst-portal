import { TINY_PNG, expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Public onboarding application.
 *
 * The seed enables `onboarding.enabled` and the faculty branch needs no guide,
 * which keeps the flow to one page. Email verification, the guide decision and
 * the office decision all happen through emailed links, so they are outside
 * this browser-only spec.
 */
test.describe('public onboarding', () => {
  test('a faculty applicant submits the public form', async ({ page }) => {
    const stamp = Date.now()
    const applicant = `E2E Applicant ${stamp}`
    const instituteEmail = `e2e.applicant.${stamp}@iitmandi.ac.in`
    const personalEmail = `e2e.applicant.${stamp}@example.com`

    await page.goto('/join')
    await waitForHydration(page)

    await expect(
      page.getByRole('heading', { name: /Join|Apply|CQST/i }).first(),
    ).toBeVisible()

    await page.getByLabel('Full name').fill(applicant)
    await page.getByLabel('Institute email').fill(instituteEmail)
    await page.getByLabel('Personal email').fill(personalEmail)
    await page.getByLabel('Mobile number').fill(`98765${String(stamp).slice(-5)}`)

    await page.locator('#roleKey').selectOption('prof')
    await page.getByLabel('Employee ID').fill(`E2E-EMP-${stamp}`)
    await page.locator('#academicRank').selectOption('professor')
    await page.getByLabel('Group name').fill('E2E Quantum Optics Group')
    await page.locator('#officeLocation').fill('A14, 3rd Floor, North Campus')
    await page.getByRole('checkbox', { name: 'Quantum computing' }).check()

    await page.locator('#photo').setInputFiles({
      name: 'e2e-photo.png',
      mimeType: 'image/png',
      buffer: TINY_PNG,
    })

    await page.getByRole('checkbox', { name: /lab safety rules/i }).check()
    await page.getByRole('checkbox', { name: /consent to these details/i }).check()

    const submit = page.getByRole('button', { name: 'Submit application' })
    await waitForAction(submit)
    await submit.click()

    await expect(
      page.getByRole('heading', { name: 'Check your institute email' }),
    ).toBeVisible()
    await expect(page.getByText(/Application CQST\/APP\/\d{4}\/\d+/)).toBeVisible()
    await expect(page.getByText(instituteEmail)).toBeVisible()
  })
})
