/* فحص مسار ربط بريد حساب مسجّل بكلمة مرور بحساب Google (بلا D1 حقيقية وبلا شبكة):
   القاعدة الوهمية المشتركة scripts/fake-d1.js تحاكي العبارات التي ينفّذها هذا المسار
   فقط — وأي عبارة أخرى ترمي خطأً — ورموز Google موقّعة بمفتاح محلي.
   يغطّي: سياسة التسجيل (بلا Google مرفوض، وبه يُخزَّن الربط)، 401 بلا جلسة،
   400 لبريد مختلف، نجاح الربط مع بقاء الاسم، 409 لحساب Google مرتبط بحساب آخر،
   ودخولًا ناجحًا بزر Google بعد الربط. */
import worker, { __google, DEFAULT_DISTRICTS } from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const { primeCerts, hashPassStrong } = __google;
const CLIENT_ID = '1234567890-abcdefg.apps.googleusercontent.com';
const KID = 'test-key-1';
const AUTH_SECRET = 'test-auth-secret-1234567890';

// قاعدة D1 وهمية مشتركة (بلا شبكة): scripts/fake-d1.js
const db = createFakeDb();
const env = { DB: db, AUTH_SECRET, GOOGLE_CLIENT_ID: CLIENT_ID };

// ── مفتاح Google للاختبار (بدون شبكة) ──
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify']
);
const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
primeCerts([{ kid: KID, kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig' }]);

function b64url(value) {
  const buf = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const now0 = Math.floor(Date.now() / 1000);
const SUB1 = '109876543210987654321';
const NAME = 'أحمد المواطن';
function claims(overrides) {
  return Object.assign({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: SUB1,
    email: 'resident@gmail.com',
    email_verified: true,
    name: 'رئيس الحي',
    iat: now0 - 30,
    exp: now0 + 3600
  }, overrides || {});
}
async function token(extra) {
  const header = { alg: 'RS256', kid: KID, typ: 'JWT' };
  const body = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(extra));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body));
  return body + '.' + b64url(new Uint8Array(sig));
}

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}
function errorOf(res) { return String((res.data && res.data.error) || ''); }
function cookieOf(res) { return String(res.setCookie || '').split(';')[0]; }
function isSessionCookie(value) { return /^sawt_session=.+/.test(value); }
// السجل المحفوظ فعلًا في القاعدة بعد الطلبات — لا نسخة موازية في الذاكرة
function stored(collection, predicate) {
  return db.records
    .filter(function (r) { return r.collection === collection; })
    .map(function (r) { return JSON.parse(r.data); })
    .filter(predicate)[0] || null;
}

