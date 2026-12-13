/* فحص حدّ إنشاء الحسابات لكل عنوان IP في /api/register (بلا D1 حقيقية وبلا شبكة):
   خمس محاولات تمر، السادسة 429، وعنوان آخر لا يتأثر، والنافذة (ساعة) تبقى حاجزة
   قبل انتهائها بكامل مدتها وتُصفَّر بعده. الساعة تُزاح يدويًا لأن الحد يقرأ Date.now. */
import worker, { DEFAULT_DISTRICTS } from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const AUTH_SECRET = 'test-auth-secret-1234567890';
const WINDOW_MS = 60 * 60 * 1000;         // SIGNUP_WINDOW في الـWorker
const IP1 = '10.1.0.1';
const IP2 = '10.1.0.2';

const db = createFakeDb();
const env = { DB: db, AUTH_SECRET };

// ساعة الاختبار: الحد يقرأ Date.now فقط، ولا حاجة لتغيير new Date
let clock = Date.now();
Date.now = function () { return clock; };

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

async function call(path, body, ip) {
  const req = new Request('http://localhost' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify(body)
  });
  const res = await worker.fetch(req, env, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data: data, error: String((data && data.error) || '') };
}

function stored(collection, predicate) {
  return db.records
    .filter(function (r) { return r.collection === collection; })
    .map(function (r) { return JSON.parse(r.data); })
    .filter(predicate)[0] || null;
}
function districtKeys() {
  return [...db.meta.keys()].filter(function (key) { return String(key).indexOf('district:') === 0; });
}
function account(n) {
  return {
    fullName: 'مواطن الحد ' + n,
    username: 'limit' + n + '.test',
    phone: '0550' + String(100000 + n),
    email: 'limit' + n + '@example.com',
    address: DEFAULT_DISTRICTS[n - 1],
    password: 'secret123'
  };
}

const start = clock;

// 1. خمس محاولات من العنوان نفسه: الحد 5
const firstFive = [];
for (let n = 1; n <= 5; n++) firstFive.push(await call('/api/register', account(n), IP1));
check('خمس محاولات من العنوان نفسه تمر',
  firstFive.every(function (r) { return r.status === 200 && !!r.data && r.data.ok === true; }));

// 2. السادسة تُرفض قبل قراءة الجسم، فلا تُكتب أي سجلات
const sixth = account(6);
const blocked = await call('/api/register', sixth, IP1);
check('السادسة من العنوان نفسه تُرفض بـ429',
  blocked.status === 429 && /عدد كبير من إنشاء الحسابات/.test(blocked.error));
check('المحاولة المرفوضة لم تُنشئ حسابًا ولا حجزت حيًّا',
  !stored('users', function (u) { return u.username === sixth.username; }) &&
  !stored('citizens', function (c) { return c.email === sixth.email; }) &&
  !db.meta.has('district:' + sixth.address));

// 3. العدّاد لكل عنوان IP لا عامًّا
const otherIp = await call('/api/register', account(7), IP2);
check('الحد لكل عنوان: عنوان آخر يمر', otherIp.status === 200 && !!otherIp.data && otherIp.data.ok === true);

// 4. النافذة الزمنية: حاجزة حتى آخر لحظة، ثم تُصفَّر
clock = start + WINDOW_MS - 1;
const beforeExpiry = await call('/api/register', sixth, IP1);
check('قبل انتهاء النافذة يبقى الحجب',
  beforeExpiry.status === 429 && !db.meta.has('district:' + sixth.address));

clock = start + WINDOW_MS + 1;
const afterExpiry = await call('/api/register', sixth, IP1);
check('بعد انتهاء النافذة يُسمح بالحساب نفسه',
  afterExpiry.status === 200 && !!afterExpiry.data && afterExpiry.data.ok === true &&
  !!stored('users', function (u) { return u.username === sixth.username; }));

// 5. التسجيل لا يحجز أحياء: الطلبات معلّقة، والحجز يقع عند الاعتماد وحده
const pendingUsers = db.records
  .filter(function (r) { return r.collection === 'users'; })
  .map(function (r) { return JSON.parse(r.data); })
  .filter(function (u) { return u.role === 'citizen' && u.status === 'pending'; });
check('سبعة طلبات معلّقة بلا أي حجز حي',
  districtKeys().length === 0 && pendingUsers.length === 7);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
