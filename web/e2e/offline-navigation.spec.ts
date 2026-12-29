import { test, expect } from '@playwright/test'
import { preview } from 'vite'

// The login route needs no API mocks. Use the production worker here so
// the initial requests can finish before it takes control, as on iPhone.
test.use({ serviceWorkers: 'allow' })

test('one online launch makes the full app available offline', async ({ page, context }) => {
  // setOffline can block navigation before WebKit reaches the worker.
  // Shut down an isolated copy of the production preview instead.
  const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } })
  const url = new URL('/login', server.resolvedUrls!.local[0]).href
  try {
    await page.goto(url)
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    await page.close()
  } finally {
    await server.close()
  }
  const reopened = await context.newPage()
  await reopened.goto(url)
  await expect(reopened.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await expect(reopened.getByRole('main')).toHaveCSS('display', 'flex')
})
