import type { Page } from '@playwright/test'

import { NAMES, authFile } from './fixtures/env'
import { CHAT_FIXTURE } from './fixtures/seed'
import { expect, test, waitForAction, waitForHydration } from './fixtures/test'

/**
 * Chat (Teams-style workspace, docs/CHAT_TEAMS_REWRITE.md §8).
 *
 * The seed owns one `CQST` team with a standard `General` channel, a private
 * `Private Leads` channel the scholar is not a member of, and one post plus one
 * reply in General. Every flow below drives the real dev server and the real
 * database; nothing stubs the actions or the queries.
 *
 * Bodies created here start with `E2E ` so the next seed removes them; each
 * test uses a unique marker anyway, because the direct-message conversation is
 * reused rather than recreated.
 */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The rail is the one `<nav aria-label="Chat">`; scope every rail lookup to it. */
function rail(page: Page) {
  return page.getByRole('navigation', { name: 'Chat' })
}

async function openChat(page: Page): Promise<void> {
  await page.goto('/chat')
  await waitForHydration(page)
  await expect(page.getByRole('navigation', { name: 'Chat' })).toBeVisible()
}

/** The accordion starts collapsed when the team has nothing unread. */
async function openTeam(page: Page, name: string): Promise<void> {
  const team = rail(page)
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}`) })
    .first()
  await expect(team).toBeVisible()

  if ((await team.getAttribute('aria-expanded')) !== 'true') {
    await team.click()
  }

  await expect(team).toHaveAttribute('aria-expanded', 'true')
}

async function openChannel(page: Page, name: string): Promise<void> {
  await rail(page)
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}`) })
    .first()
    .click()
  await page.waitForURL(/[?&]channel=/, { timeout: 60_000 })
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
}

async function sendMessage(page: Page, body: string): Promise<void> {
  const composer = page.getByLabel('Message body')
  await expect(composer).toBeVisible()
  await composer.fill(body)

  const send = page.getByRole('button', { name: 'Send message' })
  await waitForAction(send)
  await send.click()
}

test.describe('chat posts and threads', () => {
  test.use({ storageState: authFile('scholar') })

  test('a scholar posts, replies in a thread, reacts, and the reply count updates', async ({
    page,
  }) => {
    const postBody = `E2E chat post ${Date.now()}`
    const replyBody = `E2E chat reply ${Date.now()}`

    await openChat(page)

    // The sidebar shows the seeded team and its standard channel.
    await expect(
      rail(page).getByRole('button', {
        name: new RegExp(`^${escapeRegExp(CHAT_FIXTURE.teamName)}`),
      }),
    ).toBeVisible()
    await openTeam(page, CHAT_FIXTURE.teamName)
    await openChannel(page, CHAT_FIXTURE.generalChannel)

    // The seeded post is visible before anything is written: the fixture did
    // reach the query layer.
    await expect(page.getByText(CHAT_FIXTURE.postBody)).toBeVisible()

    // ── Post ───────────────────────────────────────────────────────────────
    await sendMessage(page, postBody)
    await expect(page.getByText(postBody, { exact: true })).toBeVisible()

    const postRow = page
      .getByText(postBody, { exact: true })
      .first()
      .locator('xpath=ancestor::li[1]')

    // ── Thread: open from the per-message menu, then reply ────────────────
    await postRow.hover()
    await postRow.getByRole('button', { name: 'Message actions' }).click()
    await page.getByRole('menuitem', { name: 'Reply' }).click()

    const thread = page.getByRole('complementary', { name: 'Thread' })
    await expect(thread).toBeVisible()
    await page.waitForURL(/[?&]thread=/, { timeout: 60_000 })

    await thread.getByLabel('Reply body').fill(replyBody)
    const replySend = thread.getByRole('button', { name: 'Send message' })
    await waitForAction(replySend)
    await replySend.click()
    await expect(thread.getByText(replyBody, { exact: true })).toBeVisible()

    // ── Reaction on the root post ─────────────────────────────────────────
    await postRow.hover()
    await postRow.getByRole('button', { name: 'Add a reaction' }).click()
    await page.getByRole('menuitem', { name: 'React with Thumbs up' }).click()
    await expect(
      postRow.getByRole('button', { name: /Thumbs up: 1 reaction/ }),
    ).toBeVisible()

    // ── The reply count on the root post is now one ───────────────────────
    await thread.getByRole('button', { name: 'Close thread' }).click()
    await expect(thread).toBeHidden()

    await expect(
      postRow.getByRole('button', { name: 'Open thread: 1 reply' }),
    ).toBeVisible()
  })
})

