#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   خادم منصة الشكاوى — يخدم الصفحات ويحفظ الطلبات والإشعارات
   في ملف مشترك حتى تصل من صفحة إلى صفحة ومن جهاز إلى جهاز.
   بدون أي تبعيات خارجية: node server.js
   ═══════════════════════════════════════════════════════════════ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// أسماء الأحياء الافتراضية وقواعد تعديلها مصدرها الـWorker نفسه (workers/api.js)
// فلا تتكرر هنا؛ القائمة المعدَّلة تبقى محفوظة في data/db.json
const { DEFAULT_DISTRICTS, MAX_COMPLAINTS_PER_YEAR: MAX_COMPLAINTS_PER_YEAR_DEFAULT, complaintYearOf, cleanDistricts, planDistrictChanges, districtRenameFor } = require('./workers/api.js');

const ROOT = __dirname;

// قراءة المتغيرات من ملف .env المحلي (مستبعد من Git) دون تجاوز المتغيرات الموجودة في البيئة
function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (error) { return; }
  text.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) return;
    const key = match[1];
    let value = match[2].trim();
    const quoted = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, '').trim();
    if (process.env[key] === undefined) process.env[key] = value;
  });
}
loadDotEnv(path.join(ROOT, '.env'));

const REQUESTED_PORT = Number(process.env.PORT);
const PORT = Number.isInteger(REQUESTED_PORT) && REQUESTED_PORT > 0 ? REQUESTED_PORT : 8080;
const DEFAULT_HOST = '127.0.0.1';
const requestedHost = String(process.env.HOST || '').trim();
const productionLocal = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
if (productionLocal && requestedHost && requestedHost !== DEFAULT_HOST) {
  throw new Error('Production local server must listen only on 127.0.0.1');
}
const HOST = productionLocal ? DEFAULT_HOST : (requestedHost || DEFAULT_HOST);
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const MAX_BODY = 30 * 1024 * 1024;
// الحصة السنوية للطلبات (نفس سقف السحابة وتجديده): تُحتسب طلبات السنة الحالية فقط
const MAX_COMPLAINTS_PER_YEAR = Math.max(1, Math.floor(Number(process.env.MAX_COMPLAINTS_PER_YEAR) || MAX_COMPLAINTS_PER_YEAR_DEFAULT));
function currentComplaintYear() { return new Date().getUTCFullYear(); }
function complaintsForYear(year) {
  return db.collections.complaints.filter((record) => complaintYearOf(record) === year).length;
}

const COLLECTIONS = ['complaints', 'citizens', 'users', 'audit', 'notifications'];

/* ───────────── جسر المزامنة مع السحابة ─────────────
   يجعل data/db.json نسخة متزامنة مع قاعدة D1 السحابية:
   يسحب كل ما هو أحدث من السحابة ويرفع كل ما هو أحدث محليًا.
   تعطيله: CLOUD_SYNC=0   |   تغيير الهدف: CLOUD_BASE=... */
