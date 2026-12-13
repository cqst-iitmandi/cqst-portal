import { defineConfig, devices } from '@playwright/test'

/**
 * End-to-end tests for the critical portal flows.
 *
 * The suite runs against a locally seeded Supabase stack by default. Set
 * `E2E_BASE_URL` to point at an already running deployment (CI preview,
 * a dedicated staging host); in that case no local `webServer` is started.
 *
 * `npx playwright test --list` must keep working with no server and no
 * database: this file only reads environment variables and never connects.
 */
const baseURL =
  process.env.E2E_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:3000'

const isExternallyHosted = Boolean(
  process.env.E2E_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL,
)

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results/e2e',
  fullyParallel: false,
  // The flows share seeded people and approval queues, so they must not race.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],

  use: {
    baseURL,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 180_000,
  },

  projects: [
    {
      name: 'setup',
      testMatch: /fixtures[\\/]setup\.ts/,
      use: {},
    },
    {
      name: 'chromium',
      testIgnore: /fixtures[\\/]/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: isExternallyHosted
    ? undefined
    : {
        command: 'npm run dev',
        url: baseURL,
        reuseExistingServer: true,
        timeout: 180_000,
        stdout: 'ignore',
        stderr: 'pipe',
      },
})
