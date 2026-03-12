// PixelParty Service Worker — notifications + PWA shell

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Handle push events (background notifications)
self.addEventListener('push', e => {
  const data = e.data ? e.data.json() : {};
  e.waitUntil(
    self.registration.showNotification(data.title || 'PixelParty', {
      body:  data.body  || '',
      icon:  '/icons/icon.svg',
      badge: '/icons/icon.svg',
      tag:   data.tag   || 'pixelparty',
      data:  data.url   || '/',
    })
  );
});

// Click on notification → focus or open app
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      const url = e.notification.data || '/';
      const found = clients.find(c => c.url.startsWith(self.location.origin));
      if (found) return found.focus();
      return self.clients.openWindow(url);
    })
  );
});
