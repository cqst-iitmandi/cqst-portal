import { test as base, expect, type Locator, type Page } from '@playwright/test'

export { expect }

/**
 * The shared test object. Specs choose a role with
 * `test.use({ storageState: authFile('scholar') })`.
 */
export const test = base.extend({})

/**
 * Wait until React has attached handlers to the current document.
 *
 * Next dev can render the HTML before the client bundle hydrates. Clicking a
 * button or filling a controlled input in that window does nothing (or, worse,
 * performs a native form submit), so every direct navigation waits here before
 * it acts.
 */
export async function waitForHydration(page: Page, timeout = 60_000): Promise<void> {
  // Let the route's client chunks finish downloading; `domcontentloaded` can
  // arrive before the island that owns the button.
  await page.waitForLoadState('networkidle', { timeout }).catch(() => undefined)

  await page.waitForFunction(
    () => {
      const candidates = document.querySelectorAll('a, button, form, input, select')
      return Array.from(candidates).some((element) =>
        Object.keys(element).some((key) => key.startsWith('__reactFiber$')),
      )
    },
    undefined,
    { timeout },
  )
}

/**
 * Wait until this specific control carries React's `onClick` prop.
 *
 * `waitForHydration` checks the document as a whole; a lazily loaded island can
 * still be unhydrated for a moment after that. Clicking in that window does
 * nothing (the element is a plain `<button type="button">`), which is exactly
 * the flake this avoids.
 */
export async function waitForAction(locator: Locator, timeout = 60_000): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout })

  await locator.evaluate(
    (element, timeoutMs) =>
      new Promise<void>((resolve, reject) => {
        const started = Date.now()

        const readProps = (node: Element | null): Record<string, unknown> | null => {
          if (node === null) return null
          const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
          if (!key) return null
          const value = (node as unknown as Record<string, unknown>)[key]
          return value !== null && typeof value === 'object'
            ? (value as Record<string, unknown>)
            : null
        }

        const check = () => {
          const props = readProps(element)
          const formProps = readProps(element.closest('form'))

          const hasClick = typeof props?.onClick === 'function'
          const hasSubmit = typeof formProps?.onSubmit === 'function'

          if (hasClick || hasSubmit) {
            resolve()
            return
          }

          if (Date.now() - started > timeoutMs) {
            reject(new Error('React onClick was never attached to the control.'))
            return
          }

          setTimeout(check, 50)
        }

        check()
      }),
    timeout,
  )
}

/** A tiny valid PDF, used wherever a receipt or ID upload needs real bytes. */
export const TINY_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n' +
    'trailer<</Root 1 0 R>>\n%%EOF\n',
  'utf8',
)

/** A one-pixel PNG, accepted by the photo uploader. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