const CLOUD_BASE = (process.env.CLOUD_BASE || 'https://site-skeo79.freebuff.site').replace(/\/+$/, '');
const CLOUD_ENABLED = process.env.CLOUD_SYNC !== '0';
const CLOUD_USER = process.env.SAWT_USER || 'admin';
const CLOUD_PASS = process.env.SAWT_PASS || '123456';
// كل دورة تستدعي الخادم مرة على الأقل، والفاصل القديم (5 ثوانٍ) كان يستهلك حصة
// الطلبات وحده. الأساس 90 ثانية، ويتباعد أكثر ما دام لا جديد (حتى 10 دقائق).
const CLOUD_INTERVAL = Math.min(300000, Math.max(60000, Number(process.env.CLOUD_INTERVAL) || 90000));
const CLOUD_MAX_INTERVAL = Math.max(CLOUD_INTERVAL, Number(process.env.CLOUD_MAX_INTERVAL) || 600000);
// فحص أسماء الأحياء طلب مستقل: يُعاد فقط عند تغيّر محلي أو كل عشر دقائق
const CLOUD_DISTRICTS_MS = 10 * 60 * 1000;
const CLOUD_CHUNK = 10;
const cloud = {
  linked: false,
  cookie: null,
  rev: 0,
  // آخر قائمة أحياء معروفة على السحابة: أساس تحديد أي طرف تغيّر
  districts: null,
  snapshot: null,
  lastSyncAt: null,
  lastError: null,
  loggedError: null,
  busy: false,
  delay: CLOUD_INTERVAL,       // الفاصل الحالي (يتباعد مع سكون البيانات)
  timer: null,
  localDirty: false,           // تغيّر محلي لم يُرفع بعد
  applying: false,             // حفظ ناتج عن السحب من السحابة لا يُعدّ تغيّرًا محليًا
  districtsCheckedAt: 0
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

const BLOCKED = ['/data/', '/node_modules/', '/.git/', '/.freebuff/', '/.cloud-attachments/'];
const BLOCKED_FILES = ['/server.js', '/package-lock.json'];

/* ───────────── قاعدة البيانات ───────────── */
fs.mkdirSync(DATA_DIR, { recursive: true });

let db = {
  rev: 1,
  updatedAt: new Date().toISOString(),
  collections: {}
};
COLLECTIONS.forEach((name) => { db.collections[name] = []; });

try {
  const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  if (parsed && parsed.collections) {
    db = parsed;
    COLLECTIONS.forEach((name) => {
      if (!Array.isArray(db.collections[name])) db.collections[name] = [];
    });
    if (!db.rev) db.rev = 1;
  }
} catch (e) { /* أول تشغيل: قاعدة فارغة */ }

if (!Array.isArray(db.districts) || !db.districts.length) {
  db.districts = DEFAULT_DISTRICTS.slice();
}

// حجوزات اليوم: فحص + حجز + حفظ متزامنة داخل العملية، فلا يتسلل طلب ثانٍ
// بين قراءة القاعدة وكتابتها. الحجز المرتبط بطلب حُذف يُحرَّر عند المحاولة التالية.
if (!db.dailyClaims || typeof db.dailyClaims !== 'object' || Array.isArray(db.dailyClaims)) {
  db.dailyClaims = {};
}
// الحجز صالح ليومه فقط: يُحذف كل حجز ليس ليوم الحجز الحالي (يوم سابق أو يوم
// شاذّ) حتى لا تتراكم مفاتيح dailyClaims في data/db.json بلا حدّ.
function pruneDailyClaims(day) {
  const prefix = String(day) + '|';
  Object.keys(db.dailyClaims).forEach((key) => {
    if (!key.startsWith(prefix)) delete db.dailyClaims[key];
  });
}
// ownerKey = معرّف الحي إن وُجد وإلا معرّف الحساب، فالحجز لكل حي لا لكل جلسة
function claimDailySlot(day, ownerKey, complaintId) {
  const key = day + '|' + String(ownerKey);
  const current = db.dailyClaims[key];
  if (current) {
    const alive = current.complaintId && db.collections.complaints.some((record) => {
      return record && String(record.id) === String(current.complaintId);
    });
    if (alive) return false;
    delete db.dailyClaims[key];
  }
  // التقليم هنا فقط: لا نعدّل الحالة المحلية في مسار يردّ دون حفظ
  pruneDailyClaims(day);
  db.dailyClaims[key] = { complaintId: String(complaintId), at: new Date().toISOString() };
  return true;
}

function saveDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
  // تغيير محلي حقيقي: يُرفع في دورة قريبة بدل انتظار الفاصل المتباعد
  if (!cloud.applying) {
    cloud.localDirty = true;
    scheduleCloudSoon();
  }
}

function stamp(record) {
  if (!record) return 0;
  const raw = record.updatedAt || record.createdAt || record.timestamp || record.at || 0;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

// يعيد true إذا تغيّر شيء، ويجمع معرّفات السجلات المحفوظة في applied
// حتى يعرف العميل ما وصل فعلًا (نفس عقد /api/push في السحابة)
function upsert(name, incoming, applied) {
  if (!Array.isArray(incoming) || !incoming.length) return false;
  const list = db.collections[name];
  const index = new Map();
  list.forEach((record, i) => { if (record && record.id) index.set(String(record.id), i); });
  let changed = false;
  incoming.forEach((record) => {
    if (!record || !record.id) return;
    const key = String(record.id);
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, list.length);
      list.push(record);
      changed = true;
      if (applied) applied.push({ collection: name, id: key });
      return;
    }
    if (stamp(record) >= stamp(list[at])) {
      if (JSON.stringify(list[at]) !== JSON.stringify(record)) {
        changed = true;
        if (applied) applied.push({ collection: name, id: key });
      }
      list[at] = record;
    }
  });
  return changed;
}

