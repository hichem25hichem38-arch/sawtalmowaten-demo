/* ═══════════════════════════════════════════════════════════════
   إشعارات الهاتف (Web Push) — عميل البوابتين (المواطن / الموظفون)
   - لا يطلب الإذن إلا بعد ضغط المستخدم على زر «تفعيل».
   - يتجدّد الاشتراك تلقائيًا إذا كان الإذن ممنوحًا سابقًا.
   - الاشتراك يُحفظ على الخادم مربوطًا بالحساب (لا يُستخدم لعرض أي شيء آخر).
   - يعمل على التطبيق المثبّت وعلى HTTPS؛ ويُخفى الزر إن كان الخادم غير مهيّأ.
   ═══════════════════════════════════════════════════════════════ */
(function (window) {
  'use strict';

  var state = { key: null, checked: false, busy: false };

  function supports() {
    return !!window.isSecureContext && 'serviceWorker' in navigator &&
      'PushManager' in window && 'Notification' in window;
  }

  function toast(message) {
    if (window.P && typeof window.P.toast === 'function') window.P.toast(message);
  }

  function toBytes(base64url) {
    var raw = String(base64url || '').replace(/-/g, '+').replace(/_/g, '/');
    raw += '='.repeat((4 - (raw.length % 4)) % 4);
    var bin = atob(raw);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (res) { return res.json().catch(function () { return null; }); });
  }

  function ready() { return navigator.serviceWorker.ready; }

  function loadKey() {
    if (state.checked) return Promise.resolve(state.key);
    return fetch('/api/push/key', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        state.checked = true;
        state.key = data && data.enabled && data.publicKey ? data.publicKey : null;
        return state.key;
      })
      .catch(function () { state.checked = true; return null; });
  }

  function current() {
    return ready().then(function (reg) { return reg.pushManager.getSubscription(); });
  }

  function save(subscription) {
    var raw = subscription && subscription.toJSON ? subscription.toJSON() : {};
    return post('/api/push/subscribe', {
      subscription: { endpoint: raw.endpoint, keys: raw.keys }
    });
  }

  function subscribe() {
    return loadKey().then(function (key) {
      if (!key) throw new Error('disabled');
      return ready();
    }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (existing) {
        if (existing) return save(existing);
        return reg.pushManager
          .subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(state.key) })
          .then(save);
      });
    }).then(function (result) {
      return !!(result && result.ok);
    });
  }

  // إن كان الإذن ممنوحًا سابقًا: يُعاد الاشتراك بلا سؤال (بعد تغيير المتصفح مثلًا)
  function ensure() {
    if (!supports() || Notification.permission !== 'granted') return Promise.resolve(false);
    return fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data || !data.ok) return false;
        return subscribe();
      })
      .catch(function () { return false; });
  }

  function enable() {
    if (!supports()) return Promise.resolve('unsupported');
    if (state.busy) return Promise.resolve('busy');
    state.busy = true;
    return loadKey().then(function (key) {
      if (!key) return 'disabled';
      return Notification.requestPermission().then(function (permission) {
        if (permission !== 'granted') return permission;
        return subscribe().then(function (ok) { return ok ? 'granted' : 'error'; });
      });
    }).catch(function () { return 'error'; }).then(function (result) {
      state.busy = false;
      return result;
    });
  }

  function disable() {
    return current().then(function (subscription) {
      if (!subscription) return true;
      return post('/api/push/unsubscribe', { endpoint: subscription.endpoint })
        .then(function () { return subscription.unsubscribe(); })
        .then(function () { return true; });
    }).catch(function () { return false; });
  }

  function stateOf(subscription) {
    if (Notification.permission === 'denied') return 'denied';
    return subscription && Notification.permission === 'granted' ? 'on' : 'off';
  }

  function paint(card, button, subscription) {
    var status = stateOf(subscription);
    var line = card.querySelector('[data-push-note]');
    var labels = {
      on: { button: 'إيقاف', note: 'مفعّلة على هذا الجهاز ✅' },
      off: { button: 'تفعيل', note: 'استقبل تنبيهًا على هاتفك عند ردّ المصلحة أو تغيّر حالة طلبك.' },
      denied: { button: 'مرفوضة', note: 'الإشعارات مرفوضة لهذا التطبيق — اسمح بها من إعدادات الهاتف أو المتصفح.' }
    };
    var entry = labels[status];
    button.textContent = entry.button;
    button.disabled = status === 'denied';
    if (line) line.textContent = entry.note;
    card.setAttribute('data-push-state', status);
  }

  // يربط بطاقة الإشعارات في صفحة «الإشعارات» بحالة الإذن والاشتراك
  function mount(card, button) {
    if (!card || !button) return;
    if (!supports()) { card.style.display = 'none'; return; }
    loadKey().then(function (key) {
      if (!key) { card.style.display = 'none'; return; }
      card.style.display = '';
      current().then(function (subscription) {
        paint(card, button, subscription);
      }).catch(function () { card.style.display = 'none'; });
      button.onclick = function () {
        button.disabled = true;
        current().then(function (subscription) {
          var active = subscription && Notification.permission === 'granted';
          if (active) {
            return disable().then(function (ok) {
              toast(ok ? 'تم إيقاف إشعارات الهاتف' : 'تعذّر إيقاف الإشعارات');
            });
          }
          return enable().then(function (result) {
            if (result === 'granted') toast('تم تفعيل إشعارات الهاتف ✅');
            else if (result === 'denied') toast('الإشعارات مرفوضة من إعدادات الهاتف', 'error');
            else if (result === 'default') toast('لم يُمنح إذن الإشعارات');
            else toast('تعذّر تفعيل الإشعارات على هذا الجهاز', 'error');
          });
        }).then(function () {
          return current();
        }).then(function (subscription) {
          paint(card, button, subscription);
        }).catch(function () {
          button.disabled = false;
          toast('تعذّر تفعيل الإشعارات على هذا الجهاز', 'error');
        });
      };
    });
  }

  window.AppPush = {
    ensure: ensure,
    enable: enable,
    disable: disable,
    mount: mount,
    supported: supports
  };

  // تجديد هادئ عند فتح التطبيق (بلا أي نافذة إذن)
  if (supports()) {
    if (document.readyState === 'complete') ensure();
    else window.addEventListener('load', function () { ensure(); });
  }
})(window);
