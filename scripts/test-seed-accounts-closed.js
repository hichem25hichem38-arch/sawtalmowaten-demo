/* إغلاق حسابات البذرة التجريبية خارج وضع العرض (بلا شبكة وبلا قاعدة حقيقية):
   قاعدة الاختبار فيها حسابات بمعرفات u-demo-* نشطة وكلمة الدليل العامة،
   لكن DEMO_MODE غير مضبوط (الاستعمال الحقيقي) فالدخول بها يجب أن يُرفض قبل
   أي تحقق من كلمة المرور، وجلسة قديمة لها تُسقط، بينما الحساب الحقيقي
   العادي بمعرّف غير تجريبي يدخل كالمعتاد ويبقى له مسار تغيير كلمة المرور. */
import worker from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const AUTH_SECRET = 'test-auth-secret-1234567890';
const db = createFakeDb();

// بيئة الاستعمال الحقيقي: بلا DEMO_MODE وبلا رمز تصفير
const env = { DB: db, AUTH_SECRET };

const DEMO_PASSWORD_HASH =
  'pbkdf2$60000$BMNPgM7f6GWKtpg8d7v_IQ$pqd2j6rZCit2YaiAVUdocxx2_Noyob5fYN7Sey5Qe3s'; // كلمة الدليل العامة للديمو

// حسابات بذرة عاملة مزروعة في قاعدة حقيقية (معرّف u-demo-* وكلمة معروفة)
const seedUsers = [
  { id: 'u-demo-admin', username: 'admin', fullName: 'مدير تجريبي', role: 'admin', department: null, passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'u-demo-citizen', username: 'citizen', fullName: 'مواطن تجريبي', role: 'citizen', citizenId: 'cit-demo', passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'u-demo-mayor', username: 'mayor', fullName: 'رئيس تجريبي', role: 'mayor', department: null, passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  { id: 'u-demo-tech', username: 'tech', fullName: 'موظف تجريبي', role: 'technical', department: 'المياه', passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true, isActive: true, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
];
db.records.push({ collection: 'citizens', id: 'cit-demo', updated_at: 1, rev: 1, data: JSON.stringify({ id: 'cit-demo', fullName: 'مواطن تجريبي', phone: '0550000001', email: 'demo@example.com', address: 'حي السلام', status: 'active' }) });
for (const u of seedUsers) db.records.push({ collection: 'users', id: u.id, updated_at: 1, rev: 1, data: JSON.stringify(u) });

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

async function call(path, { body, ip, cookie, method } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip || '10.9.0.1' };
  if (cookie) headers.cookie = cookie;
  const req = new Request('http://localhost' + path, {
    method: method || 'POST',
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {})
  });
  const res = await worker.fetch(req, env, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return {
    status: res.status,
    data: data,
    error: String((data && data.error) || ''),
    code: (data && data.code) || null,
    cookie: String(res.headers.get('set-cookie') || '').split(';')[0]
  };
}

// ═══ 1) الدخول بكلمة البذرة المعروفة يُرفض لكل حساب بذرة خارج العرض ═══
const portals = { admin: 'staff', citizen: 'citizen', mayor: 'staff', tech: 'staff' };
for (const u of seedUsers) {
  const res = await call('/api/login', {
    body: { username: u.username, password: '123456', portal: portals[u.username] },
    ip: '10.9.0.' + (seedUsers.indexOf(u) + 2)
  });
  check('حساب البذرة ' + u.username + ' لا يدخل خارج العرض بالكلمة المعروفة (403 بلا جلسة)',
    res.status === 403 && /للتجريب فقط/.test(res.error) && !res.data.session && !/^sawt_session=/.test(res.cookie));
}

// ═══ 2) جلسة قديمة لحساب بذرة تُسقط خارج العرض ═══
// جلسة مُصدَرة من داخل وضع العرض لقاعدة الاختبار نفسها ثم تُستعمل في بيئة حقيقية
const demoDb = createFakeDb();
for (const u of seedUsers) demoDb.records.push({ collection: 'users', id: u.id, updated_at: 1, rev: 1, data: JSON.stringify(u) });
demoDb.records.push({ collection: 'citizens', id: 'cit-demo', updated_at: 1, rev: 1, data: JSON.stringify({ id: 'cit-demo', fullName: 'مواطن تجريبي', phone: '0550000001', email: 'demo@example.com', address: 'حي السلام', status: 'active' }) });
const demoEnv = { DB: demoDb, AUTH_SECRET, DEMO_MODE: '1', DEMO_RESET_TOKEN: 'owner-token-for-close-test' };
async function callDemo(path, { body, ip, cookie, method } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip || '10.9.1.1' };
  if (cookie) headers.cookie = cookie;
  const req = new Request('http://localhost' + path, {
    method: method || 'POST',
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {})
  });
  const res = await worker.fetch(req, demoEnv, {});
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data: data, error: String((data && data.error) || ''), cookie: String(res.headers.get('set-cookie') || '').split(';')[0] };
}
const demoCitizenLogin = await callDemo('/api/login', {
  body: { username: 'citizen', password: '123456', portal: 'citizen' }, ip: '10.9.1.2'
});
check('في وضع العرض حساب البذرة citizen يدخل كالمعتاد (200 بجلسة)',
  demoCitizenLogin.status === 200 && !!demoCitizenLogin.data.session && /^sawt_session=/.test(demoCitizenLogin.cookie));