/* ───────────── جسر المزامنة مع السحابة ───────────── */
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ':' + stable(value[key]);
    }).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

// محتوى السجل لأغراض المقارنة: updatedAt يتغيّر مع كل حفظ أو مزامنة حتى لو كانت
// البيانات نفسها، فلا يُحتسب اختلافًا (وإلا أُعيد رفع سجلات مطابقة بعد كل إعادة اتصال)
function comparable(name, record) {
  if (!record) return '';
  const copy = Object.assign({}, record);
  if (name === 'users') delete copy.passwordHash;
  delete copy.updatedAt;
  return stable(copy);
}

function mergeCloudRecord(name, remote, local) {
  const next = Object.assign({}, remote);
  // السحابة لا ترسل كلمة المرور المشفّرة أبدًا: نحافظ على النسخة المحلية
  if (name === 'users' && !next.passwordHash && local && local.passwordHash) {
    next.passwordHash = local.passwordHash;
  }
  return next;
}

function applyCloudState(collections) {
  let changed = false;
  if (!cloud.snapshot) cloud.snapshot = {};
  COLLECTIONS.forEach((name) => {
    const incoming = Array.isArray(collections[name]) ? collections[name] : [];
    const list = db.collections[name];
    const index = new Map(list.map((record, i) => [String(record.id), i]));
    incoming.forEach((remote) => {
      if (!remote || !remote.id) return;
      const key = String(remote.id);
      const at = index.get(key);
      if (at === undefined) {
        list.push(mergeCloudRecord(name, remote, null));
        index.set(key, list.length - 1);
        changed = true;
        return;
      }
      const local = list[at];
      // السحابة هي المرجع عند التعادل
      if (stamp(remote) >= stamp(local)) {
        const next = mergeCloudRecord(name, remote, local);
        if (comparable(name, next) !== comparable(name, local)) {
          list[at] = next;
          changed = true;
        }
      }
    });
    cloud.snapshot[name] = new Map(incoming.map((record) => [String(record.id), record]));
  });
  return changed;
}

function pendingForCloud() {
  const pending = {};
  let total = 0;
  COLLECTIONS.forEach((name) => {
    const snapshot = (cloud.snapshot && cloud.snapshot[name]) || new Map();
    const list = db.collections[name].filter((record) => {
      if (!record || !record.id) return false;
      const remote = snapshot.get(String(record.id));
      if (!remote) return true;
      return stamp(record) > stamp(remote) && comparable(name, record) !== comparable(name, remote);
    });
    if (list.length) {
      pending[name] = list;
      total += list.length;
    }
  });
  return total ? pending : null;
}

function rememberCloud(payload) {
  if (!cloud.snapshot) cloud.snapshot = {};
  Object.keys(payload).forEach((name) => {
    if (!cloud.snapshot[name]) cloud.snapshot[name] = new Map();
    payload[name].forEach((record) => cloud.snapshot[name].set(String(record.id), record));
  });
}

async function cloudLogin() {
  const response = await fetch(CLOUD_BASE + '/api/login', {
    method: 'POST',
    // ترويسة الجسر: تسجيل الدخول هنا لا يحدّث lastLogin، فلا يرتفع rev عند كل إعادة تشغيل
    headers: { 'Content-Type': 'application/json', 'X-Sync-Bridge': '1' },
    body: JSON.stringify({ username: CLOUD_USER, password: CLOUD_PASS, portal: 'staff' })
  });
  if (!response.ok) throw new Error('تسجيل الدخول للسحابة فشل (HTTP ' + response.status + ')');
  const raw = response.headers.get('set-cookie') || '';
  const pair = raw.split(';')[0];
  if (!pair) throw new Error('لم يصل كوكي جلسة السحابة');
  cloud.cookie = pair;
}

