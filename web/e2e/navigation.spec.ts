import { test, expect } from '@playwright/test'
import { MOCK_COMPLETED_TASKS } from './fixtures/mock-data'
import { mockApi } from './helpers/mock-api'

test.describe('Default landing route', () => {
  test('root redirects to Today', async ({ page }) => {
    await mockApi(page)
    await page.goto('/')
    await page.waitForURL('**/today')
    await expect(page.locator('main h1').first()).toHaveText('Today')
  })

  test('unknown route redirects to Today', async ({ page }) => {
    await mockApi(page)
    await page.goto('/no-such-page')
    await page.waitForURL('**/today')
    await expect(page.locator('main h1').first()).toHaveText('Today')
  })
})

test.describe('App layout', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page)
  })

  test('one sidebar loads settings once across navigation and resizing', async ({ page, isMobile }) => {
    let requests = 0
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/ical/token')) requests++
    })
    await page.goto('/inbox')
    if (isMobile) await page.getByRole('button', { name: 'More' }).click()
    const sidebar = page.locator('aside.frosted-sidebar')
    await expect(sidebar).toHaveCount(1)
    await expect(sidebar.getByRole('button', { name: 'Calendar Feed' })).toBeEnabled()
    await sidebar.getByRole('link', { name: 'Today' }).click()
    await expect(page.locator('main h1').first()).toHaveText('Today')
    await page.setViewportSize({ width: isMobile ? 1280 : 390, height: 800 })
    if (!isMobile) await page.getByRole('button', { name: 'More' }).click()
    await expect(sidebar.getByRole('link', { name: 'Project Alpha' })).toBeVisible()
    expect(requests).toBe(1)
  })

  test('Trash explains retention and restores older tasks without an expiry countdown', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-06-01T12:00:00Z'))
    await page.goto('/trash')
    const main = page.getByRole('main')
    await expect(main.getByText('Old task to clean up')).toBeVisible()
    await expect(main.getByTitle(/Auto-delete/)).toHaveCount(0)
    await expect(main.getByText('Tasks stay in Trash until you restore them.')).toBeVisible()
    await main.getByRole('button', { name: 'Restore' }).click()
    await expect(main.getByText('Trash is empty')).toBeVisible()
    await page.goto('/inbox')
    await expect(page.getByTestId('task-row').filter({ hasText: 'Old task to clean up' })).toBeVisible()
  })

  test('mobile tabs stay tappable over a long Completed list', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Only narrow screens have a bottom bar')
    const tasks = Array.from({ length: 24 }, (_, i) => ({
      ...MOCK_COMPLETED_TASKS[0], id: `done-${i}`, title: `Finished task ${i}`, position: String(i),
    }))
    await page.route('**/api/v1/tasks?is_completed=true', route => route.fulfill({ json: tasks }))
    await page.goto('/inbox')
    const nav = page.getByRole('navigation', { name: 'Primary' })
    await nav.getByRole('link', { name: 'Done' }).tap()
    const rows = page.getByTestId('task-row')
    await expect(rows).toHaveCount(tasks.length)

    // A covered bar still passes a visibility check. Tap through the real controls.
    const more = nav.getByRole('button', { name: 'More' })
    await more.tap()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()

    // WebKit emulation reports a zero inset even on the iPhone profile.
    await page.addStyleTag({ content: ':root { --safe-area-bottom: 34px }' })
    await rows.last().scrollIntoViewIfNeeded()
    const lastBottom = await rows.last().evaluate(row => row.getBoundingClientRect().bottom)
    expect(lastBottom).toBeLessThanOrEqual(await nav.evaluate(bar => bar.getBoundingClientRect().top))

    await rows.nth(10).scrollIntoViewIfNeeded()
    await nav.getByRole('link', { name: 'Today' }).tap()
    await expect(page).toHaveURL(/\/today$/)
  })

  test('mobile search hands off from the drawer to task detail', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'The drawer opens on narrow screens')
    await page.goto('/inbox')
    const more = page.getByRole('button', { name: 'More' })
    await more.click()
    await page.getByRole('button', { name: 'Search' }).click()
    const input = page.getByRole('textbox', { name: 'Search tasks' })
    await input.fill('Review pull request')
    await page.getByRole('dialog', { name: 'Search tasks' }).getByText('Review pull request').click()
    const detail = page.getByRole('dialog', { name: 'Task detail' })
    await expect(detail).toBeVisible()
    await detail.getByRole('button', { name: 'Close' }).last().click()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('navigation', { name: 'Views' })).toHaveCount(0)
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(more).toBeFocused()
  })

  test('returning to a route does not reopen a previous selection', async ({ page }) => {
    await page.goto('/today')
    await page.getByRole('link', { name: 'Inbox' }).click()
    await page.getByTestId('task-row').filter({ hasText: 'Review pull request' }).click()
    const detail = page.getByLabel('Task detail', { exact: true })
    await expect(detail).toBeVisible()
    await page.goBack()
    await expect(page.locator('main h1').first()).toHaveText('Today')
    await expect(detail).toHaveCount(0)
    await page.goForward()
    await expect(page.locator('main h1').first()).toHaveText('Inbox')
    await expect(detail).toHaveCount(0)
  })

  test('Quick Add handles the first shortcut as soon as Today appears', async ({ page }) => {
    // Send the first key in the same browser turn as the heading appears.
    // Waiting for a locator round trip can hide the startup race.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('main h1')) return
        observer.disconnect()
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
      })
      observer.observe(document, { childList: true, subtree: true })
    })
    await page.goto('/today')
    const dialog = page.getByRole('dialog', { name: 'New task' })
    await expect(dialog.getByRole('textbox', { name: 'Task name' })).toBeFocused()
  })

  test('quick add takes focus and leaves shortcuts typed in its fields alone', async ({ page }) => {
    await page.goto('/lists/list-1')
    await expect(page.getByRole('heading', { name: 'Project Alpha' })).toBeVisible()
    await page.keyboard.press('/')
    const dialog = page.getByRole('dialog', { name: 'New task' })
    const input = dialog.getByRole('textbox', { name: 'Task name' })
    await expect(input).toBeFocused()
    await input.pressSequentially('read/write')
    await expect(input).toHaveValue('read/write')
    await input.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('a failed account check pauses a cold start before seeding or syncing', async ({ page }) => {
    await page.route('**/auth/me', route => route.fulfill({ status: 503 }))
    const requests: string[] = []
    page.on('request', req => {
      const path = new URL(req.url()).pathname
      if (path.startsWith('/api/v1/')) requests.push(path)
    })
    await page.goto('/inbox')
    await expect(page.getByText('Sync paused. Reload to retry.')).toBeVisible()
    expect(requests).toEqual([])
  })
})