// الكوكي نفسها في بيئة الاستعمال الحقيقي على القاعدة الحية نفسها: تُسقط
const prodEnvSameDb = { DB: db, AUTH_SECRET };
const prodSessionReq = new Request('http://localhost/api/session', {
  method: 'GET', headers: { cookie: demoCitizenLogin.cookie }
});
const prodSessionRes = await worker.fetch(prodSessionReq, prodEnvSameDb, {});
const prodSessionData = await prodSessionRes.json().catch(function () { return null; });
check('جلسة البذرة القديمة في بيئة حقيقية تُسقط (200 بلا جلسة)',
  prodSessionRes.status === 200 && prodSessionData && prodSessionData.ok === false && prodSessionData.code === 'UNAUTHENTICATED');

// ═══ 3) الحساب الحقيقي العادي يدخل ويغيّر كلمة المرور كالمعتاد ═══
const realAccount = {
  fullName: 'مواطن حقيقي للفحص', username: 'real.citizen.test', phone: '0661234567',
  email: 'real.citizen.test@example.com', password: 'secret123', address: 'حي 8 ماي'
};
const reg = await call('/api/register', { body: realAccount, ip: '10.9.2.1' });
// خارج العرض التسجيل يُنشئ طلبًا معلّقًا بلا جلسة؛ الدخول يحتاج اعتماد المدير.
// نفعّل السجل مباشرة كما يفعل المدير عند الاعتماد، ثم يدخل بكلمة مروره.
const realRow = db.records.find(function (r) { return r.collection === 'users' && JSON.parse(r.data).username === 'real.citizen.test'; });
if (realRow) {
  const rec = JSON.parse(realRow.data);
  rec.isActive = true; rec.status = 'active';
  realRow.data = JSON.stringify(rec);
}
const realLogin = await call('/api/login', {
  body: { username: 'real.citizen.test', password: 'secret123', portal: 'citizen' }, ip: '10.9.2.2'
});
check('الحساب الحقيقي العادي يدخل بكلمة مروره خارج العرض (200 بجلسة)',
  realLogin.status === 200 && !!realLogin.data.session && /^sawt_session=/.test(realLogin.cookie));
const realSession = await call('/api/session', { cookie: realLogin.cookie, method: 'GET' });
check('جلسة الحساب الحقيقي تبقى صالحة على /api/session',
  realSession.status === 200 && realSession.data.ok === true && !!realSession.data.session);
const changePw = await call('/api/change-password', {
  cookie: realLogin.cookie,
  body: { currentPassword: 'secret123', newPassword: 'secret456' }, ip: '10.9.2.3'
});
check('الحساب الحقيقي يغيّر كلمة المرور بنجاح خارج العرض (200)',
  changePw.status === 200 && changePw.data.ok === true);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
