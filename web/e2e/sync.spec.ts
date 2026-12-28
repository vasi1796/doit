import { test, expect } from '@playwright/test'
import { mockApi, mockApiEmpty } from './helpers/mock-api'

test.use({ timezoneId: 'UTC' })

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/ical/token', route => route.fulfill({ json: { enabled: false } }))
})

test('a pull shows only the final state of a task', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  const events = Array.from({ length: 60 }, (_, i) => ({
    id: String(i), aggregate_id: 'task', aggregate_type: 'task', user_id: 'e2e-user',
    event_type: i === 0 ? 'TaskCreated' : 'TaskTitleUpdated',
    data: { title: i === 59 ? 'Final title' : 'Intermediate title', position: 'a' },
    timestamp: new Date(1000 + i).toISOString(), counter: 0, version: i + 1,
  }))
  const offsets: number[] = []
  await page.route('**/api/v1/sync', route => {
    const { cursor, limit } = route.request().postDataJSON()
    expect(limit).toBeGreaterThan(0)
    offsets.push(cursor.hlc_time)
    const start = cursor.hlc_time === 0 ? 0 : cursor.hlc_time - 999
    const pageEvents = events.slice(start, start + 20)
    return route.fulfill({ json: {
      events: pageEvents, cursor: { hlc_time: start + 1019, hlc_counter: 0 }, more: start < 40,
    } })
  })
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('main')?.textContent?.includes('Intermediate title')) {
        document.documentElement.dataset.intermediate = 'visible'
      }
    }).observe(document, { childList: true, subtree: true, characterData: true })
  })
  await page.goto('/inbox')
  await expect(page.getByText('Final title')).toBeVisible()
  expect(offsets.slice(0, 3)).toEqual([0, 1019, 1039])
  await expect(page.locator('html')).not.toHaveAttribute('data-intermediate', 'visible')
})

test('missed occurrences are recovered and new ones appear on the completing device', async ({ page }) => {
  await mockApiEmpty(page)
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00Z'))
  const today = '2026-03-10'
  const tomorrow = '2026-03-11'
  const names = ['Plants', 'Bins']
  const rows = page.getByTestId('task-row')
  const seed = {
    id: 'cached', title: 'Cached task', position: 'a', priority: 0, is_completed: false,
    is_deleted: false, created_at: new Date(1000).toISOString(), updated_at: new Date(5000).toISOString(),
  }
  let releaseSeed!: () => void
  const waiting = new Promise<void>(resolve => { releaseSeed = resolve })
  await page.route('**/api/v1/tasks?is_completed=false', async route => {
    await waiting
    await route.fulfill({ json: [seed] })
  })
  function occurrences(date: string, time: number) {
    return names.flatMap((title, i) => {
      const base = {
        aggregate_type: 'task', aggregate_id: title + date, user_id: 'e2e-user',
        timestamp: new Date(time).toISOString(),
      }
      return [
        { ...base, id: 'create' + base.aggregate_id, event_type: 'TaskCreated', counter: 2 * i,
          version: 1, data: { title, due_date: date, position: title } },
        { ...base, id: 'rule' + base.aggregate_id, event_type: 'TaskRecurrenceUpdated', counter: 2 * i + 1,
          version: 2, data: { recurrence_rule: 'daily' } },
      ]
    })
  }

  const completed = new Set<string>()
  let ping!: () => void
  await page.routeWebSocket('**/api/v1/ws', ws => {
    ping = () => ws.send(JSON.stringify({ type: 'sync' }))
  })
  let workerReady = false
  await page.route('**/api/v1/sync', async route => {
    const { operations, cursor } = route.request().postDataJSON()
    for (const op of operations) {
      if (op.type === 'CompleteTask') completed.add(op.aggregate_id)
    }
    if (cursor.hlc_time === 0) {
      await route.fulfill({ json: {
        events: [...occurrences(today, 2000), {
          id: 'old', aggregate_type: 'task', aggregate_id: seed.id, event_type: 'TaskTitleUpdated',
          data: { title: 'Old title' }, timestamp: new Date(3000).toISOString(), counter: 0, version: 2,
        }],
        cursor: { hlc_time: 3000, hlc_counter: 0 },
      } })
    } else if (workerReady && cursor.hlc_time === 3000) {
      await route.fulfill({ json: {
        events: occurrences(tomorrow, 6000), cursor: { hlc_time: 6000, hlc_counter: 3 },
      } })
    } else {
      await route.fulfill({ json: { events: [], cursor } })
    }
  })

  await page.goto('/inbox')
  await expect(page.getByText('Loading tasks…')).toBeVisible()
  await expect(page.getByText('Your inbox is clear')).toHaveCount(0)
  releaseSeed()
  await expect(rows).toHaveCount(3)
  await expect(page.getByText(seed.title)).toBeVisible()
  for (const name of names) {
    await rows.filter({ hasText: name }).getByRole('button', { name: 'Mark complete' }).click()
  }
  await expect.poll(() => [...completed].sort()).toEqual(names.map(name => name + today).sort())
  await expect(rows).toHaveCount(1)
  workerReady = true
  ping()
  await expect(rows).toHaveCount(3)
  for (const name of names) {
    const next = rows.filter({ hasText: name })
    await expect(next).toContainText('daily')
    await expect(next).toContainText('Tomorrow')
  }
})

