/* ═══════════════════════════════════════════════════════════════
   بوابة الشكاوى — النواة المشتركة (المواطن / الموظفون)
   تقرأ وتكتب نفس مفاتيح التخزين التي يستخدمها index.html
   حتى تتزامن الطلبات والإشعارات والرسائل بين كل الصفحات.
   ═══════════════════════════════════════════════════════════════ */
(function (window) {
  'use strict';

  var KEY = {
    complaints: 'app_complaints',
    citizens: 'app_citizens',
    users: 'app_users',
    audit: 'app_audit_log',
    notifications: 'app_setting_notifications'
  };

  // قائمة احتياطية مشتركة (assets/js/districts.js) تُستعمل إن تعذّر الوصول للخادم
  var DISTRICTS = (window.SAWT_DISTRICTS || []).slice();

  // أسماء الأحياء تأتي من الخادم (يعدّلها مدير النظام). تُستبدل في مكانها
  // حتى يبقى المرجع P.DISTRICTS صالحًا، وعند تعذّر الاتصال تبقى القائمة المحلية.
  function loadDistricts() {
    if (typeof fetch !== 'function') return Promise.resolve(DISTRICTS.slice());
    return fetch('/api/districts', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        var list = data && Array.isArray(data.districts) ? data.districts : [];
        var clean = list.map(function (d) { return String(d == null ? '' : d).trim(); })
          .filter(function (d, i, all) { return d && all.indexOf(d) === i; });
        if (clean.length) {
          DISTRICTS.length = 0;
          clean.forEach(function (d) { DISTRICTS.push(d); });
        }
        return DISTRICTS.slice();
      })
      .catch(function () { return DISTRICTS.slice(); });
  }

  var TYPES = {
    environment: 'البيئة', security: 'الأمن', roads: 'الطرقات', electricity_gas: 'الكهرباء والغاز',
    water: 'المياه', health: 'الصحة', education: 'التعليم', transport: 'النقل',
    infrastructure: 'البنية التحتية', other: 'أخرى'
  };

  var DEPARTMENTS = ['البيئة', 'الأمن', 'الطرقات', 'الكهرباء والغاز', 'المياه', 'الصحة', 'التعليم', 'النقل', 'البنية التحتية', 'أخرى'];

  var TYPE_DEPARTMENT = {
    environment: 'البيئة', security: 'الأمن', roads: 'الطرقات', electricity_gas: 'الكهرباء والغاز',
    water: 'المياه', health: 'الصحة', education: 'التعليم', transport: 'النقل',
    infrastructure: 'البنية التحتية', other: 'أخرى'
  };

  var STATUS = {
    new: { label: 'جديدة', cls: 'b-new' },
    in_progress: { label: 'قيد المعالجة', cls: 'b-progress' },
    resolved: { label: 'محلولة', cls: 'b-solved' },
    rejected: { label: 'مرفوضة', cls: 'b-rejected' },
    archived: { label: 'مؤرشفة', cls: 'b-archived' }
  };

  var PRIORITY = {
    normal: { label: 'عادية', cls: 'pr-normal' },
    urgent: { label: 'عاجلة', cls: 'pr-urgent' },
    critical: { label: 'حرجة', cls: 'pr-critical' }
  };

  var ROLE_LABEL = { mayor: 'مدير المصلحة', technical: 'رئيس المصلحة', admin: 'مدير النظام', citizen: 'رئيس الحي' };

  // أدوار كل بوابة: المواطن في بوابته، والموظف في بوابة الموظفين،
  // ومدير المصلحة يدخل بوابة الموظفين عند غياب الموظف، ولوحة الإدارة لمدير المصلحة ومدير النظام
  var PORTAL_ROLES = {
    citizen: ['citizen'],
    employee: ['technical', 'mayor'],
    console: ['mayor', 'admin'],
    staff: ['mayor', 'technical', 'admin']
  };
  var PORTAL_HINTS = {
    citizen: 'هذه البوابة مخصّصة لرؤساء الأحياء فقط',
    employee: 'بوابة الموظفين مخصّصة للموظفين ومدير المصلحة فقط',
    console: 'لوحة الإدارة مخصّصة لمدير المصلحة ومدير النظام فقط',
    staff: 'هذه البوابة مخصّصة لموظفي المصلحة فقط'
  };

  /* ───────────── تخزين ───────────── */
  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
      return fallback;
    }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { console.error('تعذر حفظ البيانات', e); }
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function hashPass(p) {
    var h = 5381;
    p = String(p || '');
    for (var i = 0; i < p.length; i++) h = ((h << 5) + h + p.charCodeAt(i)) >>> 0;
    return 'h' + h.toString(16);
  }
  // مفتاح مقارنة الأسماء: يوحّد التشكيل وهمزات الألف والمسافات (نفس قاعدة الخادم)
  function normalizeName(value) {
    return String(value || '')
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function nowISO() { return new Date().toISOString(); }
  function fmtDate(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('ar-DZ', { year: 'numeric', month: 'long', day: 'numeric' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('ar-DZ', { dateStyle: 'medium', timeStyle: 'short' });
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString('ar-DZ'); }

  /* ───────────── تحقق ───────────── */
  function normalizePhone(value) {
    var s = String(value || '').replace(/[\s\-().]/g, '');
    if (/^\+213\d{9}$/.test(s)) s = '0' + s.slice(4);
    if (/^00213\d{9}$/.test(s)) s = '0' + s.slice(5);
    return s;
  }
  function isValidPhone(value) { return /^0[5-7]\d{8}$/.test(normalizePhone(value)); }
  function isValidEmail(value) { return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(value || '').trim()); }

  /* ───────────── قراءة/كتابة الكيانات ───────────── */
  function getUsers() { return read(KEY.users, []); }
  function getUserById(id) { return getUsers().find(function (u) { return u.id === id; }); }
  function getUserByUsername(name) {
    var n = String(name || '').trim().toLowerCase();
    return getUsers().find(function (u) { return String(u.username || '').toLowerCase() === n; });
  }
  function saveUser(user) {
    var list = getUsers();
    var i = list.findIndex(function (u) { return u.id === user.id; });
    if (i >= 0) list[i] = Object.assign({}, list[i], user); else list.push(user);
    write(KEY.users, list);
  }

  function getCitizens() { return read(KEY.citizens, []); }
  function getCitizenById(id) { return getCitizens().find(function (c) { return c.id === id; }); }
  function saveCitizen(citizen) {
    var list = getCitizens();
    var i = list.findIndex(function (c) { return c.id === citizen.id; });
    if (i >= 0) list[i] = Object.assign({}, list[i], citizen); else list.push(citizen);
    write(KEY.citizens, list);
  }

  function getComplaints() { return read(KEY.complaints, []); }
  function getComplaint(id) { return getComplaints().find(function (c) { return c.id === id; }); }
  function saveComplaint(complaint) {
    var list = getComplaints();
    var i = list.findIndex(function (c) { return c.id === complaint.id; });
    if (i >= 0) list[i] = complaint; else list.unshift(complaint);
    write(KEY.complaints, list);
  }

  function getAuditLog() { return read(KEY.audit, []); }
  function appendAudit(entry) {
    var log = getAuditLog();
    log.unshift(entry);
    write(KEY.audit, log.slice(0, 800));
  }

  /* ───────────── الإشعارات ───────────── */
  function allNotifications() { return read(KEY.notifications, []); }
  function notify(userId, message, complaintId) {
    if (!userId) return;
    var list = allNotifications();
    list.unshift({
      id: uid('n'),
      userId: userId,
      message: message,
      complaintId: complaintId || null,
      createdAt: nowISO(),
      read: false
    });
    write(KEY.notifications, list.slice(0, 500));
  }
  function notifyRole(role, message, complaintId, department) {
    getUsers().filter(function (u) {
      if (u.role !== role) return false;
      if (u.isActive === false) return false;
      if (department && u.department && u.department !== department) return false;
      return true;
    }).forEach(function (u) { notify(u.id, message, complaintId); });
  }
  function notificationsFor(userId) {
    return allNotifications().filter(function (n) { return n.userId === userId; });
  }
  function unreadCount(userId) {
    return notificationsFor(userId).filter(function (n) { return !n.read; }).length;
  }
  function markAllRead(userId) {
    var at = nowISO();
    var list = allNotifications().map(function (n) {
      if (n.userId === userId) { n.read = true; n.updatedAt = at; }
      return n;
    });
    write(KEY.notifications, list);
    emit();
  }
  function markRead(id) {
    var at = nowISO();
    var list = allNotifications().map(function (n) {
      if (n.id === id) { n.read = true; n.updatedAt = at; }
      return n;
    });
    write(KEY.notifications, list);
    emit();
  }

  /* ───────────── الجلسات ───────────── */
  var SESSION = { citizen: 'portal.session.citizen', staff: 'portal.session.staff' };
  function getSession(portal) {
    try {
      var raw = sessionStorage.getItem(SESSION[portal]);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function setSession(portal, session) {
    try {
      if (session) sessionStorage.setItem(SESSION[portal], JSON.stringify(session));
      else sessionStorage.removeItem(SESSION[portal]);
    } catch (e) { /* ignore */ }
  }

  /* ───────────── الملفات والموقع ───────────── */
  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file) return resolve(null);
      if (!/^image\//.test(file.type)) return reject(new Error('الملف المرفق ليس صورة'));
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('تعذر قراءة الصورة')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('صورة غير صالحة')); };
        img.onload = function () {
          var max = 1000;
          var scale = Math.min(1, max / Math.max(img.width, img.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve({
            id: uid('att'),
            name: file.name,
            type: 'image/jpeg',
            dataUrl: canvas.toDataURL('image/jpeg', 0.72)
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function getGPS() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) {
        return reject(new Error('المتصفح لا يدعم تحديد الموقع — أدخل الإحداثيات يدويًا'));
      }
      if (window.isSecureContext === false) {
        return reject(new Error('تحديد الموقع يتطلب اتصالًا آمنًا (HTTPS) — افتح الموقع عبر https أو أدخل الإحداثيات يدويًا'));
      }

      var done = false;
      // حارس أخير: بعض هواتف أندرويد لا تستدعي أي دالة عند رفض الإذن أو تعليق GPS
      var watchdog = setTimeout(function () {
        finishError(new Error('لم يصل تحديد الموقع من الهاتف — تأكد من تشغيل GPS والسماح بالموقع، أو أدخل الإحداثيات يدويًا'));
      }, 40000);

      function finishOk(pos) {
        if (done) return;
        done = true;
        clearTimeout(watchdog);
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy || null,
          capturedAt: nowISO()
        });
      }

      function finishError(err) {
        if (done) return;
        done = true;
        clearTimeout(watchdog);
        reject(err);
      }

      function attempt(highAccuracy, timeout) {
        var requested;
        try {
          requested = navigator.geolocation.getCurrentPosition(finishOk, function (err) {
            if (err && err.code === 1) {
              return finishError(new Error('إذن الموقع مرفوض — اسمح بالموقع لهذا الموقع من إعدادات المتصفح، أو أدخل الإحداثيات يدويًا'));
            }
            // محاولة ثانية بدقة أقل: تفيد داخل المباني وعلى الشبكة الخلوية
            if (highAccuracy) return attempt(false, 15000);
            finishError(new Error(err && err.code === 3
              ? 'انتهت مدة تحديد الموقع — اخرج إلى مكان مكشوف وحاول مجددًا، أو أدخل الإحداثيات يدويًا'
              : 'تعذر تحديد الموقع — تأكد من تشغيل GPS، أو أدخل الإحداثيات يدويًا'));
          }, { enableHighAccuracy: highAccuracy, timeout: timeout, maximumAge: 0 });
        } catch (e) {
          return finishError(new Error('تعذر تحديد الموقع — تحقق من إذن الموقع في المتصفح أو أدخل الإحداثيات يدويًا'));
        }
        if (requested === undefined) { /* بعض المتصفحات لا تعيد شيئًا */ }
      }

      function start() {
        // موقع جديد دائمًا: لا نستخدم موقعًا مخزّنًا قديمًا لشكوى جديدة
        attempt(true, 20000);
      }

      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'geolocation' }).then(function (permission) {
          if (permission.state === 'denied') {
            finishError(new Error('إذن الموقع مرفوض — اسمح بالموقع لهذا الموقع من إعدادات المتصفح (⋮ ← الإعدادات ← إعدادات الموقع ← الموقع)، أو أدخل الإحداثيات يدويًا'));
            return;
          }
          start();
        }).catch(start);
      } else {
        start();
      }
    });
  }

  function normalizeGPS(lat, lng) {
    var latitude = Number(lat);
    var longitude = Number(lng);
    if (!isFinite(latitude) || !isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    return { latitude: latitude, longitude: longitude, accuracy: null, capturedAt: nowISO() };
  }

  /* ───────────── الأحداث والتزامن بين الصفحات ───────────── */
  var listeners = [];
  function onChange(fn) {
    listeners.push(fn);
    return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
  }
  function emit(detail) {
    listeners.forEach(function (fn) {
      try { fn(detail || {}); } catch (e) { console.error(e); }
    });
  }
  var lastSignature = null;
  function signature() {
    var cs = getComplaints();
    var ns = allNotifications();
    var us = getUsers();
    var max = 0;
    cs.forEach(function (c) {
      var t = Date.parse(c.updatedAt || c.createdAt || 0) || 0;
      if (t > max) max = t;
    });
    return [cs.length, ns.length, us.length, ns[0] ? ns[0].id : '', max].join('|');
  }
  function startWatching() {
    lastSignature = signature();
    window.addEventListener('storage', function (event) {
      if (!event.key) { lastSignature = signature(); emit({ source: 'storage' }); return; }
      var ours = Object.keys(KEY).some(function (k) { return KEY[k] === event.key; });
      if (ours) {
        lastSignature = signature();
        emit({ source: 'storage' });
      }
    });
    setInterval(function () {
      var s = signature();
      if (s !== lastSignature) {
        lastSignature = s;
        emit({ source: 'poll' });
      }
    }, 2000);
  }

  /* ───────────── الحساب والعرض ───────────── */
  function citizenUserId(complaint) {
    var account = getUsers().find(function (u) {
      return u.role === 'citizen' && (u.citizenId === complaint.citizenId || u.id === complaint.createdBy);
    });
    return account ? account.id : complaint.createdBy || null;
  }

  function citizenOf(complaint) {
    return getCitizenById(complaint.citizenId) || complaint.citizenData || null;
  }

  function statusOf(complaint) {
    if (complaint.status === 'resolved' && complaint.solutionApproval === 'pending') {
      return { label: 'بانتظار مصادقة مدير المصلحة', cls: 'b-pending' };
    }
    return STATUS[complaint.status] || { label: complaint.status || 'غير معروفة', cls: 'b-archived' };
  }

  function visibleFor(session) {
    var all = getComplaints().slice().sort(function (a, b) {
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
    if (!session) return [];
    if (session.role === 'mayor' || session.role === 'admin') return all;
    if (session.role === 'technical') {
      return all.filter(function (c) {
        return c.assignedTo === session.userId || (session.department && c.department === session.department && !c.assignedTo);
      });
    }
    if (session.role === 'citizen') {
      return all.filter(function (c) {
        return c.citizenId === session.citizenId || c.createdBy === session.userId;
      });
    }
    return [];
  }

  function canView(session, complaint) {
    if (!session || !complaint) return false;
    if (session.role === 'mayor' || session.role === 'admin') return true;
    if (session.role === 'technical') {
      return complaint.assignedTo === session.userId || (!complaint.assignedTo && session.department === complaint.department);
    }
    return complaint.citizenId === session.citizenId || complaint.createdBy === session.userId;
  }

  /* ───────────── SLA (أهداف الاستجابة/الإنجاز) ───────────── */
  var SLA_HOURS = {
    critical: { response: 2, resolution: 24 },
    urgent: { response: 24, resolution: 72 },
    normal: { response: 48, resolution: 168 }
  };
  function slaTargets(priority) { return SLA_HOURS[priority] || SLA_HOURS.normal; }
  function addHoursIso(iso, hours) {
    var base = Date.parse(iso);
    var t = Number.isFinite(base) ? base : Date.now();
    return new Date(t + hours * 3600000).toISOString();
  }
  function slaStatus(c) {
    if (!c) return null;
    var st = c.status;
    var dueAt = null, kind = null;
    if (st === 'new') { dueAt = c.slaResponseDueAt; kind = 'response'; }
    else if (st === 'in_progress') { dueAt = c.slaResolutionDueAt; kind = 'resolution'; }
    else { return { state: 'done', label: 'مكتمل', cls: 'sla-done', dueAt: null, kind: kind, remaining: 0 }; }
    // حساب احتياطي (وضع عدم الاتصال) إن لم تصل حقول SLA من الخادم
    if (!dueAt) {
      var targets = slaTargets(c.priority || 'normal');
      var created = c.createdAt || new Date().toISOString();
      dueAt = addHoursIso(created, kind === 'response' ? targets.response : targets.resolution);
    }
    var due = Date.parse(dueAt);
    if (!isFinite(due)) return null;
    var now = Date.now();
    var createdMs = Date.parse(c.createdAt) || now;
    var total = Math.max(1, due - createdMs);
    var remaining = due - now;
    var breachedFlag = (kind === 'response') ? c.slaResponseBreached : c.slaResolutionBreached;
    if (breachedFlag === true || remaining < 0) {
      return { state: 'breached', label: 'متجاوز SLA', cls: 'sla-breached', dueAt: dueAt, kind: kind, remaining: remaining };
    }
    var atrisk = remaining <= total * 0.25 || remaining <= 2 * 3600000;
    if (atrisk) {
      return { state: 'atrisk', label: 'في خطر', cls: 'sla-atrisk', dueAt: dueAt, kind: kind, remaining: remaining };
    }
    return { state: 'ok', label: 'ضمن SLA', cls: 'sla-ok', dueAt: dueAt, kind: kind, remaining: remaining };
  }
  function slaCountdownText(isoDue) {
    if (!isoDue) return '';
    var due = Date.parse(isoDue);
    var now = Date.now();
    var diff = due - now;
    var abs = Math.abs(diff);
    var days = Math.floor(abs / 86400000);
    var hours = Math.floor((abs % 86400000) / 3600000);
    var mins = Math.floor((abs % 3600000) / 60000);
    var txt = '';
    if (days > 0) txt = days + ' يوم ' + hours + ' س';
    else if (hours > 0) txt = hours + ' س ' + mins + ' د';
    else txt = mins + ' د';
    return diff >= 0 ? ('متبقي ' + txt) : ('متجاوز بـ ' + txt);
  }
  function slaBadgeHTML(c) {
    var info = slaStatus(c);
    if (!info || info.state === 'done') return '';
    var kindLabel = info.kind === 'response' ? 'الاستجابة' : 'الإنجاز';
    var icon = info.state === 'breached' ? '⚠️' : (info.state === 'atrisk' ? '⏳' : '✓');
    var cd = slaCountdownText(info.dueAt);
    return '<span class="sla-badge ' + info.cls + '" data-sla-due="' + esc(info.dueAt) + '" data-cid="' + esc(c.id) + '" title="موعد ' + esc(kindLabel) + ': ' + esc(fmtDateTime(info.dueAt)) + '">' +
      icon + ' ' + esc(info.label) + ' · <span class="sla-cd">' + esc(cd) + '</span></span>';
  }

  /* ───────────── الخدمات ───────────── */
  function nextRef() {
    var year = new Date().getFullYear();
    var max = 0;
    getComplaints().forEach(function (c) {
      var n = parseInt(String(c.referenceNo || '').split('-')[2], 10) || 0;
      if (n > max) max = n;
    });
    return 'OB-' + year + '-' + String(max + 1).padStart(5, '0');
  }

  function audit(complaintId, action, oldValue, newValue, session) {
    appendAudit({
      id: uid('log'),
      complaintId: complaintId,
      userId: session ? session.userId : null,
      userName: session ? session.fullName : 'النظام',
      action: action,
      oldValue: oldValue || null,
      newValue: newValue || null,
      timestamp: nowISO()
    });
  }

  function fail(message) { return { error: message }; }

  // حصة اليوم: طلب واحد في الإنتاج، و3 في النسخة التجريبية (تضبطها الصفحة من /api/health)
  var dailyLimit = 1;
  function setDailyLimit(n) {
    var value = Math.floor(Number(n));
    dailyLimit = value > 0 ? value : 1;
  }

  // كم طلبًا أدرج هذا الحساب اليوم؟ (اليوم بتوقيت UTC نفسه الذي يستعمله الخادم)
  function filedCountToday(session) {
    if (!session || session.role !== 'citizen') return 0;
    var today = nowISO().slice(0, 10);
    return getComplaints().filter(function (c) {
      if (String(c.createdAt || '').slice(0, 10) !== today) return false;
      return c.citizenId === session.citizenId || c.createdBy === session.userId;
    }).length;
  }

  // هل بلغ هذا الحساب حصة اليوم؟
  function filedToday(session) {
    return filedCountToday(session) >= dailyLimit;
  }

  var Service = {
    /* — تسجيل رئيس حي جديد (حي واحد لكل حساب) — */
    registerCitizen: function (input) {
      var fullName = String(input.fullName || '').trim();
      var username = String(input.username || '').trim().toLowerCase();
      var phone = normalizePhone(input.phone);
      var email = String(input.email || '').trim();
      var password = String(input.password || '');
      var address = String(input.address || '').trim();
      var photo = input.photo || null;

      if (fullName.length < 3) return fail('الاسم الكامل مطلوب (3 أحرف على الأقل)');
      if (!/^[a-z0-9._-]{3,30}$/.test(username)) return fail('اسم المستخدم: أحرف لاتينية أو أرقام فقط (3 إلى 30)');
      if (!isValidPhone(phone)) return fail('رقم الهاتف غير صحيح — يجب أن يكون رقمًا جزائريًا مثل 0550112233');
      if (!isValidEmail(email)) return fail('البريد الإلكتروني غير صحيح — مثال: nom@example.com');
      if (password.length < 6) return fail('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
      if (!address) return fail('يرجى اختيار الحي');
      // كل حي له رئيس واحد: التسجيل هنا مخصّص لرؤساء الأحياء لا لأي مواطن
      if (getCitizens().some(function (c) { return String(c.address || '').trim() === address; })) {
        return fail('هذا الحي له رئيس مسجّل مسبقًا — لكل حي رئيس واحد فقط');
      }
      if (getUserByUsername(username)) return fail('اسم المستخدم مستعمل مسبقًا');
      if (getUsers().some(function (u) { return u.username === username; })) return fail('اسم المستخدم مستعمل مسبقًا');
      if (getCitizens().some(function (c) { return normalizePhone(c.phone) === phone; }) ||
          getUsers().some(function (u) { return normalizePhone(u.phone) === phone; })) return fail('رقم الهاتف مسجّل مسبقًا');
      if (getCitizens().some(function (c) { return String(c.email || '').trim().toLowerCase() === email.toLowerCase(); }) ||
          getUsers().some(function (u) { return String(u.email || '').trim().toLowerCase() === email.toLowerCase(); })) return fail('البريد الإلكتروني مسجّل مسبقًا — لا يمكن إنشاء حساب ثانٍ به');
      if (getCitizens().some(function (c) { return normalizeName(c.fullName) === normalizeName(fullName); }) ||
          getUsers().some(function (u) { return u.role === 'citizen' && normalizeName(u.fullName) === normalizeName(fullName); })) return fail('هذا الاسم الكامل مسجّل مسبقًا — لا يُسمح بتسجيل الاسم نفسه مرتين');

      var citizen = {
        id: uid('cit'),
        fullName: fullName,
        photo: photo,
        phone: phone,
        email: email,
        address: address,
        createdAt: nowISO()
      };
      var user = {
        id: uid('u'),
        username: username,
        passwordHash: hashPass(password),
        fullName: fullName,
        photo: photo,
        role: 'citizen',
        citizenId: citizen.id,
        isActive: true,
        lastLogin: nowISO(),
        createdAt: nowISO()
      };
      saveCitizen(citizen);
      saveUser(user);
      notifyRole('mayor', 'رئيس حي جديد سجّل في المنصة: ' + fullName + ' — ' + address, null);
      emit();
      return { ok: true, session: sessionFor(user) };
    },

    /* — تسجيل الدخول — */
    login: function (portal, username, password) {
      var user = getUserByUsername(username);
      if (!user) return fail('اسم المستخدم أو كلمة المرور غير صحيحة');
      if (user.passwordHash !== hashPass(String(password || ''))) {
        return fail('اسم المستخدم أو كلمة المرور غير صحيحة');
      }
      if (user.isActive === false) return fail('هذا الحساب معطّل — راجعوا مدير النظام');
      var allowed = PORTAL_ROLES[portal] || PORTAL_ROLES.staff;
      if (allowed.indexOf(user.role) === -1) {
        return fail(portal === 'citizen' && user.role !== 'citizen' ? 'هذا الحساب ليس حساب رئيس حي' : PORTAL_HINTS[portal] || PORTAL_HINTS.staff);
      }
      user.lastLogin = nowISO();
      saveUser(user);
      return { ok: true, session: sessionFor(user) };
    },

    getSession: getSession,
    setSession: setSession,
    filedToday: filedToday,
    filedCountToday: filedCountToday,
    dailyLimit: function () { return dailyLimit; },
    setDailyLimit: setDailyLimit,

    /* — إنشاء طلب — */
    createComplaint: function (session, input) {
      if (!session || session.role !== 'citizen') return fail('يجب تسجيل الدخول بحساب رئيس الحي');
      // مشكلة واحدة فقط كل يوم لكل رئيس حي
      if (filedToday(session)) {
        return fail(dailyLimit > 1
          ? 'بلغت حصة اليوم (' + dailyLimit + ' طلبات) — حاول مجددًا غدًا'
          : 'يمكنك إدراج مشكلة واحدة فقط كل يوم — حاول مجددًا غدًا');
      }
      var type = input.type;
      if (!TYPES[type]) return fail('يرجى اختيار نوع المشكلة');
      var description = String(input.description || '').trim();
      if (description.length < 15) return fail('يرجى وصف المشكلة بدقة (15 حرفًا على الأقل)');
      var location = String(input.location || '').trim();
      if (!location) return fail('يرجى تحديد الموقع (الحي أو العنوان)');
      var gps = input.gps ? normalizeGPS(input.gps.latitude, input.gps.longitude) : null;
      if (!gps) return fail('يرجى تحديد الموقع الجغرافي: اضغط «تحديد موقعي» أو أدخل الإحداثيات');
      if (!input.attachments || !input.attachments.length) return fail('يرجى إرفاق صورة توضيحية للمشكلة');

      var citizen = getCitizenById(session.citizenId) || {};
      var complaint = {
        id: uid('c'),
        referenceNo: nextRef(),
        status: 'new',
        priority: PRIORITY[input.priority] ? input.priority : 'normal',
        type: type,
        subType: '',
        description: description,
        location: location,
        citizenId: session.citizenId,
        citizenData: {
          fullName: citizen.fullName || session.fullName,
          phone: citizen.phone || '',
          email: citizen.email || '',
          address: citizen.address || location
        },
        gps: gps,
        assignedTo: null,
        // المصلحة تُحدَّد من نوع المشكلة حتى تظهر في لوحة المصلحة المعنية
        // (يبقى التعيين إلى رئيس المصلحة من صلاحية مدير المصلحة)
        department: TYPE_DEPARTMENT[type] || 'أخرى',
        attachments: input.attachments.slice(0, 3),
        comments: [],
        createdAt: nowISO(),
        updatedAt: nowISO(),
        resolvedAt: null,
        createdBy: session.userId,
        rejectedReason: null,
        resolutionPhoto: null,
        solutionApproval: null,
        solution: null,
        redoReason: null,
        redoCount: 0
      };
      saveComplaint(complaint);
      audit(complaint.id, 'created', null, complaint.referenceNo, session);
      notifyRole('mayor', 'طلب جديد ' + complaint.referenceNo + ' (' + TYPES[type] + ') وصل إلى لوحة مدير المصلحة', complaint.id);
      emit();
      return { ok: true, complaint: complaint };
    },

    /* — قبول الطلب وتوجيهه إلى المصلحة وتعيين رئيسها — */
    acceptAndRoute: function (session, id, department, headId) {
      if (!session || (session.role !== 'mayor' && session.role !== 'admin')) return fail('مدير المصلحة فقط يمكنه قبول الطلب وتوجيهه');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.status !== 'new') return fail('هذا الطلب تمت معالجته مسبقًا');
      if (DEPARTMENTS.indexOf(department) === -1) return fail('يرجى اختيار المصلحة');
      var head = getUserById(headId);
      if (!head || head.role !== 'technical') return fail('يرجى تعيين رئيس مصلحة');
      if (head.isActive === false) return fail('الحساب المختار معطّل، اختر رئيس مصلحة نشطًا');

      complaint.status = 'in_progress';
      complaint.department = department;
      complaint.assignedTo = head.id;
      complaint.assignedToName = head.fullName;
      complaint.acceptedAt = nowISO();
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'assigned', null, department + ' — ' + head.fullName, session);
      notify(head.id, 'تم توجيه الطلب ' + complaint.referenceNo + ' إليك من طرف مدير المصلحة (' + department + ')', id);
      var cid = citizenUserId(complaint);
      notify(cid, 'تم قبول طلبك ' + complaint.referenceNo + ' وتوجيهه إلى مصلحة ' + department, id);
      emit();
      return { ok: true };
    },

    /* — رفض الطلب — */
    reject: function (session, id, reason) {
      if (!session || (session.role !== 'mayor' && session.role !== 'admin')) return fail('مدير المصلحة فقط يمكنه رفض الطلب');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.status === 'resolved' || complaint.status === 'archived') return fail('لا يمكن رفض طلب تم حلّه');
      reason = String(reason || '').trim();
      if (reason.length < 5) return fail('يرجى كتابة سبب الرفض (5 أحرف على الأقل)');

      complaint.status = 'rejected';
      complaint.rejectedReason = reason;
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'rejected', null, reason, session);
      var cid = citizenUserId(complaint);
      notify(cid, 'تم رفض طلبك ' + complaint.referenceNo + ' — السبب: ' + reason, id);
      if (complaint.assignedTo) {
        notify(complaint.assignedTo, 'تم رفض الطلب ' + complaint.referenceNo + ' من طرف مدير المصلحة', id);
      }
      emit();
      return { ok: true };
    },

    /* — إنجاز الطلب من طرف رئيس المصلحة — */
    submitSolution: function (session, id, note, photo) {
      if (!session || session.role !== 'technical') return fail('رئيس المصلحة فقط يمكنه إنجاز الطلب');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.assignedTo !== session.userId) return fail('هذا الطلب غير موجّه إليك');
      if (complaint.status !== 'in_progress') return fail('لا يمكن إنجاز طلب في حالته الحالية');
      if (!photo) return fail('يرجى إرفاق صورة حل المشكلة');
      note = String(note || '').trim();
      if (note.length < 5) return fail('يرجى كتابة وصف الحل (5 أحرف على الأقل)');

      var at = nowISO();
      complaint.solution = {
        photo: photo,
        note: note,
        by: session.userId,
        byName: session.fullName,
        at: at
      };
      complaint.resolutionPhoto = photo;
      complaint.solutionApproval = 'pending';
      complaint.status = 'resolved';
      complaint.resolvedAt = at;
      complaint.redoReason = null;
      complaint.updatedAt = at;
      saveComplaint(complaint);
      audit(id, 'status_changed', 'قيد المعالجة', 'تم الحل — بانتظار المصادقة', session);
      notifyRole('mayor', 'أنجز رئيس مصلحة ' + (complaint.department || '') + ' الطلب ' + complaint.referenceNo + ' — بانتظار مصادقتك', id);
      var cid = citizenUserId(complaint);
      notify(cid, 'قدّم رئيس المصلحة حلًا لطلبك ' + complaint.referenceNo + '، وهو الآن بانتظار مصادقة مدير المصلحة', id);
      emit();
      return { ok: true };
    },

    /* — مصادقة مدير المصلحة على الحل — */
    approveSolution: function (session, id) {
      if (!session || (session.role !== 'mayor' && session.role !== 'admin')) return fail('مدير المصلحة فقط يمكنه المصادقة');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.status !== 'resolved' || complaint.solutionApproval !== 'pending') {
        return fail('لا يوجد حل بانتظار المصادقة');
      }
      complaint.solutionApproval = 'approved';
      complaint.approvedAt = nowISO();
      complaint.resolutionPhoto = complaint.solution ? complaint.solution.photo : complaint.resolutionPhoto;
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'status_changed', 'بانتظار المصادقة', 'تم الحل — معتمد', session);
      if (complaint.assignedTo) {
        notify(complaint.assignedTo, 'تمت المصادقة على حلك للطلب ' + complaint.referenceNo + ' — شكرًا لك', id);
      }
      var cid = citizenUserId(complaint);
      notify(cid, 'تم حل مشكلتك ' + complaint.referenceNo + ' واعتماد الحل. شكرًا لمساهمتك في تحسين الحي', id);
      emit();
      return { ok: true };
    },

    /* — إعادة الطلب للمصلحة — */
    requestRedo: function (session, id, reason) {
      if (!session || (session.role !== 'mayor' && session.role !== 'admin')) return fail('مدير المصلحة فقط يمكنه إعادة الطلب');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.status !== 'resolved' || complaint.solutionApproval !== 'pending') {
        return fail('لا يوجد حل بانتظار المراجعة');
      }
      reason = String(reason || '').trim();
      if (reason.length < 5) return fail('يرجى كتابة سبب إعادة الطلب (5 أحرف على الأقل)');

      complaint.previousSolutions = complaint.previousSolutions || [];
      if (complaint.solution) complaint.previousSolutions.push(complaint.solution);
      complaint.solution = null;
      complaint.resolutionPhoto = null;
      complaint.solutionApproval = 'redo';
      complaint.redoReason = reason;
      complaint.redoCount = (complaint.redoCount || 0) + 1;
      complaint.status = 'in_progress';
      complaint.resolvedAt = null;
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'status_changed', 'بانتظار المصادقة', 'إعادة المعالجة — ' + reason, session);
      if (complaint.assignedTo) {
        notify(complaint.assignedTo, 'أعاد مدير المصلحة الطلب ' + complaint.referenceNo + ' إليك — السبب: ' + reason, id);
      }
      var cid = citizenUserId(complaint);
      notify(cid, 'أعاد مدير المصلحة طلبك ' + complaint.referenceNo + ' لاستكمال المعالجة', id);
      emit();
      return { ok: true };
    },

    /* — أرشفة طلب محلول — */
    archive: function (session, id) {
      if (!session || (session.role !== 'mayor' && session.role !== 'admin')) return fail('غير مصرّح');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (complaint.status !== 'resolved') return fail('يمكن أرشفة الطلبات المحلولة فقط');
      complaint.status = 'archived';
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'archived', 'محلولة', 'مؤرشفة', session);
      emit();
      return { ok: true };
    },

    /* — الرسائل على الطلب — */
    addComment: function (session, id, text, internal) {
      if (!session) return fail('يجب تسجيل الدخول');
      var complaint = getComplaint(id);
      if (!complaint) return fail('الطلب غير موجود');
      if (!canView(session, complaint)) return fail('غير مصرّح لك بهذا الطلب');
      // رئيس المصلحة يرى طلبات مصلحته الجديدة لكن يعلّق فقط على ما وُجِّه إليه
      if (session.role === 'technical' && complaint.assignedTo !== session.userId) {
        return fail('هذا الطلب لم يُوجَّه إليك بعد من طرف مدير المصلحة');
      }
      text = String(text || '').trim();
      if (!text) return fail('اكتب نص الرسالة أولًا');
      if (internal && session.role === 'citizen') return fail('رئيس الحي لا يمكنه كتابة ملاحظات داخلية');

      complaint.comments = complaint.comments || [];
      complaint.comments.push({
        id: uid('msg'),
        complaintId: id,
        userId: session.userId,
        userName: session.fullName,
        text: text,
        isInternal: !!internal,
        createdAt: nowISO()
      });
      complaint.updatedAt = nowISO();
      saveComplaint(complaint);
      audit(id, 'commented', null, text.slice(0, 40), session);

      var cid = citizenUserId(complaint);
      if (session.role === 'citizen') {
        notifyRole('mayor', 'رسالة جديدة من المواطن على الطلب ' + complaint.referenceNo, id);
        if (complaint.assignedTo) notify(complaint.assignedTo, 'رسالة جديدة من المواطن على الطلب ' + complaint.referenceNo, id);
      } else {
        if (session.role === 'technical') notifyRole('mayor', 'ملاحظة من رئيس المصلحة على الطلب ' + complaint.referenceNo, id);
        if (session.role === 'mayor' && complaint.assignedTo) {
          notify(complaint.assignedTo, 'ملاحظة من مدير المصلحة على الطلب ' + complaint.referenceNo, id);
        }
        if (!internal) notify(cid, 'ردّ جديد من المصلحة على طلبك ' + complaint.referenceNo, id);
      }
      emit();
      return { ok: true };
    },

    visibleFor: visibleFor,
    canView: canView,
    statusOf: statusOf,
    citizenOf: citizenOf,
    citizenUserId: citizenUserId,
    nextRef: nextRef,

    /* — قراءات — */
    getUsers: getUsers,
    getUserById: getUserById,
    getUserByUsername: getUserByUsername,
    getCitizens: getCitizens,
    getCitizenById: getCitizenById,
    getComplaints: getComplaints,
    getComplaint: getComplaint,
    saveComplaint: saveComplaint,
    getAuditLog: getAuditLog,
    notificationsFor: notificationsFor,
    unreadCount: unreadCount,
    markAllRead: markAllRead,
    markRead: markRead,
    headsForDepartment: function (department) {
      // تُعرض مصلحة الطلب أولًا ثم بقية رؤساء المصالح كخيار بديل،
      // لأن بعض المصالح (التعليم، الصحة…) قد لا يكون لها حساب بعد فيتعطّل التوجيه
      return getUsers().filter(function (u) {
        return u.role === 'technical' && u.isActive !== false;
      }).sort(function (a, b) {
        return (a.department === department ? 0 : 1) - (b.department === department ? 0 : 1);
      });
    },
    departmentOfType: function (type) { return TYPE_DEPARTMENT[type] || 'أخرى'; }
  };

  function sessionFor(user) {
    return {
      userId: user.id,
      fullName: user.fullName,
      role: user.role,
      username: user.username,
      department: user.department || null,
      citizenId: user.citizenId || null,
      loginAt: nowISO()
    };
  }

  /* ───────────── أدوات الواجهة ───────────── */
  function toast(message, type) {
    var container = document.getElementById('toasts');
    if (!container) { alert(message); return; }
    var el = document.createElement('div');
    el.className = 'toast ' + (type || 'success');
    var icon = type === 'error' ? '⛔' : type === 'warning' ? '⚠️' : '✅';
    el.innerHTML = '<span>' + icon + '</span><span>' + esc(message) + '</span>';
    container.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 250);
    }, 3800);
  }

  function modal(title, bodyHTML, footHTML) {
    var root = document.getElementById('modal-root');
    if (!root) return function () {};
    root.innerHTML =
      '<div class="modal-backdrop" id="mb"><div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>' + esc(title) + '</h3>' +
      '<button class="icon-btn" id="modal-close" aria-label="إغلاق">✕</button></div>' +
      '<div class="modal-body" id="modal-body">' + bodyHTML + '</div>' +
      (footHTML ? '<div class="modal-foot" id="modal-foot">' + footHTML + '</div>' : '') +
      '</div></div>';
    function close() { root.innerHTML = ''; }
    document.getElementById('modal-close').onclick = close;
    document.getElementById('mb').addEventListener('mousedown', function (e) {
      if (e.target.id === 'mb') close();
    });
    document.addEventListener('keydown', function handler(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', handler); }
    });
    return close;
  }

  // خريطة تفاعلية للطلب: سحب وتكبير مثل خرائط Google، دبّوس على الموقع،
  // وأزرار للاتجاهات وفتح الموقع في تطبيق الخرائط.
  function mapHTML(gps) {
    if (!gps) return '';
    var lat = Number(gps.latitude), lng = Number(gps.longitude);
    if (!isFinite(lat) || !isFinite(lng)) return '';
    var q = lat.toFixed(6) + ',' + lng.toFixed(6);
    var embed = 'https://maps.google.com/maps?q=' + q + '&z=16&hl=ar&t=m&output=embed';
    var open = 'https://www.google.com/maps/search/?api=1&query=' + q;
    var dir = 'https://www.google.com/maps/dir/?api=1&destination=' + q;
    return '<div class="gps-map">' +
      '<iframe src="' + embed + '" title="خريطة موقع المشكلة" loading="lazy" ' +
        'referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe>' +
      '<div class="gps-bar">' +
        '<span class="gps-coords" dir="ltr">📍 ' + q + '</span>' +
        '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="' + open + '">فتح الخريطة ↗</a>' +
        '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="' + dir + '">الاتجاهات ↗</a>' +
      '</div>' +
    '</div>';
  }

  // تعليم قاعدة البيانات كمُهيّأة حتى لا يمسح index.html بيانات البوابات
  if (!localStorage.getItem('app_setting_databaseVersion')) {
    write('app_setting_databaseVersion', JSON.stringify('clean-database-v3'));
  }

  window.Portal = {
    KEY: KEY,
    DISTRICTS: DISTRICTS,
    loadDistricts: loadDistricts,
    TYPES: TYPES,
    DEPARTMENTS: DEPARTMENTS,
    STATUS: STATUS,
    PRIORITY: PRIORITY,
    ROLE_LABEL: ROLE_LABEL,
    Service: Service,
    onChange: onChange,
    emit: emit,
    startWatching: startWatching,
    getSession: getSession,
    setSession: setSession,
    compressImage: compressImage,
    getGPS: getGPS,
    normalizeGPS: normalizeGPS,
    normalizePhone: normalizePhone,
    isValidPhone: isValidPhone,
    isValidEmail: isValidEmail,
    hashPass: hashPass,
    esc: esc,
    uid: uid,
    fmtDate: fmtDate,
    fmtDateTime: fmtDateTime,
    fmtNum: fmtNum,
    SLA_HOURS: SLA_HOURS,
    slaTargets: slaTargets,
    addHoursIso: addHoursIso,
    slaStatus: slaStatus,
    slaCountdown: slaCountdownText,
    slaBadgeHTML: slaBadgeHTML,
    statusOf: statusOf,
    mapHTML: mapHTML,
    toast: toast,
    modal: modal
  };
})(window);
