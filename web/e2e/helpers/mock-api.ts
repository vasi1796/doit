import type { Page } from '@playwright/test'
import {
  MOCK_TASKS,
  MOCK_COMPLETED_TASKS,
  MOCK_DELETED_TASKS,
  MOCK_LISTS,
  MOCK_LABELS,
} from '../fixtures/mock-data'

const initialReads = {
  'tasks?is_completed=false': MOCK_TASKS,
  'tasks?is_completed=true': MOCK_COMPLETED_TASKS,
  'tasks?is_deleted=true': MOCK_DELETED_TASKS,
  lists: MOCK_LISTS,
  labels: MOCK_LABELS,
}

// Register before navigation. Tests that send pings or return changes
// register their own routes afterwards, which take precedence.
export async function mockApi(page: Page, data: 'seeded' | 'empty' = 'seeded') {
  await page.route('**/auth/me', route => route.fulfill({ json: { user_id: 'e2e-user' } }))
  for (const [path, rows] of Object.entries(initialReads)) {
    await page.route(`**/api/v1/${path}`, route => route.fulfill({ json: data === 'empty' ? [] : rows }))
  }
  await page.route('**/api/v1/snapshots', route => route.fulfill({ json: [] }))
  await page.route('**/api/v1/ical/token', route => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: { enabled: false } })
  })
  await page.routeWebSocket('**/api/v1/ws', () => {})
  await page.route('**/api/v1/sync', route => {
    const { cursor } = route.request().postDataJSON()
    return route.fulfill({ json: { cursor, events: [] } })
  })
}
