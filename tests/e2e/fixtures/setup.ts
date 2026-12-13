import fs from 'node:fs'

import { expect, test as setup } from '@playwright/test'

import { APP_URL, AUTH_DIR, E2E_PASSWORD, EMAILS, authFile, type E2eRole } from './env'
import { seedE2eDataWithRetry } from './seed'

/**
 * One setup project, so seeding and sign-in are ordered deterministically.
 *
 * It writes the storage state each spec project reuses. If the app or database
 * is not running, this step fails before any flow does, with the underlying
 * navigation or seed error.
 */
setup.setTimeout(300_000)

setup('seed fixtures and save one storage state per role', async ({ browser }) => {
  await seedE2eDataWithRetry()
  fs.mkdirSync(AUTH_DIR, { recursive: true })

  const roles = Object.keys(EMAILS) as E2eRole[]

  for (const role of roles) {
    const context = await browser.newContext({
      baseURL: APP_URL,
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()

    await page.goto('/login', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    // Next dev compiles the route on first visit. Wait for React to attach its
    // handlers: clicking an unhydrated form performs a native GET submit, which
    // would put the password in the query string.
    await page.waitForLoadState('networkidle')
    await page.waitForFunction(
      () => {
        const form = document.querySelector('form')
        return Boolean(
          form && Object.keys(form).some((key) => key.startsWith('__reactFiber$')),
        )
      },
      undefined,
      { timeout: 60_000 },
    )

    await page.getByLabel('Email address').fill(EMAILS[role])
    // The show/hide control also has "password" in its accessible name.
    await page.locator('#password').fill(E2E_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()

    // A cold dev server may still be compiling the server action here.
    await page.waitForURL('**/dashboard', { waitUntil: 'commit', timeout: 120_000 })
    await expect(page.locator('#main').getByRole('heading', { level: 1 })).toBeVisible({
      timeout: 60_000,
    })

    await context.storageState({ path: authFile(role) })
    await context.close()
  }
})
