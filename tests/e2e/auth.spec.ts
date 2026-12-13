import { EMAILS, E2E_PASSWORD, authFile } from './fixtures/env'
import { expect, test, waitForHydration } from './fixtures/test'

test.describe('anonymous visitors', () => {
  for (const path of ['/dashboard', '/leave', '/claims', '/admin/platform']) {
    test(`${path} redirects to sign in with a next target`, async ({ page }) => {
      await page.goto(path)

      await expect(page).toHaveURL(/\/login\?next=/)
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    })
  }

  test('a wrong password shows the neutral error, then the right one signs in', async ({
    page,
  }) => {
    await page.goto('/login')
    await waitForHydration(page)

    await page.getByLabel('Email address').fill(EMAILS.scholar)
    await page.locator('#password').fill('definitely-not-the-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(
      page.getByText('Email or password is incorrect.', { exact: true }),
    ).toBeVisible()
    await expect(page).toHaveURL(/\/login/)

    await page.locator('#password').fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page).toHaveURL(/\/dashboard/)
  })
})

test.describe('a signed-in member', () => {
  test.use({ storageState: authFile('scholar') })

  test('is sent from /login to the dashboard', async ({ page }) => {
    await page.goto('/login')
    await expect(page).toHaveURL(/\/dashboard/)
  })
})
