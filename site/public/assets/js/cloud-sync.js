/* ═══════════════════════════════════════════════════════════════
   مزامنة مع الخادم المشترك + جلسة الدخول
   - تسجيل الدخول والتسجيل يجريان على الخادم (كوكي HttpOnly)،
     وليس في المتصفح فقط.
   - /api/state يرجع فقط البيانات التي يحق للدور رؤيتها.
   - تُمسح نسخة التخزين المحلي عند تغيير الحساب حتى لا تبقى بيانات
     جهاز مشترك ظاهرة لمستخدم آخر.
   وتبقى تعمل محليًا (localStorage) إذا تعذّر الوصول للخادم.
   ═══════════════════════════════════════════════════════════════ */
(function (window, document) {
  'use strict';

  var API = '/api';
  // الاستطلاع هو أكبر مستهلك لحصة الطلبات: فاصل أساسي ثلاث دقائق، يتضاعف مع كل دورة
  // لا يتغيّر فيها شيء حتى ربع ساعة، ولا يعمل إطلاقًا خارج صفحات الطلبات.
  var POLL_MS = 180000;     // فاصل المزامنة الأساسي للتبويب المرئي
  var POLL_MAX_MS = 900000; // سقف التباعد حين لا تتغيّر البيانات
  var IDLE_MS = 300000;     // توقف الاستطلاع بعد خمس دقائق بلا نشاط من المستخدم
  var HEALTH_MS = 600000;   // فحص الشارة كل عشر دقائق
  // الصفحات التي تعرض بيانات الطلبات؛ خارجها لا يوجد ما يستدعي الاستطلاع
  var DEMAND_PAGES = ['complaints', 'dashboard', 'reports', 'archive'];
  var pollDelay = POLL_MS;
  var pollTimer = null;
  var pollDueAt = 0; // موعد الدورة القادمة: يُستعمل لمعرفة إن كان التباعد قد طال
  var STORAGE = {
    complaints: 'app_complaints',
    citizens: 'app_citizens',
    users: 'app_users',
    audit: 'app_audit_log',
    notifications: 'app_setting_notifications'
  };
  var COLLECTIONS = Object.keys(STORAGE);

  var applying = false;
  var rev = 0;
  var online = false;
  var locked = false;
  var signedOut = false; // لا جلسة محلية معروفة: نتوقف عن فحوص الخادم التي تردّ 401 قبل الدخول
  var started = false;
  var busy = false;
  var pushTimer = null;
  var pushInFlight = null; // الدفعة الجارية: منع إرسال السجل نفسه مرتين
  var lastSeen = {};
  var accepted = {}; // معرّفات السجلات التي أكّد الخادم حفظها
  var readyResolve = null;
  var lastActivity = Date.now();
  var readyPromise = new Promise(function (resolve) { readyResolve = resolve; });
  var serverCloud = null; // معلومات مزامنة الخادم المحلي مع السحابة (إن وُجدت)
  var rejections = {};    // طلبات رفضها الخادم نهائيًا (سقف المساحة) — لا تُعاد محاولتها
  var lastError = null;   // آخر سبب رفض من الخادم (يُعرض للمستخدم)
  // جيل بيانات القاعدة على الخادم: يتغيّر بتصفير النسخة التجريبية، فيُعرف العميل
  // القديم ويُمسح بدل أن يعيد رفع سجلاته المخزّنة
  var GEN_KEY = 'app_db_generation';
  var generation = '';
  try { generation = localStorage.getItem(GEN_KEY) || ''; } catch (e) { generation = ''; }

  COLLECTIONS.forEach(function (name) { lastSeen[name] = {}; });

  /* ───────── أدوات ───────── */
  function readLocal(name) {
    try {
      var parsed = JSON.parse(localStorage.getItem(STORAGE[name]) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function recordsOf(list) {
    return (Array.isArray(list) ? list : []).filter(function (r) { return r && r.id; });
  }

  function writeLocal(name, list) {
    applying = true;
    try {
      localStorage.setItem(STORAGE[name], JSON.stringify(list));
    } catch (e) {
      console.error('تعذر حفظ بيانات المزامنة', e);
    } finally {
      applying = false;
    }
  }

  function stamp(record) {
    if (!record) return 0;
    var t = Date.parse(record.updatedAt || record.createdAt || record.timestamp || record.at || 0);
    return isFinite(t) ? t : 0;
  }

  function merge(current, incoming) {
    var byId = new Map();
    var order = [];
    current.forEach(function (r) {
      if (!r || !r.id) return;
      var key = String(r.id);
      if (!byId.has(key)) order.push(key);
      byId.set(key, r);
    });
    incoming.forEach(function (r) {
      if (!r || !r.id) return;
      var key = String(r.id);
      var existing = byId.get(key);
      if (!existing) {
        order.push(key);
        byId.set(key, r);
      } else if (stamp(r) >= stamp(existing)) {
        byId.set(key, r);
      }
    });
    return order.map(function (key) { return byId.get(key); });
  }

  function normalize(name, list) {
    if (name !== 'notifications') return list;
    return list.slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }

  function rememberSent(payload) {
    if (!payload) return;
    Object.keys(payload).forEach(function (name) {
      if (!lastSeen[name]) lastSeen[name] = {};
      payload[name].forEach(function (r) {
        lastSeen[name][String(r.id)] = JSON.stringify(r);
      });
    });
  }

  // الترقيم المرجعي ملك الخادم: رقم العميل مؤقّت (من نسخته المحلية)، فنعتمد رقم
  // الخادم من رد الرفع حتى يرى المواطن الرقم نفسه الذي تراه المصلحة.
  function applyReferences(map) {
    if (!map) return;
    var list = recordsOf(readLocal('complaints'));
    var touched = false;
    list.forEach(function (r) {
      var ref = map[String(r.id)];
      if (!ref || r.referenceNo === ref) return;
      r.referenceNo = ref;
      touched = true;
    });
    if (!touched) return;
    writeLocal('complaints', list);
    // الرقم الجديد صار مطابقًا لما على الخادم فلا يُرفع كتغيير محلي
    list.forEach(function (r) {
      if (map[String(r.id)] && lastSeen.complaints) lastSeen.complaints[String(r.id)] = JSON.stringify(r);
    });
    announce();
  }

  function announce() {
    try {
      window.dispatchEvent(new CustomEvent('app-cloud-updated'));
    } catch (e) { /* المتصفحات القديمة */ }
  }

  /* ───────── صندوق الصادر: شكاوى لم يؤكد الخادم حفظها ───────── */
  var OUTBOX = 'app_outbox';

  // بلا userId: يضع السجلات في الصندوق. مع userId: يستخرج سجلاته منه ويدمجها في السجلات.
  function outbox(records, userId) {
    var box = [];
    try { box = JSON.parse(localStorage.getItem(OUTBOX) || '[]') || []; } catch (e) { box = []; }
    if (!userId) {
      records.forEach(function (c) {
        if (!box.some(function (x) { return x.id === c.id; })) box.push(c);
      });
    } else {
      var mine = box.filter(function (c) { return c.createdBy === userId; });
      box = box.filter(function (c) { return mine.indexOf(c) === -1; });
      records = merge(records, mine);
    }
    try { localStorage.setItem(OUTBOX, JSON.stringify(box.slice(-20))); } catch (e) { /* ignore */ }
    return records;
  }

  // مسح ذاكرة الجهاز كاملة مع صندوق الصادر: لا يعود شيء منها إلى الخادم
  function wipeLocal() {
    resetCache(false);
    try { localStorage.removeItem(OUTBOX); } catch (e) { /* ignore */ }
  }

  function resetCache(keepOutbox) {
    if (keepOutbox !== false) outbox((pending() || {}).complaints || [], null);
    rev = 0;
    locked = false;
    busy = false;
    accepted = {};
    rejections = {};
    lastError = null;
    COLLECTIONS.forEach(function (name) {
      lastSeen[name] = {};
      applying = true;
      try { localStorage.removeItem(STORAGE[name]); } catch (e) { /* ignore */ }
      applying = false;
    });
  }

  /* ───────── مؤشر الاتصال ───────── */
  function badgeStyles() {
    if (document.getElementById('cloud-badge-style')) return;
    var style = document.createElement('style');
    style.id = 'cloud-badge-style';
    // على الهاتف يبقى مؤشر صغير حتى لا يغطي أزرار النموذج
    style.textContent = '@media(max-width:600px){#cloud-badge{padding:6px 9px!important;font-size:11px!important}#cloud-badge .cb-label{display:none}}';
    (document.head || document.body).appendChild(style);
  }

  function badge() {
    badgeStyles();
    var el = document.getElementById('cloud-badge');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cloud-badge';
      el.style.cssText = 'position:fixed;bottom:calc(var(--demo-banner-h,0px) + 10px + env(safe-area-inset-bottom,0px));left:10px;z-index:9998;font-family:Cairo,Arial,sans-serif;' +
        'font-size:11px;font-weight:800;padding:5px 12px;border-radius:99px;cursor:pointer;' +
        'box-shadow:0 2px 10px rgba(0,0,0,.18);user-select:none;';
      document.body.appendChild(el);
    }
    var linked = serverCloud && serverCloud.linked;
    if (locked) {
      el.innerHTML = '🔒 <span class="cb-label">يلزم تسجيل الدخول</span>';
      el.style.background = 'rgba(90,98,112,.92)';
      el.style.color = '#fff';
      el.title = 'البيانات محمية — سجّل الدخول لمزامنة طلباتك';
    } else if (signedOut) {
      // زائر غير مسجّل: لا فحوص خادم ولا خطأ 401، والمؤشر يدلّ على الدخول
      el.innerHTML = '🔒 <span class="cb-label">سجّل الدخول للمزامنة</span>';
      el.style.background = 'rgba(90,98,112,.92)';
      el.style.color = '#fff';
      el.title = 'البيانات محمية — سجّل الدخول لمزامنة طلباتك';
    } else if (online) {
      el.innerHTML = '☁️ <span class="cb-label">' + (linked ? 'متزامن مع السحابة' : 'متصل بالخادم') + '</span>';
      el.style.background = 'rgba(30,132,73,.92)';
      el.style.color = '#fff';
      el.title = linked
        ? 'البيانات المحلية مشتركة مع قاعدة السحابة — آخر مزامنة: ' + (serverCloud.lastSyncAt ? new Date(serverCloud.lastSyncAt).toLocaleTimeString('ar-DZ') : '—')
        : 'الطلبات والإشعارات تتزامن مع الخادم — اضغط للتحديث';
    } else {
      el.innerHTML = '⚠️ <span class="cb-label">غير متصل — حفظ محلي</span>';
      el.style.background = 'rgba(202,111,30,.92)';
      el.style.color = '#fff';
      el.title = 'تعذّر الوصول إلى الخادم، يتم الحفظ محليًا فقط — اضغط للمحاولة';
    }
    el.onclick = function () { syncNow(true); };
    return el;
  }

  function setOnline(value) {
    if (online === value && document.getElementById('cloud-badge')) {
      if (value) locked = false;
      badge();
      return;
    }
    online = value;
    if (value) locked = false;
    badge();
  }

  async function refreshServerInfo() {
    try {
      var response = await fetch(API + '/health', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) return;
      var data = await response.json();
      serverCloud = data && data.cloud && data.cloud.enabled ? data.cloud : null;
      badge();
    } catch (e) { /* لا يؤثر على المزامنة */ }
  }

  function markLocked() {
    var first = !locked;
    locked = true;
    signedOut = true;
    online = false;
    badge();
    if (first) {
      try { window.dispatchEvent(new CustomEvent('app-cloud-auth-lost')); } catch (e) { /* ignore */ }
    }
  }

  /* ───────── نداءات الخادم ───────── */
  async function postJson(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body)
    });
  }

  async function login(username, password, portal) {
    try {
      var response = await postJson('/login', {
        username: username,
        password: password,
        portal: portal
      });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { ok: false, unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        // رسالة الخادم نفسها تفرّق بين المعلّق والمرفوض وخطأ كلمة المرور،
        // وreason هو سبب الرفض المقروء من قيد التدقيق فيُضاف إليها
        return {
          ok: false,
          error: (data && data.error) || 'تعذر تسجيل الدخول',
          reason: (data && data.reason) || ''
        };
      }
      resetCache();
      signedOut = false;
      setOnline(true);
      writeLocal('complaints', outbox(readLocal('complaints'), data.session.userId));
      await syncNow(true);
      return { ok: true, session: data.session };
    } catch (e) {
      return { ok: false, unsupported: true, offline: true };
    }
  }

  /* الدخول كزائر تجريبي: الخادم ينشئ حسابًا خاصًا بهذا المتصفّح وحده (في الديمو).
     الحساب يعطي حصة اليوم الخاصة بالزائر، فلا يشارك حساب citizen المشترك. */
  async function demoGuest() {
    try {
      var response = await postJson('/demo/guest', {});
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { ok: false, unsupported: true, error: 'الدخول كزائر تجريبي غير متاح على هذا الخادم' };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { ok: false, error: (data && data.error) || 'تعذّر إنشاء حساب الزائر التجريبي' };
      }
      resetCache();
      signedOut = false;
      setOnline(true);
      await syncNow(true);
      return { ok: true, session: data.session };
    } catch (e) {
      return { ok: false, offline: true, error: 'الدخول كزائر تجريبي يتطلب اتصالًا بالخادم' };
    }
  }

  /* مزوّدو الدخول الذين يعلنهم الخادم (Google / كلمة المرور) */
  async function authProviders() {
    try {
      var response = await fetch(API + '/auth/providers', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!response.ok) return { ok: false };
      return await response.json();
    } catch (e) {
      return { ok: false, unsupported: true, offline: true };
    }
  }

  /* الدخول المباشر بحساب Google: credential = ID token من Google Identity Services.
     دخول فقط: لا يُنشئ حسابًا (التسجيل مسار واحد في «حساب جديد»). */
  async function googleLogin(credential) {
    try {
      var response = await postJson('/auth/google', { credential: credential });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { ok: false, unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return {
          ok: false,
          code: (data && data.code) || null,
          error: (data && data.error) || 'تعذّر الدخول بحساب Google',
          reason: (data && data.reason) || ''
        };
      }
      resetCache();
      signedOut = false;
      setOnline(true);
      writeLocal('complaints', outbox(readLocal('complaints'), data.session.userId));
      await syncNow(true);
      return { ok: true, session: data.session };
    } catch (e) {
      return { ok: false, unsupported: true, offline: true };
    }
  }

  /* ربط بريد حساب (كلمة مرور) بحساب Google لاحقًا، من داخل البوابة،
     دون المساس بالاسم الذي كتبه المواطن. */
  async function linkGoogle(credential) {
    try {
      var response = await postJson('/account/link-google', { credential: credential });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { ok: false, unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { ok: false, error: (data && data.error) || 'تعذّر ربط حساب Google' };
      }
      resetCache();
      signedOut = false;
      setOnline(true);
      await syncNow(true);
      return { ok: true, session: data.session };
    } catch (e) {
      return { ok: false, unsupported: true, offline: true };
    }
  }

  async function register(input) {
    try {
      var response = await postJson('/register', input || {});
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { ok: false, unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { ok: false, error: (data && data.error) || 'تعذر إنشاء الحساب' };
      }
      // طلب معلّق: لا جلسة ولا مزامنة — الدخول يُفتح بعد موافقة مدير النظام
      if (data && data.pending) return { ok: true, pending: true, message: data.message };
      resetCache();
      signedOut = false;
      setOnline(true);
      await syncNow(true);
      return { ok: true, session: data.session };
    } catch (e) {
      return { ok: false, unsupported: true, offline: true };
    }
  }

  // اعتماد طلب رئيس حي أو رفضه (مدير النظام وحده على الخادم)
  async function mayorApplication(userId, approve, reason) {
    try {
      var response = await postJson('/admin/mayor-applications/' + (approve ? 'approve' : 'reject'), {
        userId: String(userId),
        reason: reason || ''
      });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) return { ok: false, error: (data && data.error) || 'تعذر تنفيذ الطلب' };
      return { ok: true };
    } catch (e) {
      return { ok: false, offline: true, error: 'اعتماد الطلب يتطلب اتصالًا بالخادم' };
    }
  }

  // حذف حقيقي على الخادم أولًا، ثم إزالة النسخة المحلية. بلا اتصال لا يُحذف شيء.
  async function deleteRecord(collection, id) {
    if (!STORAGE[collection] || !id) return { ok: false, error: 'طلب حذف غير صالح' };
    try {
      var response = await postJson('/delete-record', { collection: collection, id: String(id) });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { unsupported: true };
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { ok: false, error: (data && data.error) || 'تعذر الحذف على الخادم' };
      }
      var remaining = recordsOf(readLocal(collection)).filter(function (r) {
        return String(r.id) !== String(id);
      });
      writeLocal(collection, remaining);
      if (lastSeen[collection]) delete lastSeen[collection][String(id)];
      rev = 0; // مزامنة كاملة تالية حتى لا يبقى السجل في نسخة العميل
      return { ok: true, data: data };
    } catch (e) {
      return { ok: false, offline: true, error: 'الحذف النهائي يتطلب اتصالًا بالخادم — أعد المحاولة عند توفر الإنترنت' };
    }
  }

  // حذف نهائي لدفعة طلبات أُرشفت PDF على الجهاز (يرفضه الخادم لأي طلب غير مؤهّل)
  async function purgeArchived(ids) {
    var list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
    if (!list.length) return { ok: false, error: 'لا توجد طلبات محددة' };
    try {
      var response = await postJson('/archive/purge', { ids: list });
      var data = null;
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { ok: false, error: (data && data.error) || 'تعذر الحذف النهائي على الخادم' };
      }
      var gone = {};
      list.forEach(function (id) { gone[id] = true; });
      writeLocal('complaints', recordsOf(readLocal('complaints')).filter(function (r) {
        return !gone[String(r.id)];
      }));
      writeLocal('audit', recordsOf(readLocal('audit')).filter(function (entry) {
        return !gone[String(entry.complaintId || '')];
      }));
      writeLocal('notifications', recordsOf(readLocal('notifications')).filter(function (note) {
        return !gone[String(note.complaintId || '')];
      }));
      list.forEach(function (id) {
        if (lastSeen.complaints) delete lastSeen.complaints[id];
        delete accepted[id];
      });
      rev = 0; // مزامنة كاملة تالية: لا يبقى في نسخة العميل ما حُذف من الخادم
      return {
        ok: true,
        removed: (data && data.removed) || 0,
        skipped: (data && data.skipped) || [],
        files: (data && data.files) || 0
      };
    } catch (e) {
      return { ok: false, offline: true, error: 'الحذف النهائي يتطلب اتصالًا بخادم المصلحة' };
    }
  }

  async function session() {
    try {
      var response = await fetch(API + '/session', { cache: 'no-store', credentials: 'same-origin' });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { unsupported: true };
      }
      if (!response.ok) return { ok: false };
      var data = await response.json();
      if (data && data.ok && data.session) {
        locked = false;
        signedOut = false;
        var local = recordsOf(readLocal('complaints'));
        var restored = outbox(local, data.session.userId);
        if (restored.length > local.length) {
          writeLocal('complaints', restored);
          syncNow(false);
        }
        return { ok: true, session: data.session };
      }
      return { ok: false };
    } catch (e) {
      return { unsupported: true, offline: true };
    }
  }

  async function logout() {
    try {
      await fetch(API + '/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (e) { /* حتى لو تعذّر، نمسح النسخة المحلية */ }
    resetCache();
    signedOut = true;
    setOnline(false);
    badge();
  }

  /* ───────── المزامنة ───────── */
  async function pull() {
    // لا فحوص لمن لا جلسة له؛ وتبقى تعمل متى وُجدت جلسة محلية (وضع الخادم المحلي)
    if (signedOut && !localSessionExists()) return false;
    try {
      var response = await fetch(API + '/state?since=' + rev, { cache: 'no-store', credentials: 'same-origin' });
      if (response.status === 401) {
        markLocked();
        return false;
      }
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var payload = await response.json();
      setOnline(true);
      // التصفير يغيّر جيل البيانات: تُمحى ذاكرة الجهاز قبل أي دمج أو رفع،
      // فلا تعود سجلات الموجة السابقة إلى الخادم
      if (payload.generation) {
        var storedGeneration = '';
        try { storedGeneration = localStorage.getItem(GEN_KEY) || ''; } catch (e) { storedGeneration = ''; }
        if (storedGeneration && storedGeneration !== String(payload.generation)) {
          wipeLocal();
          generation = String(payload.generation);
          try { localStorage.setItem(GEN_KEY, generation); } catch (e) { /* ignore */ }
          return pull();
        }
        generation = String(payload.generation);
      }
      if (!payload.changed && payload.rev) {
        // إذا كان رقم النسخة على الخادم أقدم من نسختنا فالبيانات أُعيد ضبطها:
        // نطلب مزامنة كاملة بدلًا من البقاء عالقين على نسخة لا تتغيّر أبدًا
        rev = payload.rev < rev ? 0 : payload.rev;
        return false;
      }
      rev = payload.rev || rev;
      var changed = false;
      COLLECTIONS.forEach(function (name) {
        var remote = recordsOf(payload.collections ? payload.collections[name] : []);
        if (!remote.length) return;
        var local = recordsOf(readLocal(name));
        var merged = normalize(name, merge(local, remote));
        if (JSON.stringify(merged) !== JSON.stringify(local)) {
          writeLocal(name, merged);
          changed = true;
        }
        // ما جاء من الخادم ولم يتغيّر محليًا لا يُعاد رفعه (يمنع تكرار التحديثات)
        var remoteJson = new Map();
        remote.forEach(function (r) { remoteJson.set(String(r.id), JSON.stringify(r)); });
        merged.forEach(function (r) {
          var key = String(r.id);
          var sent = remoteJson.get(key);
          if (sent !== undefined && sent === JSON.stringify(r)) lastSeen[name][key] = sent;
        });
      });
      if (changed) announce();
      return changed;
    } catch (e) {
      setOnline(false);
      return false;
    }
  }

  function pending() {
    var payload = {};
    var any = false;
    COLLECTIONS.forEach(function (name) {
      var changes = recordsOf(readLocal(name)).filter(function (r) {
        return lastSeen[name][String(r.id)] !== JSON.stringify(r);
      });
      if (changes.length) {
        payload[name] = changes;
        any = true;
      }
    });
    return any ? payload : null;
  }

  // طلب رفضه الخادم (سقف سنوي أو طلب يومي مكرر): يُزال من الجهاز فلا يظهر كطلب قائم
  // ولا يعود للإرسال، ويصل إشعار الرفض الذي سجّله الخادم في لوحة الإشعارات.
  function rejectComplaint(data) {
    var id = String((data && data.complaintId) || '');
    if (!id) return;
    rejections[id] = {
      id: id,
      code: data.code || 'REJECTED',
      error: data.error || 'رُفض تقديم الطلب',
      at: Date.now()
    };
    writeLocal('complaints', recordsOf(readLocal('complaints')).filter(function (r) {
      return String(r.id) !== id;
    }));
    // آثار الإدراج المرفوض (تدقيق + إشعار «طلب جديد») تُزال معه فلا تُرفع
    // لاحقًا كسجلات يتيمة تشير إلى طلب لم يُحفظ أصلًا
    writeLocal('audit', recordsOf(readLocal('audit')).filter(function (entry) {
      return String(entry.complaintId || '') !== id;
    }));
    writeLocal('notifications', recordsOf(readLocal('notifications')).filter(function (note) {
      return String(note.complaintId || '') !== id;
    }));
    if (lastSeen.complaints) delete lastSeen.complaints[id];
    delete accepted[id];
    try {
      var box = JSON.parse(localStorage.getItem(OUTBOX) || '[]');
      if (Array.isArray(box)) {
        localStorage.setItem(OUTBOX, JSON.stringify(box.filter(function (r) {
          return String(r && r.id) !== id;
        })));
      }
    } catch (e) { /* صندوق الصادر غير موجود */ }
    try {
      window.dispatchEvent(new CustomEvent('app-cloud-rejected', { detail: rejections[id] }));
    } catch (e) { /* المتصفحات القديمة */ }
    Promise.resolve().then(pull);
  }

  // دفعة واحدة في المرة: التزامن الآلي وwaitForAccepted يتشاركان الطلب نفسه
  // فلا يُرفع السجل الواحد في دفعتين متزامنتين.
  function push() {
    if (!pushInFlight) {
      pushInFlight = pushOnce().then(function (result) {
        pushInFlight = null;
        return result;
      }, function (err) {
        pushInFlight = null;
        throw err;
      });
    }
    return pushInFlight;
  }

  async function pushOnce(retriedStale) {
    if (signedOut && !localSessionExists()) return false;
    var payload = pending();
    if (!payload) return false;
    try {
      var response = await fetch(API + '/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ collections: payload, generation: generation })
      });
      if (response.status === 401) {
        markLocked();
        return false;
      }
      var data = null;
      try { data = await response.json(); } catch (e) { data = null; }
      if (response.status === 409 && data && data.code === 'STALE_CLIENT') {
        // جهاز من موجة سابقة: تُمحى ذاكرته ويُعاد السحب والرفع مرة واحدة
        if (retriedStale) return false;
        wipeLocal();
        generation = String(data.generation || '');
        try { localStorage.setItem(GEN_KEY, generation); } catch (e) { /* ignore */ }
        await pull();
        return pushOnce(true);
      }
      if (!response.ok) {
        if (data && (data.code === 'COMPLAINT_CAP' || data.code === 'DAILY_LIMIT' || data.code === 'TRIAL_ENDED')) rejectComplaint(data);
        lastError = (data && data.error) || ('HTTP ' + response.status);
        // الخادم ردّ فعلًا: الاتصال قائم، والرفض سياسة لا انقطاع شبكة
        setOnline(true);
        return false;
      }
      lastError = null;
      // لا نتقدّم بالنسخة من الرفع: السحب التالي ينقل ما تغيّر (بما فيه ما رفعناه)،
      // وإلا فقد نفوت كتابة أخرى حملت رقم النسخة الذي تقدّمنا إليه
      rememberSent(payload);
      applyReferences(data && data.references);
      (Array.isArray(data.accepted) ? data.accepted : []).forEach(function (item) {
        if (item && item.id) accepted[String(item.id)] = true;
      });
      setOnline(true);
      return true;
    } catch (e) {
      setOnline(false);
      return false;
    }
  }

  function schedulePush() {
    if (applying) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { push(); }, 400);
  }

  // لا نستطلع والخلفية مغلقة: كل صفحة مخفية توفّر آلاف الطلبات يوميًا
  function pageHidden() {
    return typeof document !== 'undefined' && document.hidden === true;
  }

  // أوقف الاستطلاع أيضًا حين لا يلمس المستخدم الصفحة: التبويب المتروك مفتوحًا يستهلك حصة الطلبات
  function idleTooLong() {
    return Date.now() - lastActivity > IDLE_MS;
  }

  // الصفحة الحالية في لوحة الموظفين (البوابات المستقلة بلا موجّه: تُعدّ ذات صلة دائمًا)
  function currentPage() {
    try {
      if (window.Router && window.Router.current) return String(window.Router.current);
    } catch (e) { /* لا موجّه في هذه الصفحة */ }
    return null;
  }

  function pollingRelevant() {
    var page = currentPage();
    return page === null || DEMAND_PAGES.indexOf(page) !== -1;
  }

  // دورة استطلاع واحدة مؤجّلة: كل دورة تُجدول التالية بفاصل قد يتغيّر،
  // فلا تُصرف طلبات على صفحة لا تعرض طلبات أو على تكرار لا جديد فيه
  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollDueAt = Date.now() + pollDelay;
    pollTimer = setTimeout(async function () {
      pollTimer = null;
      if (pageHidden() || idleTooLong() || !pollingRelevant()) {
        schedulePoll();
        return;
      }
      var changed = await syncNow(false);
      pollDelay = changed ? POLL_MS : Math.min(POLL_MAX_MS, pollDelay * 2);
      schedulePoll();
    }, pollDelay);
  }

  function resetPoll() {
    pollDelay = POLL_MS;
    schedulePoll();
  }

  // مراقبة تغيّر الصفحة بلا أي طلب شبكة: التنقل داخل اللوحة لا يغيّر عنوان الصفحة،
  // فبدونها يبقى الاستطلاع موقوفًا بعد مغادرة صفحة الطلبات حتى الدورة التالية.
  // العودة إلى صفحة طلبات تُزامن فورًا وتُعيد الفاصل إلى أساسه.
  var lastPage = null;
  function watchPage() {
    setInterval(function () {
      var page = currentPage();
      if (page === lastPage) return;
      lastPage = page;
      // التبويب المخفي يُزامَن عند عودته (visibilitychange)، فلا عمل هنا
      if (pageHidden() || !pollingRelevant()) return;
      resetPoll();
      syncNow(false);
    }, 5000);
  }

  function markActive() {
    var wasIdle = idleTooLong();
    lastActivity = Date.now();
    // العودة بعد خمول: مزامنة واحدة فورًا بدل انتظار الفاصل
    if (wasIdle) { resetPoll(); syncNow(false); return; }
    // تباعد الاستطلاع بسبب سكون البيانات لكن المستخدم يعمل الآن:
    // أعده إلى الفاصل الأساسي حتى لا ينتظر خمس عشرة دقيقة أمام صفحة قد تغيّرت
    if (pollDueAt - Date.now() > POLL_MS) resetPoll();
  }

  var lastActivityCheck = 0;
  function onActivity() {
    var now = Date.now();
    if (now - lastActivityCheck < 1000) return;
    lastActivityCheck = now;
    markActive();
  }

  // يعيد true إذا تغيّرت البيانات فعلًا (يُستعمل لتباعد الاستطلاع)
  async function syncNow(force) {
    if (busy || (!force && (pageHidden() || idleTooLong()))) return false;
    busy = true;
    try {
      var changed = await pull();
      await push();
      if (force && online) announce();
      return !!changed;
    } finally {
      busy = false;
    }
  }

  // يعيد true فقط إذا أكّد الخادم حفظ السجل (أو ينتهي بعد المهلة)
  async function waitForAccepted(id, timeout) {
    var key = String(id);
    var deadline = Date.now() + (timeout || 9000);
    while (!accepted[key] && !locked && Date.now() < deadline) {
      if (rejections[key]) return false;
      await push();
      if (rejections[key]) return false;
      if (!accepted[key]) await new Promise(function (r) { setTimeout(r, 600); });
    }
    return !!accepted[key];
  }

  // هل توجد جلسة معروفة على هذا الجهاز؟ تُفحص جلسة اللوحة وتخزين البوابات.
  // مع الشك نكمل كما كان (لا نعطّل المزامنة في الوضع المكتبي أو قاعدة قديمة).
  function localSessionExists() {
    try {
      if (window.DataLayer && typeof window.DataLayer.getSession === 'function' && window.DataLayer.getSession()) return true;
      if (localStorage.getItem('app_session')) return true;
      if (sessionStorage.getItem('portal.session.staff') || sessionStorage.getItem('portal.session.citizen')) return true;
      return false;
    } catch (e) {
      return true;
    }
  }

  async function init() {
    if (started) return readyPromise;
    started = true;
    // الزائر غير المسجّل لا يملك ما يزامنه: نتجنّب طلبات /state و/push التي تردّ 401
    signedOut = !localSessionExists();
    badge();
    // 1) نستقبل ما هو موجود على الخادم  2) ثم نرفع كل ما هو محلي ولم يُرفع بعد
    try {
      if (!signedOut) {
        await pull();
        await push();
      }
    } finally {
      if (readyResolve) { readyResolve(); readyResolve = null; }
    }
    schedulePoll();
    watchPage();
    refreshServerInfo();
    setInterval(function () {
      if (!pageHidden() && !idleTooLong() && pollingRelevant()) refreshServerInfo();
    }, HEALTH_MS);
    window.addEventListener('online', function () { syncNow(true); });
    // عند العودة إلى التبويب نُزامن فورًا ثم نُكمل بالفاصل الحالي
    document.addEventListener('visibilitychange', function () {
      if (pageHidden()) return;
      lastActivity = Date.now();
      resetPoll();
      syncNow(true);
    });
    // أي تفاعل من المستخدم ينقل الصفحة من الخمول إلى المزامنة الدورية
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'].forEach(function (name) {
      window.addEventListener(name, onActivity, { passive: true });
    });
    return readyPromise;
  }

  // ينتهي بعد أول مزامنة كاملة (أو بعد فشل الاتصال) — تستخدمه الصفحات قبل التهيئة التجريبية
  function ready() {
    if (!started) init();
    return readyPromise;
  }

  /* ───────── اعتراض الحفظ المحلي لدفعه للخادم ───────── */
  var originalSetItem = localStorage.setItem.bind(localStorage);
  var watched = COLLECTIONS.map(function (name) { return STORAGE[name]; });
  localStorage.setItem = function (key, value) {
    originalSetItem(key, value);
    if (!applying && watched.indexOf(key) !== -1) schedulePush();
  };

  window.AppCloud = {
    init: init,
    ready: ready,
    syncNow: syncNow,
    pull: pull,
    push: push,
    login: login,
    demoGuest: demoGuest,
    authProviders: authProviders,
    googleLogin: googleLogin,
    linkGoogle: linkGoogle,
    register: register,
    mayorApplication: mayorApplication,
    deleteRecord: deleteRecord,
    purgeArchived: purgeArchived,
    // هل الصفحة الحالية تعرض بيانات طلبات؟ (قاعدة واحدة للاستطلاع وبطاقة المساحة)
    isLivePage: pollingRelevant,
    session: session,
    logout: logout,
    reset: resetCache,
    waitForAccepted: waitForAccepted,
    rejectionFor: function (id) {
      var r = rejections[String(id)];
      return r ? { code: r.code, error: r.error } : null;
    },
    lastError: function () { return lastError; },
    isOnline: function () { return online; },
    isLocked: function () { return locked; },
    revision: function () { return rev; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    setTimeout(init, 0);
  }
})(window, document);
