import { test, expect } from '@playwright/test'
import { mockApi } from './helpers/mock-api'
import { rejectNextOperation } from './helpers/queue'

test.use({ timezoneId: 'UTC' })

test.describe('Global Quick Add', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  const title = 'Book tickets'
  for (const { path, heading, expected } of [
    {
      path: '/lists/list-1', heading: 'Project Alpha',
      expected: [{ type: 'CreateTask', data: { title, list_id: 'list-1' } }],
    },
    {
      path: '/labels/label-2', heading: 'Personal',
      expected: [
        { type: 'CreateTask', data: { title } },
        { type: 'AddLabel', data: { label_id: 'label-2' } },
      ],
    },
    {
      path: '/today', heading: 'Today',
      expected: [{ type: 'CreateTask', data: { title, due_date: '2026-03-11' } }],
    },
  ]) {
    test(`a retry after reload keeps the ${heading} defaults and operation IDs`, async ({ page, isMobile }) => {
      // It is already 11 March in Tokyo.
      await page.clock.setFixedTime(new Date('2026-03-10T23:30:00Z'))
      await mockApi(page)
      const uploads: unknown[] = []
      await page.route('**/api/v1/sync', route => {
        const { operations } = route.request().postDataJSON()
        if (!operations.length) return route.fallback()
        uploads.push(operations)
        if (uploads.length === 1) return route.fulfill({ status: 503 })
        return route.fallback()
      })

      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible()
      if (isMobile) await page.getByRole('button', { name: 'New task', exact: true }).tap()
      else await page.keyboard.press('/')
      const dialog = page.getByRole('dialog', { name: 'New task' })
      const input = dialog.getByRole('textbox', { name: 'Task name' })
      await expect(input).toBeFocused()
      await input.fill(title)
      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/v1/sync') && response.status() === 503),
        input.press('Enter'),
      ])
      await expect(dialog).toHaveCount(0)
      const row = page.getByTestId('task-row').filter({ hasText: title })
      await expect(row).toBeVisible()
      expect(uploads[0]).toMatchObject(expected.map(op => ({ ...op, operation_id: expect.stringMatching(/\S/) })))

      await page.reload()
      await expect(row).toBeVisible()
      await expect.poll(() => uploads).toHaveLength(2)
      expect(uploads[1]).toEqual(uploads[0])
    })
  }
})

test('Quick Add keeps the whole draft when the last label cannot be queued', async ({ page }) => {
  await mockApi(page, 'empty')
  await page.route('**/api/v1/labels', route => route.fulfill({ json: [
    { id: 'travel', name: 'Travel', colour: '#000000', position: 'a' },
  ] }))
  const changes: string[] = []
  await page.route('**/api/v1/sync', route => {
    for (const op of route.request().postDataJSON().operations) changes.push(op.type)
    return route.fulfill({ json: { events: [] } })
  })
  await page.goto('/inbox')
  await page.getByRole('button', { name: 'New task...', exact: true }).click()
  const title = page.getByRole('textbox', { name: 'Task name' })
  await title.fill('Plan trip')
  await page.getByRole('button', { name: 'No repeat' }).click()
  await page.getByRole('button', { name: 'Weekly' }).click()
  await page.getByRole('main').getByRole('button', { name: 'Travel' }).click()
  await rejectNextOperation(page, 'AddLabel')
  await title.press('Enter')
  await expect(page.getByText(/Queue full/)).toBeVisible()
  await expect(title).toHaveValue('Plan trip')
  const rows = page.getByTestId('task-row')
  await expect(rows).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Travel/, pressed: true })).toBeVisible()
  await title.press('Enter')
  await expect(title).toHaveValue('')
  await expect(title).toBeFocused()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Plan trip')
  await expect(rows).toContainText('weekly')
  await expect(rows).toContainText('Travel')
  await expect.poll(() => changes).toEqual(['CreateTask', 'UpdateTask', 'AddLabel'])
})

test('inline Quick Add focuses after expanding and respects composition and Escape', async ({ page }) => {
  await mockApi(page, 'empty')
  await page.goto('/inbox')
  const open = page.getByRole('button', { name: 'New task...', exact: true })
  await open.press('Enter')
  const title = page.getByRole('textbox', { name: 'Task name' })
  await expect(title).toBeFocused()
  await title.fill('Draft')
  await title.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(title).toHaveValue('Draft')
  await title.press('Escape')
  await expect(open).toBeFocused()
  await open.press('Space')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('')
  await expect(page.getByTestId('task-row')).toHaveCount(0)
})

