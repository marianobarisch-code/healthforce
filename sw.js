// Healthforce · service worker (21/12/2026). Solo para el aviso de fin de descanso con la pantalla bloqueada.
// No intercepta pedidos ni guarda nada en caché: la app carga igual que siempre.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  // iOS exige mostrar una notificación por cada push (si no, revoca el permiso).
  e.waitUntil(self.registration.showNotification(d.title || 'Descanso terminado', {
    body: d.body || 'A trabajar', tag: 'hf-rest', renotify: true, icon: 'icon-192.png', badge: 'icon-192.png'
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