test('a failed batch rolls back before the next pull retries it', async ({ page }) => {
  await mockApiEmpty(page)
  let ping!: () => void
  await page.routeWebSocket('**/api/v1/ws', ws => {
    ping = () => ws.send(JSON.stringify({ type: 'sync' }))
  })
  const create = {
    id: 'create', aggregate_type: 'task', aggregate_id: 'task', event_type: 'TaskCreated',
    data: { title: 'Batch task', position: 'a' }, timestamp: new Date(1000).toISOString(), counter: 0,
  }
  let retry = false
  await page.route('**/api/v1/sync', route => {
    const { cursor } = route.request().postDataJSON()
    if (cursor.hlc_time === 0) {
      return route.fulfill({ json: { events: [create], more: true, cursor: { hlc_time: 1000, hlc_counter: 0 } } })
    }
    const events = cursor.hlc_counter === 0 ? [{
      ...create, id: 'rename', event_type: 'TaskTitleUpdated', counter: 1,
      data: retry ? { title: 'Recovered task' } : null,
    }] : []
    return route.fulfill({ json: { events, cursor: { hlc_time: 1000, hlc_counter: 1 } } })
  })
  await page.goto('/inbox')
  await expect(page.getByText(/could not be applied/)).toBeVisible()
  await expect(page.getByText('Batch task')).toHaveCount(0)
  retry = true
  ping()
  await expect(page.getByText('Recovered task')).toBeVisible()
})

test('the launch mark animates only during a cold start and respects reduced motion', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/lists', async route => {
    await waiting
    await route.fulfill({ json: [] })
  })

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/inbox')
  const status = page.getByRole('status').filter({ hasText: 'Loading tasks…' })
  const mark = page.locator('.loading-mark')
  await expect(status).toBeVisible()
  await expect(mark.locator('.loading-ring')).toHaveCSS('animation-name', 'loading-draw')
  await expect(mark.locator('.loading-tick')).toHaveCSS('animation-name', 'loading-check')

  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await expect.poll(() => mark.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await expect(mark.locator('.loading-tick')).toBeVisible()
  await expect(status).toBeVisible()
  release()
  await expect(page.getByText('Your inbox is clear')).toBeVisible()
  await expect(status).toHaveCount(0)

  // Cached tasks are usable while the network is still catching up.
  await page.route('**/auth/me', route => route.abort())
  await page.reload()
  await expect(page.getByText('Your inbox is clear')).toBeVisible()
  await expect(mark).toHaveCount(0)
})

