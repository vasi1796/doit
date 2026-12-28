// Vite supplies SHELL and CACHE_NAME for this build. addAll is atomic:
// a failed download must leave the previous offline app usable.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    await cache.addAll(SHELL.map(([url, integrity]) => new Request(url, { integrity, cache: 'reload' })))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    const obsolete = keys.filter(key =>
      key === 'doit-v1' || (key.startsWith('doit-shell-') && key !== CACHE_NAME)
    )
    await Promise.all(obsolete.map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (/^\/(api|auth|ical|deploy|healthz)(\/|$)/.test(url.pathname)) return

  if (request.mode === 'navigate') {
    // Serve online updates immediately. Only a completed install can replace
    // the offline HTML and its matching bundle.
    event.respondWith((async () => {
      try {
        const response = await fetch('/index.html')
        if (response.ok) return response
      } catch {
        // Offline. Use the last complete installation.
      }
      return caches.match('/index.html', { cacheName: CACHE_NAME })
    })())
  } else if (SHELL.some(([path]) => path === url.pathname)) {
    event.respondWith(caches.match(request, { cacheName: CACHE_NAME })
      .then(cached => cached || fetch(request)))
  }
})

// Push notification received (Web Push via VAPID)
self.addEventListener('push', (event) => {
  // A malformed payload must still show a notification — repeated silent
  // pushes risk Safari revoking the userVisibleOnly subscription
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = data.title || 'DoIt Reminder'
  const options = {
    body: data.body || 'You have tasks due today',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: data.url || '/today' },
  }
  event.waitUntil(
    self.registration.showNotification(title, options).then(() => {
      if (navigator.setAppBadge) {
        return navigator.setAppBadge()
      }
    })
  )
})

// Notification clicked — focus or open app
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  if (navigator.clearAppBadge) {
    navigator.clearAppBadge()
  }
  const url = event.notification.data?.url || '/today'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (new URL(client.url).pathname === url && 'focus' in client) {
          return client.focus()
        }
      }
      return self.clients.openWindow(url)
    })
  )
})
