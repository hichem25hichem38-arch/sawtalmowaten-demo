/* فحص حدّ محاولات الدخول والتصفير عبر worker.fetch الحقيقي على القاعدة
   الوهمية المشتركة (بلا شبكة وبلا قاعدة حقيقية)، لا بنسخة SQL يدوية:
   1) الدخول: خمس محاولات متزامنة عند العدّ 6 — التي تجعل العدّ 7 و8 تمرّ
      كخطأ أصلي (401)، والتي تجعله 9 فأكثر وحدها تعيد 429.
   2) التصفير: أربع محاولات متزامنة عند العدّ 3 — التي تجعل العدّ 4 و5 تمرّ
      كخطأ أصلي (403)، والتي تجعله 6 فأكثر وحدها تعيد 429.
   كلا المسارين يُرسَل عبر Promise.all على مفتاحٍ واحد (عنوان + اسم مستخدم
   للدخول، وعنوان وحده للتصفير) فتتنافس الطلبات على الزيادة الذرّية نفسها.
   منطق الحدّ الحقيقي عندئذ: MAX_FAILS=8 وMAX_RESET_FAILS=5 في الـWorker. */
import worker from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const AUTH_SECRET = 'test-auth-secret-1234567890';
const MAX_FAILS = 8;                      // في الـWorker: فشل الدخول قبل القفل
const MAX_RESET_FAILS = 5;                // في الـWorker: فشل رمز التصفير قبل القفل
const LOGIN_IP = '198.51.100.10';
const LOGIN_USER = 'concurrent-login.test';
const RESET_IP = '198.51.100.11';
const RESET_TOKEN = 'demo-reset-token-for-throttle-test';

const db = createFakeDb();
const env = { DB: db, AUTH_SECRET, DEMO_MODE: '1', DEMO_RESET_TOKEN: RESET_TOKEN };

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

async function call(path, { body, headers, ip } = {}) {
  const allHeaders = Object.assign({ 'content-type': 'application/json' }, headers || {});
  allHeaders['cf-connecting-ip'] = ip;
  const req = new Request('http://localhost' + path, {
    method: 'POST',
    headers: allHeaders,
    body: JSON.stringify(body || {})
  });
  const res = await worker.fetch(req, env, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data: data, error: String((data && data.error) || '') };
}

function statuses(results) {
  return results.map(function (r) { return r.status; }).sort(function (a, b) { return a - b; });
}
function countStatus(results, status) {
  return results.filter(function (r) { return r.status === status; }).length;
}
function errorsOf(results, status) {
  return results.filter(function (r) { return r.status === status; })
    .map(function (r) { return r.error; });
}

// ─── الدخول: تهيئة العدّ عند 6 (MAX_FAILS - 2) بثلاث محاولات متتالية ───
// ثم خمس محاولات متزامنة: العدّات الجديدة 7،8،9،10،11 — 7 و8 أصلية، 9 فأكثر 429.
console.log('الدخول: خمس محاولات متزامنة عند العدّ 6…');
const loginSeeded = [];
for (let n = 0; n < MAX_FAILS - 2; n++) {
  loginSeeded.push(await call('/api/login', {
    body: { username: LOGIN_USER, password: 'wrong-password', portal: 'staff' },
    ip: LOGIN_IP
  }));
}
check('محاولات الدخول التمهيدية الست كلها خطأ أصلي 401 (العدّ وصل 6 بلا قفل)',
  loginSeeded.length === 6 &&
  loginSeeded.every(function (r) { return r.status === 401; }));

const loginBurst = await Promise.all([0, 1, 2, 3, 4].map(function () {
  return call('/api/login', {
    body: { username: LOGIN_USER, password: 'wrong-password', portal: 'staff' },
    ip: LOGIN_IP
  });
}));
check('بعد بلوغ العدّ 6، المحاولات المتزامنة تُعيد: اثنتان 401 وثلاث 429 (العدّات 7 و8 لا تُقفل، 9 فأكثر تُقفل)',
  statuses(loginBurst).join(',') === '401,401,429,429,429');
check('ردود 401 الدخول تحمل الخطأ الأصلي وحده دون رسالة حدّ',
  errorsOf(loginBurst, 401).every(function (e) { return !/محاولات كثيرة/.test(e); }));
check('ردود 429 الدخول تحمل رسالة الحدّ وحدها',
  errorsOf(loginBurst, 429).every(function (e) { return /محاولات كثيرة/.test(e); }));

// ─── التصفير: تهيئة العدّ عند 3 (MAX_RESET_FAILS - 2) ───
// ثم أربع محاولات متزامنة برمز خاطئ: العدّات الجديدة 4،5،6،7 — 4 و5 أصلية، 6 فأكثر 429.
console.log('التصفير: أربع محاولات متزامنة عند العدّ 3…');
const resetSeeded = [];
for (let n = 0; n < MAX_RESET_FAILS - 2; n++) {
  resetSeeded.push(await call('/api/demo/reset', {
    body: {}, ip: RESET_IP, headers: { 'x-demo-token': 'wrong-token' }
  }));
}
check('محاولات التصفير التمهيدية الثلاث كلها خطأ أصلي 403 (العدّ وصل 3 بلا قفل)',
  resetSeeded.length === 3 &&
  resetSeeded.every(function (r) { return r.status === 403 && /رمز التصفير غير صحيح/.test(r.error); }));

const resetBurst = await Promise.all([0, 1, 2, 3].map(function () {
  return call('/api/demo/reset', {
    body: {}, ip: RESET_IP, headers: { 'x-demo-token': 'wrong-token' }
  });
}));
check('بعد بلوغ العدّ 3، المحاولات المتزامنة تُعيد: اثنتان 403 واثنتان 429 (العدّان 4 و5 لا يُقفلا، 6 فأكثر يُقفل)',
  statuses(resetBurst).join(',') === '403,403,429,429');
check('ردود 403 التصفير تحمل «رمز التصفير غير صحيح» وحده دون رسالة حدّ',
  errorsOf(resetBurst, 403).every(function (e) { return /رمز التصفير غير صحيح/.test(e); }));
check('ردود 429 التصفير تحمل رسالة الحدّ وحدها',
  errorsOf(resetBurst, 429).every(function (e) { return /محاولات كثيرة/.test(e); }));

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