test('a title draft survives remote priority and description changes and saves once', async ({ page }) => {
  await mockApiEmpty(page)
  let ping!: () => void
  await page.routeWebSocket('**/api/v1/ws', ws => {
    ping = () => ws.send(JSON.stringify({ type: 'sync' }))
  })
  const events = [
    { event_type: 'TaskCreated', data: { title: 'Original', position: 'a', priority: 0 } },
    { event_type: 'TaskTitleUpdated', data: { title: 'Renamed elsewhere' } },
    { event_type: 'TaskPriorityUpdated', data: { priority: 3 } },
    { event_type: 'TaskDescriptionUpdated', data: { description: 'Remote notes' } },
  ].map((event, i) => ({
    ...event, id: String(i), aggregate_type: 'task', aggregate_id: 'draft', user_id: 'e2e-user',
    timestamp: new Date((i + 1) * 1000).toISOString(), counter: 0, version: i + 1,
  }))
  const sent: unknown[] = []
  let available = 1
  await page.route('**/api/v1/sync', route => {
    const { cursor, operations } = route.request().postDataJSON()
    for (const op of operations) sent.push([op.type, op.aggregate_id, op.data])
    return route.fulfill({ json: {
      events: events.slice(cursor.hlc_time / 1000, available),
      cursor: { hlc_time: available * 1000, hlc_counter: 0 },
    } })
  })
  await page.goto('/inbox')
  const row = page.getByTestId('task-row')
  await row.click()
  const detail = page.getByLabel('Task detail', { exact: true })
  await detail.getByRole('heading', { name: 'Original' }).click()
  const title = detail.getByRole('textbox', { name: 'Task title' })
  await expect(title).toBeFocused()
  // Leaving an untouched editor must not revert another device's rename.
  available = 2
  ping()
  await expect(row).toContainText('Renamed elsewhere')
  await title.press('Tab')
  await detail.getByRole('heading', { name: 'Renamed elsewhere' }).click()
  await title.fill('My draft')
  available = 3
  ping()
  await expect(detail.getByRole('button', { name: 'Priority: High' })).toHaveAttribute('aria-pressed', 'true')
  await expect(title).toHaveValue('My draft')
  available = 4
  ping()
  await expect(detail.getByRole('textbox', { name: 'Notes' })).toContainText('Remote notes')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('My draft')
  await title.press('Enter')
  await expect(row).toContainText('My draft')
  await expect.poll(() => sent).toEqual([['UpdateTask', 'draft', { title: 'My draft' }]])
})

test('cancelling a title edit leaves the stored title and the next task intact', async ({ page, isMobile }) => {
  await mockApi(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  await page.goto('/inbox')
  const rows = page.getByTestId('task-row')
  await rows.first().click()
  const detail = page.getByLabel('Task detail', { exact: true })
  const heading = detail.getByRole('heading', { name: 'Review pull request' })
  await heading.click()
  const title = detail.getByRole('textbox', { name: 'Task title' })
  await title.fill('Discard me')
  await title.press('Escape')
  await expect(heading).toBeVisible()
  await expect(rows.first()).toContainText('Review pull request')
  await heading.click()
  await title.fill('Edited first task')
  if (isMobile) await detail.getByRole('button', { name: 'Close', exact: true }).click()
  await rows.nth(1).click()
  await expect(rows.first()).toContainText('Edited first task')
  await expect(detail.getByRole('heading', { name: 'Prepare quarterly review' })).toBeVisible()
  await expect(title).toHaveCount(0)
})

test('closing notes immediately saves the draft and a failed enqueue rolls back completion', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: [{
    id: 'draft', title: 'Draft', position: 'a', priority: 0, is_completed: false, is_deleted: false,
    created_at: new Date(1000).toISOString(), updated_at: new Date(1000).toISOString(),
  }] }))
  await page.goto('/inbox')
  const row = page.getByTestId('task-row')
  await row.click()
  const notes = page.getByRole('textbox', { name: 'Notes' })
  await notes.click()
  await page.keyboard.insertText('Keep this note')
  await page.keyboard.press('Escape')
  await expect(notes).toHaveCount(0)
  await expect(row).toContainText('Keep this note')
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'syncQueue') throw new DOMException('Queue full', 'QuotaExceededError')
      return original.call(this, value, key)
    }
  })
  const complete = row.getByRole('button', { name: 'Mark complete' })
  await complete.click()
  await expect(page.getByText(/Queue full/)).toBeVisible()
  await expect(complete).toBeVisible()
})

