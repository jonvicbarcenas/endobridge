// Service worker for medication reminders. It shows notifications requested by
// the open page and, when push reminders are on, notifications sent by the
// EndoBridge server while no tab is open. No caching is done here.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const title = data.title || 'EndoBridge reminder'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || 'A medication reminder is due.',
      tag: data.tag || 'endobridge-reminder',
      icon: '/favicon.svg',
      data: { url: data.url || '/medications' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = (event.notification.data && event.notification.data.url) || '/medications'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => 'focus' in client)
      if (existing) {
        if ('navigate' in existing) existing.navigate(target).catch(() => undefined)
        return existing.focus()
      }
      return self.clients.openWindow(target)
    }),
  )
})
