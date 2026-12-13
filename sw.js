/* ═══════════════════════════════════════════════════════════════
   Service Worker للتثبيت على الهاتف — لا يخزّن شيئًا.
   - أندرويد لا يعرض «تثبيت التطبيق» إلا بوجود Service Worker.
   - لا تخزين مؤقت للصفحات ولا للواجهة: كل طلب يمرّ إلى الشبكة كما هو،
     فلا يظهر كود قديم بعد كل نشر، ولا تُخزَّن بيانات الطلبات أو الجلسة.
   - يستقبل إشعارات الهاتف (Web Push) من الخادم ويعرضها بدون فتح التطبيق.
   ═══════════════════════════════════════════════════════════════ */

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

// مستمع موجود بلا اعتراض: الطلبات تصل إلى الشبكة مباشرة
self.addEventListener('fetch', function () {
  /* تمرير مباشر */
});

/* ── إشعار الهاتف: يصل من الخادم مشفّرًا، ونعرضه هنا ── */
self.addEventListener('push', function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: (event.data && event.data.text && event.data.text()) || '' };
  }
  var title = (data && data.title) || 'صوت المواطن';
  var options = {
    body: (data && data.body) || 'لديك تحديث جديد على طلبك.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    data: { url: (data && data.url) || '/citizen' }
  };
  if (data && data.tag) options.tag = data.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});

/* ── الضغط على الإشعار: يفتح التطبيق على بوابته بدل فتح تبويب مكرّر ── */
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var target = (event.notification.data && event.notification.data.url) || '/citizen';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var client = list[i];
        if (client.url.indexOf(target) === 0 && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow ? self.clients.openWindow(target) : null;
    })
  );
});