test.describe('chat direct messages', () => {
  test.use({ storageState: authFile('scholar') })

  test('a scholar starts a DM from the rail and the guide sees it', async ({
    page,
    browser,
  }) => {
    const body = `E2E direct message ${Date.now()}`

    await openChat(page)

    // The rail's New message button opens the people picker.
    await rail(page).getByRole('button', { name: 'New message' }).first().click()

    const dialog = page.getByRole('dialog', { name: 'New direct message' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('checkbox', { name: NAMES.guide }).check()

    const start = dialog.getByRole('button', { name: 'Start conversation' })
    await waitForAction(start)
    await start.click()

    await page.waitForURL(/[?&]channel=/, { timeout: 60_000 })
    await expect(
      page.getByRole('heading', { name: NAMES.guide, level: 2 }),
    ).toBeVisible()

    await sendMessage(page, body)
    await expect(page.getByText(body, { exact: true })).toBeVisible()

    // ── The other side: the guide's own session ───────────────────────────
    const guideContext = await browser.newContext({
      storageState: authFile('guide'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const guidePage = await guideContext.newPage()

    try {
      await openChat(guidePage)
      await expect(rail(guidePage).getByText('Direct messages')).toBeVisible()

      // The DM is named by the other person's name.
      const dmRow = rail(guidePage)
        .getByRole('button', { name: new RegExp(`^${escapeRegExp(NAMES.scholar)}`) })
        .first()
      await expect(dmRow).toBeVisible()
      await dmRow.click()

      await guidePage.waitForURL(/[?&]channel=/, { timeout: 60_000 })
      await expect(guidePage.getByText(body, { exact: true })).toBeVisible()
    } finally {
      await guideContext.close()
    }
  })
})

test.describe('chat private channel visibility', () => {
  test.use({ storageState: authFile('scholar') })

  test('the private channel is absent for the scholar and present for the chair', async ({
    page,
    browser,
  }) => {
    await openChat(page)
    await openTeam(page, CHAT_FIXTURE.teamName)

    // A non-member never receives the row: not collapsed, not empty-looking.
    await expect(rail(page).getByText(CHAT_FIXTURE.privateChannel)).toHaveCount(0)
    await expect(page.getByText(CHAT_FIXTURE.privateChannel)).toHaveCount(0)

    // The chair is a member of the private channel.
    const chairContext = await browser.newContext({
      storageState: authFile('chair'),
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
    })
    const chairPage = await chairContext.newPage()

    try {
      await openChat(chairPage)
      await openTeam(chairPage, CHAT_FIXTURE.teamName)

      const privateRow = rail(chairPage)
        .getByRole('button', { name: new RegExp(`^${escapeRegExp(CHAT_FIXTURE.privateChannel)}`) })
        .first()
      await expect(privateRow).toBeVisible()

      await privateRow.click()
      await chairPage.waitForURL(/[?&]channel=/, { timeout: 60_000 })
      // The heading carries an sr-only "Private channel" suffix.
      await expect(
        chairPage.getByRole('heading', {
          name: new RegExp(`^${escapeRegExp(CHAT_FIXTURE.privateChannel)}`),
          level: 2,
        }),
      ).toBeVisible()
    } finally {
      await chairContext.close()
    }
  })
})

test.describe('chat search', () => {
  test.use({ storageState: authFile('scholar') })

  test('search finds the seeded post and opens it in its channel', async ({ page }) => {
    await openChat(page)

    await rail(page).getByRole('button', { name: 'Search chat' }).click()

    const dialog = page.getByRole('dialog', { name: 'Search messages' })
    await expect(dialog).toBeVisible()

    // The seeded post is the unique hit for these words.
    await dialog.getByLabel('Search messages').fill('quantum error correction')

    const hit = dialog
      .getByRole('button')
      .filter({ hasText: CHAT_FIXTURE.postBody })
      .first()
    await expect(hit).toBeVisible({ timeout: 30_000 })
    await hit.click()

    await expect(dialog).toBeHidden()
    await page.waitForURL(/[?&]channel=/, { timeout: 60_000 })

    // The channel that owns the post is open and shows it.
    await expect(page.getByRole('heading', { name: CHAT_FIXTURE.generalChannel, level: 2 })).toBeVisible()
    await expect(page.getByText(CHAT_FIXTURE.postBody)).toBeVisible()
  })
})
