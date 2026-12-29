import { test, expect } from '@playwright/test'
import { MOCK_TASKS } from './fixtures/mock-data'
import { mockApi } from './helpers/mock-api'

test.beforeEach(async ({ page }) => {
  await mockApi(page, 'empty')
  await page.clock.setFixedTime(new Date('2027-01-04T12:00:00Z'))
})

test('calendar overflow opens every task on that day and preserves direct task links', async ({ page }) => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    ...MOCK_TASKS[0], id: `report-${i}`, title: `Report ${i + 1}`, subtasks: [],
    position: String(i), due_date: '2027-01-15',
  }))
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: tasks }))
  await page.goto('/calendar')
  const month = page.getByRole('region', { name: 'Month calendar' })
  await expect(month.getByRole('button', { name: /Report/ })).toHaveCount(3)
  await month.getByText('+3 more').click()
  const day = page.getByRole('region', { name: 'Day calendar' })
  await expect(day.getByRole('button', { name: /Report/ })).toHaveCount(6)
  await day.getByRole('button', { name: 'Report 6' }).click()
  await expect(page.getByLabel('Task detail', { exact: true })).toContainText('Report 6')
  await page.goBack()
  await month.getByRole('button', { name: 'Report 1' }).click()
  await expect(page.getByLabel('Task detail', { exact: true })).toContainText('Report 1')
})

test('a busy day opens at the top and Back returns to its date', async ({ page }) => {
  const tasks = Array.from({ length: 25 }, (_, i) => ({
    ...MOCK_TASKS[0], id: `item-${i}`, title: `Item ${i + 1}`, subtasks: [],
    position: String(i), due_date: '2027-01-31',
  }))
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: tasks }))
  await page.goto('/calendar')
  await page.getByRole('link', { name: /22 more/ }).click()
  const back = page.getByRole('link', { name: 'Back to month' })
  await expect(back).toBeInViewport()
  await expect(back).toBeFocused()
  await page.getByRole('listitem').last().scrollIntoViewIfNeeded()
  await page.goBack()
  const date = page.getByRole('link', { name: '31 January 2027', exact: true })
  await expect(date).toBeFocused()
  await expect(date).toBeInViewport()
})

test('a repeat preview opens the original task and displays its time', async ({ page }) => {
  const task = { ...MOCK_TASKS[0], due_date: '2027-01-04', due_time: '17:15', recurrence_rule: 'weekly' }
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: [task] }))
  await page.goto('/calendar?day=2027-01-11')
  const preview = page.getByRole('button', { name: /Repeat preview/ })
  await expect(preview).toContainText('5:15 PM')
  await preview.click()
  await expect(page.getByLabel('Task detail', { exact: true })).toContainText(task.title)
})

test('opening an empty day prefills Quick Add without leaking the date to the month', async ({ page, isMobile }) => {
  await page.goto('/calendar')
  await page.getByRole('button', { name: 'Next month' }).click()
  await page.getByRole('link', { name: '15 February 2027' }).click()
  await expect(page.getByText('No tasks scheduled')).toBeVisible()
  const add = page.getByRole('button', { name: 'New task', exact: true })
  if (isMobile) await add.tap()
  else await page.keyboard.press('/')
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await expect(dialog.getByRole('button', { name: 'Feb 15' })).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Task name' }).fill('Booked from calendar')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Booked from calendar' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to month' }).click()
  await expect(page.getByText('February 2027', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Month calendar' }).getByRole('button', { name: 'Booked from calendar' })).toBeVisible()
  await add.click()
  await expect(dialog.getByRole('button', { name: 'Date', exact: true })).toBeVisible()
})

test('the last Saturday can scroll clear of the floating Add button', async ({ page }) => {
  await page.goto('/calendar')
  const date = page.getByRole('link', { name: '6 February 2027', exact: true })
  await date.evaluate(link => link.scrollIntoView({ block: 'start' }))
  await date.click()
  await expect(page.getByRole('heading', { name: '6 February 2027' })).toBeVisible()
})

test('an invalid day cannot prefill a task', async ({ page }) => {
  await page.goto('/calendar?day=2027-02-30')
  await expect(page.getByRole('region', { name: 'Month calendar' })).toBeVisible()
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'New task' }).getByRole('button', { name: 'Date', exact: true })).toBeVisible()
})
