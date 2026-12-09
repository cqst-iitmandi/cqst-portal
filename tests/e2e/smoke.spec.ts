import { expect, test } from '@playwright/test'

/**
 * Smoke coverage for the public surfaces. These must pass before any feature
 * work is considered shippable: if the shell or the sign-in page is broken,
 * nothing else matters.
 */

test.describe('sign in', () => {
  test('renders the form with accessible labels', async ({ page }) => {
    await page.goto('/login')

    await expect(
      page.getByRole('heading', { name: 'Sign in', level: 1 }),
    ).toBeVisible()

    await expect(page.getByLabel('Institutional email')).toBeVisible()
    await expect(page.getByLabel('Password')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  })

  test('rejects an address outside the institutional domain', async ({
    page,
  }) => {
    await page.goto('/login')

    await page.getByLabel('Institutional email').fill('someone@example.com')
    await page.getByLabel('Password').fill('a-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('alert')).toBeVisible()
  })

  test('does not leak whether an account exists', async ({ page }) => {
    await page.goto('/forgot-password')

    await page.getByLabel('Institutional email').fill('nobody@iitmandi.ac.in')
    await page.getByRole('button', { name: /send|reset/i }).click()

    const body = page.locator('body')
    await expect(body).not.toContainText(/not found|no account|unknown user/i)
  })
})

test.describe('dashboard shell', () => {
  test('shows the primary navigation and the page heading', async ({ page }) => {
    await page.goto('/dashboard')

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Dashboard' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Calendar' })).toBeVisible()
  })
})

test.describe('security headers', () => {
  test('sends the baseline hardening headers', async ({ request }) => {
    const response = await request.get('/login')
    const headers = response.headers()

    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  })
})