async function cloudApi(path, options) {
  const opts = Object.assign({}, options || {});
  opts.headers = Object.assign({}, opts.headers || {}, { Cookie: cloud.cookie || '' });
  const response = await fetch(CLOUD_BASE + path, opts);
  if (response.status === 401) {
    cloud.cookie = null;
    throw new Error('انتهت جلسة السحابة');
  }
  return response;
}

async function readCloudDistricts() {
  const response = await cloudApi('/api/districts');
  // نسخ سحابية أقدم لا تعرف مسار الأحياء: تبقى القائمة المحلية كما هي
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('قراءة أسماء الأحياء من السحابة فشلت (HTTP ' + response.status + ')');
  const payload = await response.json();
  return cleanDistricts(payload && payload.districts);
}

function adoptCloudDistricts(list) {
  if (JSON.stringify(cleanDistricts(db.districts) || DEFAULT_DISTRICTS) === JSON.stringify(list)) return false;
  db.districts = list.slice();
  db.rev += 1;
  db.updatedAt = new Date().toISOString();
  // اعتماد نسخة السحابة ليس تغييرًا محليًا يحتاج رفعًا
  cloud.applying = true;
  try { saveDb(); } finally { cloud.applying = false; }
  return true;
}

// يرفع الفرق بين قائمة معروفة وقائمة محلية جديدة إلى السحابة في طلب واحد
async function pushDistricts(base, next) {
  if (base.length !== next.length) return false;
  const changes = next.map((name, i) => (base[i] !== name ? { from: base[i], to: name } : null)).filter(Boolean);
  if (!changes.length) return false;
  const response = await cloudApi('/api/districts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ changes: changes })
  });
  // نسخة سحابية أقدم لا تعرف المسار: يبقى التعديل محليًا ولا تُفشل بقية المزامنة
  if (response.status === 404 || response.status === 405) {
    if (!cloud.loggedDistrictsUnsupported) {
      cloud.loggedDistrictsUnsupported = true;
      console.log('⚠️  نسخة السحابة لا تدعم تعديل أسماء الأحياء — تبقى القائمة محلية');
    }
    return false;
  }
  if (!response.ok) throw new Error('رفع أسماء الأحياء للسحابة فشل (HTTP ' + response.status + ')');
  const result = await response.json();
  cloud.loggedDistrictsUnsupported = false;
  cloud.districts = cleanDistricts(result && result.districts) || next.slice();
  if (result && result.rev) cloud.rev = result.rev;
  console.log('☁️  رُفعت أسماء الأحياء إلى السحابة (' + changes.length + ' تعديل)');
  return true;
}

// الأحياء ليست ضمن السجلات، فتُزامن هنا: النسخة السحابية مرجع عند التعارض،
// وتعديل يُجرى محليًا يُرفع إذا لم تكن السحابة قد تغيّرت
async function syncDistricts() {
  const local = cleanDistricts(db.districts) || DEFAULT_DISTRICTS.slice();
  const known = cloud.districts;
  // لا تعديل محلي وفحص حديث: لا داعي لطلب الأحياء في كل دورة
  if (known && Date.now() - cloud.districtsCheckedAt < CLOUD_DISTRICTS_MS &&
      JSON.stringify(local) === JSON.stringify(known)) {
    return;
  }
  const remote = await readCloudDistricts();
  cloud.districtsCheckedAt = Date.now();
  if (!remote) return;
  cloud.districts = remote;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (same(local, remote)) return;

  const remoteMoved = !!known && !same(remote, known);
  // بلا ربط سابق: القائمة المحلية تعدّ معدّلة فقط إذا خرجت عن الافتراضية
  const localMoved = known ? !same(local, known) : !same(local, DEFAULT_DISTRICTS);
  if (remoteMoved || !localMoved || (!known && !same(remote, DEFAULT_DISTRICTS))) {
    if (adoptCloudDistricts(remote)) {
      console.log(remoteMoved
        ? '☁️  اعتُمدت أسماء الأحياء من السحابة'
        : '⚠️  تعارض في أسماء الأحياء — اعتُمدت نسخة السحابة');
    }
    return;
  }
  await pushDistricts(known || DEFAULT_DISTRICTS, local);
}