async function call(path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers['cookie'] = cookie;
  const req = new Request('http://localhost' + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const res = await worker.fetch(req, env, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}

const district = DEFAULT_DISTRICTS[0];

// 1. سياسة التسجيل: مع Google معطّل، بلا حساب Google يُقبل (pending)، وبه يُقبل ويُخزَّن الربط
const noGoogle = await call('/api/register', { method: 'POST', body: {
  fullName: 'حساب بلا غوغل',
  username: 'nog.test',
  phone: '0550000001',
  email: 'nog@example.com',
  address: district,
  password: 'secret123'
}});
check('تسجيل بلا حساب Google يُقبل (Google معطّل مؤقتًا)', noGoogle.status === 200 && noGoogle.data && noGoogle.data.pending === true);

const SUB3 = '333333333333333333333';
const withGoogle = await call('/api/register', { method: 'POST', body: {
  fullName: 'حساب بغوغل',
  username: 'verified.test',
  phone: '0550000002',
  email: 'verified@example.com',
  address: district,
  password: 'secret123',
  credential: await token(claims({ email: 'verified@example.com', sub: SUB3 }))
}});
const verifiedUser = stored('users', function (u) { return u.username === 'verified.test'; });
check('تسجيل بحساب Google ناجح ويُخزَّن الربط',
  withGoogle.status === 200 && !!verifiedUser &&
  verifiedUser.googleSub === SUB3 && verifiedUser.emailVerified === true);

// الحسابان التاليان قديمان سُجّلا بكلمة مرور قبل الإلزام: يُزرعان في القاعدة مباشرة،
// لأن موضوع هذا الملف ربط البريد لا التسجيل (سياسة التسجيل مُفحوصة أعلاه).
async function seedPasswordAccount(key, fullName, username, phone, email, address, password) {
  const now = new Date().toISOString();
  const citizen = { id: 'cit-' + key, fullName: fullName, phone: phone, email: email, address: address, createdAt: now };
  const user = {
    id: 'u-' + key, username: username, email: email, fullName: fullName,
    passwordHash: await hashPassStrong(password), role: 'citizen', citizenId: citizen.id,
    authProvider: 'password', emailVerified: false, isActive: true, createdAt: now
  };
  db.records.push({ collection: 'citizens', id: citizen.id, updated_at: Date.now(), rev: 0, data: JSON.stringify(citizen) });
  db.records.push({ collection: 'users', id: user.id, updated_at: Date.now(), rev: 0, data: JSON.stringify(user) });
  return user;
}
await seedPasswordAccount('ahmed', NAME, 'ahmed.test', '0550112233', 'resident@gmail.com', district, 'secret123');

// 2. جلسة حقيقية بكلمة المرور
const login = await call('/api/login', { method: 'POST', body: { username: 'ahmed.test', password: 'secret123', portal: 'citizen' } });
const cookie = cookieOf(login);
check('الدخول بكلمة المرور ناجح', login.status === 200 && isSessionCookie(cookie));

const credential = await token(claims());

// 3. 401 بلا جلسة
const r401 = await call('/api/account/link-google', { method: 'POST', body: { credential: credential } });
check('401 بلا جلسة', r401.status === 401 && /تسجيل الدخول/.test(errorOf(r401)));

// 4. 400 لبريد مختلف
const wrongEmail = await token(claims({ email: 'other@example.com', sub: '999999999999999999999' }));
const r400 = await call('/api/account/link-google', { method: 'POST', body: { credential: wrongEmail }, cookie });
check('400 لبريد مختلف', r400.status === 400 && /لا يطابق بريد/.test(errorOf(r400)));

// 5. قبل الربط: الرمز نفسه صالح، ومع ذلك لا يُفتح به الحساب — فيُثبت أن النجاح لاحقًا سببه الربط
const gBefore = await call('/api/auth/google', { method: 'POST', body: { credential: credential } });
check('قبل الربط: حساب كلمة المرور لا يدخل بزر Google', gBefore.status === 403 && /لم يُوثَّق بحساب Google/.test(errorOf(gBefore)));

// 6. نجاح الربط مع بقاء الاسم
const rOk = await call('/api/account/link-google', { method: 'POST', body: { credential: credential }, cookie });
const newCookie = cookieOf(rOk);
const session = (rOk.data && rOk.data.session) || {};
check('الربط ناجح', rOk.status === 200 && !!rOk.data && rOk.data.ok === true);
check('الربط يعيد جلسة صالحة', isSessionCookie(newCookie));
check('الجلسة الجديدة تعيد الاسم نفسه', session.fullName === NAME);

const user1 = stored('users', function (u) { return u.username === 'ahmed.test'; });
check('الاسم بقي كما كتبه', !!user1 && user1.fullName === NAME);
check('emailVerified=true بعد الربط', !!user1 && user1.emailVerified === true);
check('googleSub محفوظ', !!user1 && user1.googleSub === SUB1);
check('authProvider=google', !!user1 && user1.authProvider === 'google');

// 7. 409 لإعادة ربط الحساب نفسه بحساب Google آخر
const otherSub = await token(claims({ sub: '222222222222222222222' }));
const r409a = await call('/api/account/link-google', { method: 'POST', body: { credential: otherSub }, cookie: newCookie });
const after409 = stored('users', function (u) { return u.username === 'ahmed.test'; });
check('409 لإعادة ربط بـ sub مختلف دون استبدال المرتبط',
  r409a.status === 409 && /مرتبط مسبقًا/.test(errorOf(r409a)) &&
  !!after409 && after409.googleSub === SUB1);

// 8. 409 لحساب Google مرتبط بحساب آخر
await seedPasswordAccount('fatima', 'فاطمة الزهراء', 'fatima.test', '0661223344', 'other@example.com', district, 'secret123');
const login2 = await call('/api/login', { method: 'POST', body: { username: 'fatima.test', password: 'secret123', portal: 'citizen' } });
const cookie2 = cookieOf(login2);
check('الدخول الثاني ناجح', login2.status === 200 && isSessionCookie(cookie2));

const collision = await token(claims({ email: 'other@example.com', sub: SUB1 }));
const r409b = await call('/api/account/link-google', { method: 'POST', body: { credential: collision }, cookie: cookie2 });
const user2 = stored('users', function (u) { return u.username === 'fatima.test'; });
check('409 لحساب Google مرتبط بحساب آخر دون ربط الثاني',
  r409b.status === 409 && /مرتبط بحساب آخر/.test(errorOf(r409b)) &&
  !!user2 && !user2.googleSub);

// 9. دخول ناجح بزر Google بعد الربط
const gLogin = await call('/api/auth/google', { method: 'POST', body: { credential: credential } });
const gSession = (gLogin.data && gLogin.data.session) || {};
check('الدخول بزر Google بعد الربط ناجح', gLogin.status === 200 && !!gLogin.data && gLogin.data.ok === true);
check('دخول Google يعيد الحساب نفسه باسمه', gSession.userId === (user1 && user1.id) && gSession.fullName === NAME);

// 10. سجل المواطن يحمل الربط نفسه، واسمه لم يتغيّر
const citizen1 = stored('citizens', function (c) { return c.id === (user1 && user1.citizenId); });
check('سجل المواطن رُبط وبقي اسمه كما هو', !!citizen1 &&
  citizen1.fullName === NAME && citizen1.googleSub === SUB1 && citizen1.emailVerified === true);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