test('keyboard editing returns focus to the title after cancelling or saving', async ({ page }) => {
  await mockApi(page)
  await page.goto('/inbox')
  const row = page.getByTestId('task-row').first()
  await row.getByRole('button', { name: /Review pull request/ }).press('Enter')
  const detail = page.getByLabel('Task detail', { exact: true })
  const edit = detail.getByRole('heading').getByRole('button')
  const title = detail.getByRole('textbox', { name: 'Task title' })
  await edit.press('Space')
  await expect(title).toBeFocused()
  await title.fill('Discard me')
  await title.press('Escape')
  await expect(edit).toBeFocused()
  await expect(edit).toHaveText('Review pull request')
  await edit.press('Enter')
  await title.fill('Updated review')
  await title.press('Enter')
  await expect(edit).toBeFocused()
  await expect(edit).toHaveText('Updated review')
  await expect(row).toContainText('Updated review')
})

test('deleting from detail reports a failed Undo and keeps the deletion', async ({ page }) => {
  await mockApi(page)
  const errors: Error[] = []
  page.on('pageerror', error => errors.push(error))
  await page.goto('/inbox')
  const row = page.getByTestId('task-row').filter({ hasText: 'Review pull request' })
  await row.click()
  const detail = page.getByLabel('Task detail', { exact: true })
  await detail.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(detail).toHaveCount(0)
  await expect(row).toHaveCount(0)
  await rejectNextOperation(page, 'RestoreTask')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText(/Queue full/)).toBeVisible()
  await expect(row).toHaveCount(0)
  expect(errors).toEqual([])
})

test('swiping a row completes or deletes without opening detail and Undo restores it', async ({ page }) => {
  await mockApi(page)
  const ops: string[] = []
  await page.route('**/api/v1/sync', route => {
    for (const op of route.request().postDataJSON().operations) ops.push(op.type)
    return route.fulfill({ json: { events: [] } })
  })
  await page.goto('/inbox')
  const detail = page.getByLabel('Task detail', { exact: true })
  const rows = page.getByTestId('task-row')
  const swipe = async (title: string, direction: 'right' | 'left') => {
    const row = rows.filter({ hasText: title })
    await expect(row).toBeVisible()
    const box = await row.boundingBox()
    if (!box) throw new Error('Cannot swipe a hidden task')
    // Start outside the drag handle and checkbox, even on a narrow screen.
    const x = box.x + (direction === 'right' ? 100 : box.width - 12)
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + (direction === 'right' ? 280 : -280), y, { steps: 16 })
    // Release after the row has moved past the swipe threshold.
    await expect.poll(async () => {
      const current = await row.boundingBox()
      return current ? Math.abs(current.x - box.x) : 0
    }).toBeGreaterThan(80)
    await page.mouse.up()
    // WebKit may pause exit animations. The command must still reach sync
    // and the departing row must immediately leave keyboard navigation.
    await expect.poll(() => ops.at(-1)).toBe(direction === 'right' ? 'CompleteTask' : 'DeleteTask')
    await expect(row.getByRole('button')).toHaveCount(0)
    await expect(detail).toHaveCount(0)
  }

  await swipe('Review pull request', 'right')
  await page.reload()
  await expect(rows.filter({ hasText: 'Prepare quarterly review' })).toBeVisible()
  await expect(rows.filter({ hasText: 'Review pull request' })).toHaveCount(0)
  await swipe('Prepare quarterly review', 'left')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(rows.filter({ hasText: 'Prepare quarterly review' })).toHaveCount(1)
  await expect.poll(() => ops).toEqual(['CompleteTask', 'DeleteTask', 'RestoreTask'])
  await page.reload()
  const restored = rows.filter({ hasText: 'Prepare quarterly review' })
  await restored.click({ position: { x: 105, y: 2 } })
  await expect(detail.getByRole('heading', { name: 'Prepare quarterly review' })).toBeVisible()
})

test('a rapid remote reopen during the completion animation leaves the task usable', async ({ page }) => {
  await mockApi(page)
  let ping!: () => void
  await page.routeWebSocket('**/api/v1/ws', ws => {
    ping = () => ws.send(JSON.stringify({ type: 'sync' }))
  })
  const now = Date.now() + 60_000
  const changes = [
    { event_type: 'TaskUncompleted', data: {} },
    { event_type: 'TaskTitleUpdated', data: { title: 'Reopened' } },
  ].map((event, i) => ({
    ...event, id: 'change-' + i, aggregate_id: 'task-1', aggregate_type: 'task', user_id: 'e2e-user',
    timestamp: new Date(now + i).toISOString(), counter: 0, version: i + 3,
  }))
  let reopen = false
  await page.route('**/api/v1/sync', route => {
    if (!reopen) return route.fulfill({ json: { events: [] } })
    reopen = false
    return route.fulfill({ json: { events: changes, cursor: { hlc_time: now + 1, hlc_counter: 0 } } })
  })
  await page.goto('/inbox')
  const row = page.getByTestId('task-row').first()
  await expect.poll(() => !!ping).toBe(true)
  await row.getByRole('button', { name: 'Mark complete' }).click()
  reopen = true
  ping()
  await expect(row).toContainText('Reopened')
  await expect(row.getByRole('button', { name: 'Mark complete' })).toBeEnabled()
})
