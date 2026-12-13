/* اختبار محلي (بلا شبكة وبلا قاعدة حقيقية): مالك العرض يدخل بحساب البذرة
   admin وكلمة هي رمز تصفير محلي وهمي، ثم يدفع عبر /api/push سجل مدير
   حقيقي اسمه Maire بدور admin ومعرّف حقيقي غير بذري وكلمة قوية محلية.
   القاعدة نفسها تتحول إلى بيئة حقيقية بلا وضع العرض، فنثبت أن Maire
   يدخل بكلمته وأن بذرة العرض تُرفض بعدها. لا أسرار حقيقية. */
import worker from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const AUTH_SECRET = 'local-test-auth-secret-0123456789';
const OWNER_TOKEN = 'local-owner-token-for-test-only';
const MAIRE_PASSWORD = 'LocalTest-Maire-Strong-123!';
const DEMO_PASSWORD_HASH =
  'pbkdf2$60000$BMNPgM7f6GWKtpg8d7v_IQ$pqd2j6rZCit2YaiAVUdocxx2_Noyob5fYN7Sey5Qe3s';

const db = createFakeDb();
const demoEnv = { DB: db, AUTH_SECRET, DEMO_MODE: '1', DEMO_RESET_TOKEN: OWNER_TOKEN };
const prodEnv = { DB: db, AUTH_SECRET, DEMO_MODE: '0' };

const now = new Date().toISOString();
for (const u of [
  { id: 'u-demo-admin', username: 'admin', fullName: 'مدير النظام (تجريبي)', role: 'admin' },
  { id: 'u-demo-mayor', username: 'mayor', fullName: 'مدير المصلحة (تجريبي)', role: 'mayor' }
]) {
  db.records.push({
    collection: 'users', id: u.id, updated_at: 1, rev: 1,
    data: JSON.stringify(Object.assign(u, {
      department: null, passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true,
      isActive: true, status: 'active', createdAt: now, updatedAt: now
    }))
  });
}

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

let ipSeq = 0;
async function call(env, path, { body, cookie, method } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '10.20.0.' + (++ipSeq) };
  if (cookie) headers.cookie = cookie;
  const req = new Request('http://localhost' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const res = await worker.fetch(req, env, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data: data, cookie: String(res.headers.get('set-cookie') || '').split(';')[0] };
}

async function hashStrong(value) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(value), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 60000, hash: 'SHA-256' }, key, 256);
  const b64url = function (buf) {
    let bin = '';
    for (const b of buf) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  return 'pbkdf2$60000$' + b64url(salt) + '$' + b64url(new Uint8Array(bits));
}

const userCount = function () { return db.records.filter(function (r) { return r.collection === 'users'; }).length; };

// 1) كلمة البذرة العامة لا تدخل مالك العرض
const wrongSeedLogin = await call(demoEnv, '/api/login', {
  body: { username: 'admin', password: '123456', portal: 'staff' }
});
check('كلمة البذرة العامة لا تدخل حساب مالك العرض admin (401)',
  wrongSeedLogin.status === 401 && !wrongSeedLogin.data.session);

// 2) رمز التصفير المحلي الوهمي يدخل مالك العرض
const ownerLogin = await call(demoEnv, '/api/login', {
  body: { username: 'admin', password: OWNER_TOKEN, portal: 'staff' }
});
check('مالك العرض يدخل بـ DEMO_RESET_TOKEN عبر بوابة الموظفين (200 بجلسة admin)',
  ownerLogin.status === 200 && !!ownerLogin.data.session && ownerLogin.data.session.role === 'admin' && /^sawt_session=/.test(ownerLogin.cookie));

// 3) جيل القاعدة الحالي من /api/state
const state = await call(demoEnv, '/api/state?since=0', { cookie: ownerLogin.cookie });
check('مالك العرض يقرأ /api/state مع generation (200)', state.status === 200 && !!state.data.generation);
const generation = String((state.data && state.data.generation) || '');