async function pullFromCloud() {
  const response = await cloudApi('/api/state?since=' + cloud.rev);
  if (!response.ok) throw new Error('قراءة حالة السحابة فشلت (HTTP ' + response.status + ')');
  const payload = await response.json();
  cloud.rev = payload.rev || cloud.rev;
  if (payload.changed && payload.collections) {
    cloud.applying = true;
    try {
      if (applyCloudState(payload.collections)) {
        db.rev += 1;
        db.updatedAt = new Date().toISOString();
        saveDb();
        return true;
      }
    } finally {
      cloud.applying = false;
    }
  }
  return false;
}

async function pushToCloud(pending) {
  let pushed = 0;
  for (const name of Object.keys(pending)) {
    const list = pending[name];
    for (let i = 0; i < list.length; i += CLOUD_CHUNK) {
      const slice = list.slice(i, i + CLOUD_CHUNK);
      const response = await cloudApi('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collections: { [name]: slice } })
      });
      if (!response.ok) throw new Error('رفع ' + name + ' للسحابة فشل (HTTP ' + response.status + ')');
      const result = await response.json();
      cloud.rev = result.rev || cloud.rev;
      rememberCloud({ [name]: slice });
      pushed += slice.length;
    }
  }
  return pushed;
}

async function syncWithCloud() {
  if (!CLOUD_ENABLED || cloud.busy) return;
  cloud.busy = true;
  const wasLinked = cloud.linked;
  try {
    if (typeof fetch !== 'function') throw new Error('هذه النسخة من Node لا تدعم fetch (يلزم Node 18+)');
    if (!cloud.cookie) await cloudLogin();
    await syncDistricts();
    const pulled = await pullFromCloud();
    const pending = cloud.snapshot ? pendingForCloud() : null;
    let pushed = 0;
    if (pending) {
      pushed = await pushToCloud(pending);
      if (pushed) console.log('☁️  رُفع ' + pushed + ' سجلًا محليًا إلى السحابة');
    }
    // ما بقي غير مرفوع بعد الرفع = تغيير محلي وقع أثناء الدورة: لا يُترك للفاصل المتباعد
    cloud.localDirty = !!(cloud.snapshot && pendingForCloud());
    if (cloud.localDirty) cloud.delay = CLOUD_INTERVAL;
    else if (!pulled && !pushed) cloud.delay = Math.min(CLOUD_MAX_INTERVAL, Math.round(cloud.delay * 1.5));
    else cloud.delay = CLOUD_INTERVAL;
    cloud.linked = true;
    cloud.lastError = null;
    cloud.loggedError = null;
    cloud.lastSyncAt = new Date().toISOString();
    if (!wasLinked) console.log('☁️  المزامنة مع السحابة مفعّلة: ' + CLOUD_BASE);
  } catch (error) {
    cloud.linked = false;
    // انقطاع أو رفض: لا نكرّر بسرعة، بل نتباعد إلى السقف ثم نعود عند الفاصل الأساسي
    cloud.delay = Math.min(CLOUD_MAX_INTERVAL, Math.round(cloud.delay * 2));
    cloud.lastError = error.message;
    if (wasLinked || cloud.loggedError !== error.message) {
      console.log('⚠️  تعذّرت مزامنة السحابة: ' + error.message);
      cloud.loggedError = error.message;
    }
  } finally {
    cloud.busy = false;
  }
}

// الدورة التالية تُجدوَل بفاصل متغيّر (لا setInterval ثابت): طال ما لا جديد تباعدت،
// وأي تغيير محلي يعيدها إلى الأساس ويرفع فورًا
function armCloudTimer() {
  if (!CLOUD_ENABLED) return;
  if (cloud.timer) clearTimeout(cloud.timer);
  cloud.timer = setTimeout(function () {
    syncWithCloud().finally(armCloudTimer);
  }, cloud.delay);
}

let cloudSoonTimer = null;
function scheduleCloudSoon() {
  if (!CLOUD_ENABLED || cloudSoonTimer || cloud.busy) return;
  cloudSoonTimer = setTimeout(function () {
    cloudSoonTimer = null;
    cloud.delay = CLOUD_INTERVAL;
    syncWithCloud();
    armCloudTimer();
  }, 3000);
}

