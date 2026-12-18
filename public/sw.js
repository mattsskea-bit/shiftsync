self.addEventListener('push', (e) => {
  let payload = { title: 'ShiftSync', body: 'Your schedule has an update.' };
  try {
    payload = { ...payload, ...e.data.json() };
  } catch {}
  e.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: 'shiftsync-update',
    }),
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow('/'));
});