test('a rejected offline edit can be inspected and retried', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  const sent: string[] = []
  await page.route('**/api/v1/sync', route => {
    for (const op of route.request().postDataJSON().operations) sent.push(op.operation_id)
    return route.fulfill({ json: { events: [] } })
  })
  await page.goto('/inbox')
  await expect(page.locator('main')).toBeVisible()
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('doit')
    open.onsuccess = () => {
      const tx = open.result.transaction('syncQueue', 'readwrite')
      tx.objectStore('syncQueue').add({
        operationType: 'UpdateTask', aggregateId: 'task', operationId: 'original',
        data: JSON.stringify({ title: 'Offline draft' }), failure: 'rejected', retryCount: 6,
        hlcTime: 1, hlcCounter: 0, createdAt: 1,
      })
      tx.oncomplete = () => { open.result.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }))
  await page.reload()
  await page.getByText('1 unsynced change').click()
  await page.getByText('View change').click()
  await expect(page.locator('pre')).toContainText('Offline draft')
  expect(sent).toEqual([])
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('1 unsynced change')).toHaveCount(0)
  await expect.poll(() => sent).toEqual(['original'])
})

test.describe('local calendar', () => {
  test.use({ timezoneId: 'Europe/London' })

  test('Upcoming rolls over at local midnight after the spring clock change', async ({ page }) => {
    await mockApiEmpty(page)
    await page.routeWebSocket('**/api/v1/ws', () => {})
    await page.clock.install({ time: new Date('2026-03-29T22:59:00Z') })
    await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: [{
      id: 'dst', title: 'Monday task', due_date: '2026-03-30', position: 'a', priority: 0,
      is_completed: false, is_deleted: false, created_at: new Date(1000).toISOString(),
      updated_at: new Date(1000).toISOString(),
    }] }))
    await page.goto('/upcoming')
    const row = page.getByTestId('task-row')
    await expect(row).toContainText('Monday task')
    await expect(row).toContainText('Tomorrow')
    await page.clock.fastForward(65_000)
    await expect(page.getByText('Nothing coming up this week')).toBeVisible()
    await page.goto('/today')
    await expect(row).toContainText('Monday task')
    await expect(row).toContainText('Today')
  })
})

test('completing from detail keeps outstanding subtasks and uses 44px targets', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
  await page.route('**/api/v1/tasks?is_completed=false', route => route.fulfill({ json: [{
    id: 'parent', title: 'Parent', position: 'a', priority: 0, is_completed: false, is_deleted: false,
    subtasks: [{ id: 'child', title: 'Child', position: 'a', is_completed: false }],
    created_at: new Date(1000).toISOString(), updated_at: new Date(1000).toISOString(),
  }] }))
  const changes: string[] = []
  await page.route('**/api/v1/sync', route => {
    for (const op of route.request().postDataJSON().operations) changes.push(op.type)
    return route.fulfill({ json: { events: [] } })
  })
  await page.goto('/inbox')
  const row = page.getByTestId('task-row')
  await expect(row).toContainText('0/1')
  await expect(row.getByRole('button', { name: 'Mark complete' })).toHaveCSS('width', '44px')
  await row.click()
  const detail = page.getByLabel('Task detail', { exact: true })
  const complete = detail.getByRole('button', { name: 'Mark complete' })
  for (const button of [complete, detail.getByRole('button', { name: 'Mark subtask complete' })]) {
    await expect(button).toHaveCSS('width', '44px')
    await expect(button).toHaveCSS('height', '44px')
  }
  await complete.click()
  await expect.poll(() => changes).toEqual(['CompleteTask'])
})

test('Quick Add keeps the whole draft when the last label cannot be queued', async ({ page }) => {
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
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
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'syncQueue' && value.operationType === 'AddLabel') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Queue full', 'QuotaExceededError')
      }
      return add.call(this, value, key)
    }
  })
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
  await mockApiEmpty(page)
  await page.routeWebSocket('**/api/v1/ws', () => {})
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