function cloudStatus() {
  return {
    enabled: CLOUD_ENABLED,
    linked: cloud.linked,
    base: CLOUD_BASE,
    lastSyncAt: cloud.lastSyncAt,
    lastError: cloud.lastError
  };
}

/* ───────────── أدوات HTTP ───────────── */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/citizen' || rel === '/employee' || rel === '/guide') rel = rel + '.html';

  const normalized = rel.replace(/\\/g, '/');
  if (BLOCKED.some((p) => normalized.startsWith(p)) || BLOCKED_FILES.indexOf(normalized) !== -1) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ممنوع');
    return;
  }

  const filePath = path.join(ROOT, path.normalize(normalized));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('ممنوع');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>404 — الصفحة غير موجودة</h1>');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=0, must-revalidate',
      'Content-Length': stat.size
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ───────────── الخادم ───────────── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      if (pathname === '/api/health' && req.method === 'GET') {
        const counts = {};
        COLLECTIONS.forEach((name) => { counts[name] = db.collections[name].length; });
        return sendJson(res, 200, {
          ok: true,
          rev: db.rev,
          updatedAt: db.updatedAt,
          counts,
          uptime: Math.round(process.uptime()),
          cloud: cloudStatus()
        });
      }

      if (pathname === '/api/districts' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          districts: cleanDistricts(db.districts) || DEFAULT_DISTRICTS.slice()
        });
      }

      // حفظ أسماء الأحياء (لوحة مدير النظام): القائمة وبطاقات الرؤساء في حفظ واحد
      if (pathname === '/api/districts' && req.method === 'POST') {
        const raw = await readBody(req);
        let input = null;
        try { input = JSON.parse(raw || '{}'); } catch (e) { input = null; }

        const prev = cleanDistricts(db.districts) || DEFAULT_DISTRICTS.slice();
        const plan = planDistrictChanges(prev, input && input.changes);
        if (plan.error) return sendJson(res, 400, { ok: false, error: plan.error });
        if (!plan.changed) {
          return sendJson(res, 200, { ok: true, changed: false, districts: prev, updatedCitizens: 0 });
        }

        const nowIso = new Date().toISOString();
        const affected = new Map();
        plan.renames.forEach((to, from) => affected.set(from, { citizens: 0, complaints: 0 }));

        let updated = 0;
        db.collections.citizens.forEach((c) => {
          const hit = districtRenameFor(c.address, plan.renames);
          if (!hit) return;
          c.address = hit.text;
          c.updatedAt = nowIso;
          updated += 1;
          affected.get(hit.from).citizens += 1;
        });
        // نفس قاعدة الـWorker: مرجع الحي في الطلبات القديمة فقط، دون النصوص الحرة
        let updatedComplaints = 0;
        db.collections.complaints.forEach((c) => {
          if (!c || !c.id) return;
          const location = districtRenameFor(c.location, plan.renames);
          const address = c.citizenData ? districtRenameFor(c.citizenData.address, plan.renames) : null;
          if (!location && !address) return;
          if (location) c.location = location.text;
          if (address) c.citizenData = Object.assign({}, c.citizenData, { address: address.text });
          updatedComplaints += 1;
          affected.get((location || address).from).complaints += 1;
        });
        // قيد في سجل التدقيق لكل حي أُعيدت تسميته (يظهر في لوحة مدير النظام)
        const admin = (db.collections.users || []).find((u) => u && u.role === 'admin') || null;
        plan.renames.forEach((to, from) => {
          const counts = affected.get(from) || { citizens: 0, complaints: 0 };
          db.collections.audit.unshift({
            id: 'log-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
            complaintId: null,
            userId: admin ? admin.id : 'u-admin',
            userName: admin ? (admin.fullName || admin.username) : 'مدير النظام',
            action: 'district_renamed',
            oldValue: from,
            newValue: to,
            affectedCitizens: counts.citizens,
            affectedComplaints: counts.complaints,
            timestamp: nowIso
          });
        });
        db.districts = plan.districts;
        db.rev += 1;
        db.updatedAt = nowIso;
        saveDb();
        // أساس المقارنة في المزامنة، ثم رفع فوري حتى تبقى قائمة السحابة مطابقة
        if (!cloud.districts) cloud.districts = prev;
        if (CLOUD_ENABLED) syncWithCloud().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          changed: true,
          districts: plan.districts,
          updatedCitizens: updated,
          updatedComplaints: updatedComplaints
        });
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since') || 0);
        if (since && since >= db.rev) {
          return sendJson(res, 200, { ok: true, rev: db.rev, changed: false });
        }
        return sendJson(res, 200, {
          ok: true,
          rev: db.rev,
          changed: true,
          updatedAt: db.updatedAt,
          collections: db.collections
        });
      }

      if (pathname === '/api/push' && req.method === 'POST') {
        const raw = await readBody(req);
        let payload = null;
        try { payload = JSON.parse(raw || '{}'); } catch (e) { payload = null; }
        if (!payload || !payload.collections) {
          return sendJson(res, 400, { ok: false, error: 'صيغة الطلب غير صحيحة' });
        }
        // الحصة السنوية: لا يُقبل طلب جديد بعد امتلاء حصة السنة الحالية،
        // ويُسجَّل لصاحب الطلب إشعار رفض صريح يظهر في لوحة إشعاراته.
        const incoming = (Array.isArray(payload.collections.complaints) ? payload.collections.complaints : [])
          .filter((record) => record && record.id && !db.collections.complaints.some((c) => String(c.id) === String(record.id)));
        // قاعدة طلب واحد يوميًا: الطلب الزائد يُرفض صراحةً مع إشعار بدل إسقاطه بصمت.
        // تُحدَّد أهلية المواطن من دور صاحب السجل المحلي (createdBy)، لا من الطالب.
        const dailyDay = new Date().toISOString().slice(0, 10);
        const todayCitizens = new Set();
        const todayUsers = new Set();
        db.collections.complaints.forEach((record) => {
          if (!record || String(record.createdAt || '').slice(0, 10) !== dailyDay) return;
          if (record.citizenId) todayCitizens.add(String(record.citizenId));
          if (record.createdBy) todayUsers.add(String(record.createdBy));
        });
        let dailyTarget = null;
        const dailyCandidates = [];
        for (const record of incoming) {
          const creator = db.collections.users.find((user) => user && String(user.id) === String(record.createdBy));
          if (!creator || creator.role !== 'citizen') continue;
          const citizenId = record.citizenId ? String(record.citizenId) : null;
          const userId = record.createdBy ? String(record.createdBy) : null;
          if ((citizenId && todayCitizens.has(citizenId)) || (userId && todayUsers.has(userId))) {
            dailyTarget = record;
            break;
          }
          if (citizenId) todayCitizens.add(citizenId);
          if (userId) todayUsers.add(userId);
          dailyCandidates.push(record);
        }
        // رد الرفض الموحّد: يُستعمل للفحص المسبق ولخسارة الحجز المتزامن
        const dailyRejection = (target) => {
          const message = '⛔ رُفض تقديم طلبك: سجّلت اليوم طلبًا واحدًا بالفعل، ويُسمح بطلب واحد كل يوم لكل حي. ' +
            'لم يُحفظ الطلب الجديد، ويمكنك تقديم طلب جديد غدًا.';
          const noteId = 'n-daily-' + dailyDay.replace(/-/g, '') + '-' + target.id + '-' + (target.createdBy || 'local');
          if (target.createdBy && !db.collections.notifications.some((note) => note && note.id === noteId)) {
            db.collections.notifications.unshift({
              id: noteId,
              userId: target.createdBy,
              message: message,
              complaintId: null,
              createdAt: new Date().toISOString(),
              read: false
            });
            db.rev += 1;
            db.updatedAt = new Date().toISOString();
            saveDb();
          }
          return sendJson(res, 507, {
            ok: false,
            code: 'DAILY_LIMIT',
            scope: 'day',
            date: dailyDay,
            error: message,
            limit: 1,
            complaintId: target.id,
            rev: db.rev
          });
        };
        if (dailyTarget) return dailyRejection(dailyTarget);
        const capYear = currentComplaintYear();
        const capUsed = complaintsForYear(capYear);
        if (incoming.length && capUsed + incoming.length > MAX_COMPLAINTS_PER_YEAR) {
          const target = incoming[0];
          const message = '⛔ رُفض تقديم طلبك: بلغ عدد طلبات سنة ' + capYear + ' السقف السنوي (' +
            MAX_COMPLAINTS_PER_YEAR + ' طلبًا)، فلم يُحفظ الطلب في قاعدة المصلحة. يتجدد السقف تلقائيًا مع بداية السنة، ' +
            'ويمكنكم إبلاغ مصلحة الاستقبال.';
          const noteId = 'n-cap-' + capYear + '-' + target.id + '-' + (target.createdBy || 'local');
          if (target.createdBy && !db.collections.notifications.some((n) => n && n.id === noteId)) {
            db.collections.notifications.unshift({
              id: noteId,
              userId: target.createdBy,
              message: message,
              complaintId: null,
              createdAt: new Date().toISOString(),
              read: false
            });
            db.rev += 1;
            db.updatedAt = new Date().toISOString();
            saveDb();
          }
          return sendJson(res, 507, {
            ok: false,
            code: 'COMPLAINT_CAP',
            scope: 'year',
            year: capYear,
            error: message,
            limit: MAX_COMPLAINTS_PER_YEAR,
            used: capUsed,
            remaining: Math.max(0, MAX_COMPLAINTS_PER_YEAR - capUsed),
            complaintId: target.id,
            rev: db.rev
          });
        }
        // حجز اليوم قبل الكتابة: يمنع طلبين متزامنين من الحساب نفسه من المرور معًا
        const claimedSlots = [];
        for (const record of dailyCandidates) {
          const ownerKey = record.citizenId || record.createdBy;
          if (!claimDailySlot(dailyDay, ownerKey, record.id)) {
            claimedSlots.forEach((key) => { delete db.dailyClaims[key]; });
            return dailyRejection(record);
          }
          claimedSlots.push(dailyDay + '|' + String(ownerKey));
        }
        let changed = false;
        const accepted = [];
        COLLECTIONS.forEach((name) => {
          if (upsert(name, payload.collections[name], accepted)) changed = true;
        });
        if (changed) {
          db.rev += 1;
          db.updatedAt = new Date().toISOString();
          saveDb();
        } else if (claimedSlots.length) {
          saveDb();
        }
        return sendJson(res, 200, { ok: true, rev: db.rev, changed, accepted });
      }

      return sendJson(res, 404, { ok: false, error: 'مسار غير معروف' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    console.error('خطأ في الخادم:', error.message);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'خطأ داخلي في الخادم' });
  }
});

