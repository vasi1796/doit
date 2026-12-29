import { test, expect } from '@playwright/test'
import { MOCK_TASKS } from './fixtures/mock-data'
import { mockApi } from './helpers/mock-api'

test('calendar repeats on the adjusted day after a shorter month', async ({ page }) => {
  await mockApi(page, 'empty')
  await page.clock.setFixedTime(new Date('2027-02-15T12:00:00Z'))
  const monthly = { ...MOCK_TASKS[0], title: 'Rent', due_date: '2027-01-30', recurrence_rule: 'monthly' }
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: [monthly] }))
  await page.goto('/calendar')
  const calendar = page.getByRole('region', { name: 'Month calendar' })
  const rentOn = (date: string) => calendar.locator(`[data-date="${date}"]`).getByRole('button', { name: 'Rent' })
  await expect(rentOn('2027-02-28')).toBeVisible()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByText('March 2027')).toBeVisible()
  await expect(rentOn('2027-03-28')).toBeVisible()
  await expect(rentOn('2027-03-02')).toHaveCount(0)
})