// 4) دفع Maire الحقيقي بجلسة المالك دون تعديل كود.
// العدد الأساسي يُقاس هنا لا قبله: أول طلب في وضع العرض يزرع بذرة demoSeed،
// فالعدد قبل الدفع قد يكون أكبر من السجلين المعلنين صراحة أعلاه.
const baselineUsers = userCount();
const maire = {
  id: 'u-local-maire-test001',
  username: 'Maire', fullName: 'مدير APC-OB (حقيقي)', role: 'admin', department: null,
  passwordHash: await hashStrong(MAIRE_PASSWORD), passwordDefault: false,
  isActive: true, status: 'active', createdAt: now, updatedAt: now
};
const push = await call(demoEnv, '/api/push', {
  cookie: ownerLogin.cookie,
  body: { generation, collections: { users: [maire] } }
});
check('المالك يدفع سجل Maire عبر /api/push دون رفض (200)', push.status === 200 && push.data.ok === true);

const storedRow = db.records.find(function (r) { return r.collection === 'users' && r.id === maire.id; });
const stored = storedRow ? JSON.parse(storedRow.data) : null;
check('سجل Maire محفوظ فعلًا: username=Maire role=admin بمعرّف حقيقي غير بذري',
  !!stored && stored.username === 'Maire' && stored.role === 'admin' && stored.isActive === true &&
  maire.id.indexOf('u-demo-') !== 0);

// فحص العدد الدقيق: قبل الدفع + سجل واحد فقط. أي تكرار أو زيادة زائدة يُسقطه.
check('عدد المستخدمين بعد الدفع = العدد قبل الدفع + 1 تمامًا (بلا تكرار)',
  userCount() === baselineUsers + 1);
const userIds = db.records.filter(function (r) { return r.collection === 'users'; }).map(function (r) { return r.id; });
check('معرّفات المستخدمين فريدة كلها', new Set(userIds).size === userIds.length);

// 5) في وضع العرض نفسه: كلمة Maire القوية تُرفض لأن أي admin يُطلب برمز المالك
const maireInDemo = await call(demoEnv, '/api/login', {
  body: { username: 'Maire', password: MAIRE_PASSWORD, portal: 'staff' }
});
check('في وضع العرض Maire بكلمته القوية يُرفض (401) — يُطلب رمز المالك لكل admin',
  maireInDemo.status === 401 && !maireInDemo.data.session);

// 6) إطفاء وضع العرض على القاعدة نفسها: Maire يدخل، والبذرة تُرفض
const maireProdLogin = await call(prodEnv, '/api/login', {
  body: { username: 'Maire', password: MAIRE_PASSWORD, portal: 'staff' }
});
check('بعد إطفاء العرض Maire يدخل بكلمته القوية (200 بجلسة admin)',
  maireProdLogin.status === 200 && !!maireProdLogin.data.session && maireProdLogin.data.session.role === 'admin' && /^sawt_session=/.test(maireProdLogin.cookie));

const maireSession = await call(prodEnv, '/api/session', { cookie: maireProdLogin.cookie });
check('جلسة Maire صالحة بعد إطفاء العرض (ok=true demo=false)',
  maireSession.status === 200 && maireSession.data.ok === true && maireSession.data.demo === false);

for (const username of ['admin', 'mayor']) {
  const res = await call(prodEnv, '/api/login', {
    body: { username: username, password: '123456', portal: 'staff' }
  });
  check('بعد إطفاء العرض بذرة ' + username + ' تُرفض (403 بلا جلسة)',
    res.status === 403 && !res.data.session);
}

const wrongMaire = await call(prodEnv, '/api/login', {
  body: { username: 'Maire', password: 'wrong-local-test-password', portal: 'staff' }
});
check('بعد إطفاء العرض كلمة Maire الخاطئة تُرفض (401)', wrongMaire.status === 401 && !wrongMaire.data.session);

// 7) جلسة مالك العرض البذرة القديمة لا تصح في البيئة الحقيقية
const oldOwnerSession = await call(prodEnv, '/api/session', { cookie: ownerLogin.cookie });
check('جلسة مالك العرض البذرة القديمة تُسقط في البيئة الحقيقية',
  !!oldOwnerSession.data && oldOwnerSession.data.ok === false);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
