import { test, expect } from '@playwright/test'
import { MOCK_COMPLETED_TASKS, MOCK_TASKS } from './fixtures/mock-data'
import { mockApi } from './helpers/mock-api'

test.beforeEach(async ({ page }) => {
  await mockApi(page)
  const active = Array.from({ length: 20 }, (_, i) => ({
    ...MOCK_TASKS[0], title: `Invoice ${i + 1}`, id: `active-${i}`, subtasks: [],
  }))
  const completed = Array.from({ length: 5 }, (_, i) => ({
    ...MOCK_COMPLETED_TASKS[0], title: `Invoice paid ${i + 1}`, id: `done-${i}`,
    description: i === 4 ? 'Reference ABC123' : '',
  }))
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: active }))
  await page.route('**/api/v1/tasks?is_completed=true', route => route.fulfill({ json: completed }))
})

test('search reaches completed matches beyond twenty active results', async ({ page, isMobile }) => {
  await page.goto('/inbox')
  if (isMobile) await page.getByRole('button', { name: 'More' }).tap()
  await page.getByRole('button', { name: /Search/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Search tasks' })
  const input = dialog.getByRole('textbox')
  await input.fill('invoice')
  await expect(dialog.getByRole('button', { name: 'All 25' })).toHaveAttribute('aria-pressed', 'true')
  const more = dialog.getByRole('button', { name: /Show more/ })
  if (isMobile) await more.tap()
  else {
    await more.press('Enter')
    await expect(input).toBeFocused()
  }
  await expect(dialog.getByRole('button', { name: /Invoice/ })).toHaveCount(25)
  await dialog.getByRole('button', { name: 'Active 20' }).click()
  await expect(dialog.getByText(/Invoice paid/)).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Completed 5' }).click()
  await expect(dialog.getByRole('button', { name: /Invoice/ })).toHaveCount(5)
  await input.fill('abc123')
  await input.press('Enter')
  await expect(page.getByLabel('Task detail', { exact: true })).toContainText('Invoice paid 5')
})

test('keyboard navigation reaches the next page of results', async ({ page }) => {
  await page.goto('/inbox')
  await expect(page.getByTestId('task-row')).toHaveCount(20)
  await page.keyboard.press('Control+k')
  const input = page.getByRole('textbox', { name: 'Search tasks' })
  await input.fill('Invoice')
  await expect(page.getByText('Showing 20 of 25')).toBeVisible()
  for (let i = 0; i < 20; i++) await input.press('ArrowDown')
  await input.press('Enter')
  await expect(page.getByLabel('Task detail', { exact: true })).toContainText('Invoice paid')
})

test('Completed searches local history by title, note and label', async ({ page }) => {
  await page.goto('/completed')
  const search = page.getByRole('searchbox', { name: 'Search completed tasks' })
  const rows = page.getByTestId('task-row')
  await expect(rows).toHaveCount(5)
  await search.fill('  ABC123 ')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Invoice paid 5')
  await search.fill('work')
  await expect(rows).toHaveCount(5)
  await search.fill('paid 2')
  await expect(rows).toHaveCount(1)
  await search.fill('missing')
  await expect(page.getByText('No matching completed tasks')).toBeVisible()
  await search.clear()
  await expect(rows).toHaveCount(5)
})