if (CLOUD_ENABLED) {
  // أول مزامنة فورية، ثم كل دورة تُجدول التالية بنفسها حسب وجود تغيير
  syncWithCloud().finally(armCloudTimer);
}

server.listen(PORT, HOST, () => {
  const addresses = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach((name) => {
    (nets[name] || []).forEach((net) => {
      if (net.family === 'IPv4' && !net.internal) addresses.push(net.address);
    });
  });
  console.log('');
  console.log('  ✅ خادم منصة الشكاوى يعمل');
  console.log('  ├─ محليًا     : http://localhost:' + PORT);
  const localOnly = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';
  if (!localOnly) {
    addresses.forEach((ip) => console.log('  ├─ الشبكة     : http://' + ip + ':' + PORT));
  }
  console.log('  ├─ بوابة المواطن  : http://localhost:' + PORT + '/citizen.html');
  console.log('  ├─ بوابة الموظفين : http://localhost:' + PORT + '/employee.html');
  console.log('  ├─ قاعدة البيانات : ' + DB_FILE);
  console.log('  └─ المزامنة        : ' + (CLOUD_ENABLED
    ? 'مفعّلة مع ' + CLOUD_BASE + ' (كل ' + Math.round(CLOUD_INTERVAL / 1000) + ' ث، تتباعد حتى ' + (CLOUD_MAX_INTERVAL >= 60000 ? Math.round(CLOUD_MAX_INTERVAL / 60000) + ' د' : Math.round(CLOUD_MAX_INTERVAL / 1000) + ' ث') + ' مع السكون)'
    : 'معطّلة — بيانات محلية فقط'));
  console.log('');
});
