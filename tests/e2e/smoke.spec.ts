import { expect, test } from '@playwright/test'

/**
 * Smoke coverage for the public surfaces.
 *
 * These run in CI without a database, so they assert only what is true with no
 * session: the sign-in page renders, protected routes redirect, and the
 * hardening headers are present. Behaviour that needs an account is covered by
 * the server-side authorisation unit tests instead.
 */

test.describe('sign in', () => {
  test('renders the form with accessible labels', async ({ page }) => {
    await page.goto('/login')

    await expect(page.getByRole('heading', { name: 'Sign in', level: 1 })).toBeVisible()
    await expect(page.getByLabel('Email address')).toBeVisible()
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  })

  test('shows an inline error for an invalid address', async ({ page }) => {
    await page.goto('/login')

    await page.getByLabel('Email address').fill('not-an-email')
    await page.getByLabel('Password', { exact: true }).fill('a-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('alert')).toBeVisible()
  })

  test('offers a recovery route that never confirms an account', async ({ page }) => {
    await page.goto('/forgot-password')

    await expect(page.locator('body')).not.toContainText(/no account|not found|unknown user/i)
  })
})

test.describe('protected routes', () => {
  test('redirects an anonymous visitor from the dashboard to sign in', async ({ page }) => {
    await page.goto('/dashboard')
    await page.waitForURL(/\/login/)
    await expect(page).toHaveURL(/\/login/)
  })

  test('redirects an anonymous visitor from bills to sign in', async ({ page }) => {
    await page.goto('/claims')
    await page.waitForURL(/\/login/)
    await expect(page).toHaveURL(/\/login/)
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
