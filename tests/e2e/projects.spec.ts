import { FIXTURE, NAMES, authFile } from './fixtures/env'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Project staff appointment: the PI's approval is final, with no chair or
 * office stage. The seed leaves one JRF pending on the E2E project.
 */
test.describe('project staff approval', () => {
  test.use({ storageState: authFile('guide') })

  test('the PI gives the final approval to a pending JRF', async ({ page }) => {
    await page.goto(`/projects/${FIXTURE.projectCode}`)
    await waitForHydration(page)

    await expect(page.getByRole('heading', { name: FIXTURE.projectTitle })).toBeVisible()

    // After approval the same person also appears in the "Project staff" table,
    // so scope to the first (member) row.
    const row = page.getByRole('row', { name: new RegExp(NAMES.staff) }).first()
    await expect(row).toContainText('Pending')

    const approve = row.getByRole('button', { name: 'Approve' })
    await waitForAction(approve)
    await approve.click()

    await expect(row).toContainText('Active')
    await expect(row).not.toContainText('Pending')
  })
})
