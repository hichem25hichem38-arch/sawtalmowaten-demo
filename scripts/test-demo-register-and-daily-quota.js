/* فحص مسار النسخة التجريبية الجديد (بلا D1 حقيقية وبلا شبكة):
   1) رئيس حي يسجّل حسابه بنفسه في الديمو، فيحصل على جلسة فورًا.
   2) حصة اليوم في الديمو 3: تُحفظ ثلاثة طلبات ويُرفض الرابع بـ507 DAILY_LIMIT
      بلا حفظ ولا حجز، وتبقى ثلاثة حجوزات فقط.
   3) تسجيل موظف بلا مصلحة يُرفض بـ400 ولا يُنشئ حسابًا.
   4) تسجيل موظف بمصلحة من قائمة المصالح يُقبل: دور technical مرتبط بالمصلحة،
      ويستطيع الدخول من بوابة الموظفين.
   5) خارج الديمو (DEMO_MODE غير مضبوط) تسجيل الموظف يُرفض بـ403.
   القاعدة الوهمية المشتركة: scripts/fake-d1.js. */
import worker, { DEFAULT_DISTRICTS } from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const AUTH_SECRET = 'test-auth-secret-1234567890';
const DEMO_DAILY_LIMIT = 3;               // DEMO_DAILY_LIMIT في الـWorker
const DEPARTMENT = 'المياه';              // من DEPARTMENTS

const db = createFakeDb();
const OWNER_KEY = 'owner-test-token-9f2c';
const env = { DB: db, AUTH_SECRET, DEMO_MODE: '1', DEMO_RESET_TOKEN: OWNER_KEY };

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

async function call(path, { body, ip, cookie, method } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip || '10.2.0.1' };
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

function stored(collection, predicate) {
  return db.records
    .filter(function (r) { return r.collection === collection; })
    .map(function (r) { return JSON.parse(r.data); })
    .filter(predicate)[0] || null;
}
function countOf(collection) {
  return db.records.filter(function (r) { return r.collection === collection; }).length;
}

function account(n, extra) {
  return Object.assign({
    fullName: 'مستخدم التجربة ' + n,
    username: 'demo' + n + '.test',
    phone: '0660' + String(100000 + n),
    email: 'demo' + n + '@example.com',
    password: 'secret123'
  }, extra || {});
}

// ═══ 1) رئيس حي يسجّل بنفسه في الديمو ═══
const mayorAccount = account(1, { address: DEFAULT_DISTRICTS[0] });
const regMayor = await call('/api/register', { body: mayorAccount, ip: '10.2.0.1' });
check('تسجيل رئيس الحي في الديمو ينجح بكوكي جلسة بلا انتظار اعتماد',
  regMayor.status === 200 && regMayor.data.ok === true && !regMayor.data.pending &&
  !!regMayor.data.session && /^sawt_session=/.test(regMayor.cookie));
check('حساب رئيس الحي محفوظ فعّالًا بدور citizen',
  !!stored('users', function (u) { return u.username === mayorAccount.username && u.role === 'citizen' && u.isActive === true; }));

const session = (regMayor.data && regMayor.data.session) || {};
const citizenCookie = regMayor.cookie;
const state = await call('/api/state?since=0', { cookie: citizenCookie, method: 'GET' });
const generation = state.data && state.data.generation;
check('حالة العميل تعيد جيل البيانات اللازم للرفع في الديمو',
  state.status === 200 && !!generation);

// ═══ 2) حصة اليوم 3 طلبات، والرابع يُرفض ═══
// معرّفات مستقلة عن طلبي البذرة (c-demo-1 وc-demo-2) فلا يُخدع الفحص بوجودهما
function complaintId(n) { return 'c-quota-' + n; }
// طلبات صاحب الحساب وحده (البذرة تحمل طلبين لمواطن تجريبي آخر)
function ownComplaints() {
  return db.records
    .filter(function (r) { return r.collection === 'complaints'; })
    .map(function (r) { return JSON.parse(r.data); })
    .filter(function (c) { return c.citizenId === session.citizenId; });
}
function complaint(n) {
  return {
    id: complaintId(n),
    type: 'water',
    description: 'طلب تجريبي رقم ' + n,
    priority: 'normal',
    status: 'new',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: session.userId,
    citizenId: session.citizenId
  };
}
async function pushComplaint(n) {
  return call('/api/push', {
    cookie: citizenCookie,
    body: { collections: { complaints: [complaint(n)] }, generation: generation }
  });
}

const saved = [];
for (let n = 1; n <= DEMO_DAILY_LIMIT; n += 1) saved.push(await pushComplaint(n));
check('ثلاثة طلبات متتالية تُحفظ في الديمو',
  saved.every(function (r, i) {
    return r.status === 200 && r.data.ok === true &&
      (r.data.accepted || []).some(function (a) { return a.collection === 'complaints' && a.id === complaintId(i + 1); });
  }));
check('الطلبات الثلاثة موجودة فعلًا في القاعدة بمرجع ومصلحة',
  ownComplaints().length === DEMO_DAILY_LIMIT &&
    [1, 2, 3].every(function (n) {
      return !!stored('complaints', function (c) { return c.id === complaintId(n) && !!c.referenceNo && c.department === DEPARTMENT; });
    }));

const fourth = await pushComplaint(4);

check('الطلب الرابع يُرفض بـ507 DAILY_LIMIT بحدّ 3',
  fourth.status === 507 && fourth.code === 'DAILY_LIMIT' &&
  fourth.data.limit === DEMO_DAILY_LIMIT && fourth.data.scope === 'day');
check('الطلب المرفوض لم يُحفظ ولم يفز بحجز إضافي',
  !stored('complaints', function (c) { return c.id === complaintId(4); }) &&
  ownComplaints().length === DEMO_DAILY_LIMIT &&
  countOf('daily_claims') === DEMO_DAILY_LIMIT);
check('إشعار الرفض يصل لصاحب الحساب',
  !!stored('notifications', function (note) {
    return note.userId === session.userId && /الحصة اليومية/.test(String(note.message || ''));
  }));

// ═══ 2ب) نافذة التجربة: حساب أُنشئ قبل أكثر من 5 أيام لا يقدّم طلبًا ═══
const oldAccount = account(6, { address: DEFAULT_DISTRICTS[1] });
const regOld = await call('/api/register', { body: oldAccount, ip: '10.2.0.7' });
const oldUser = stored('users', function (u) { return u.username === oldAccount.username; });
const oldRow = db.records.find(function (r) { return r.collection === 'users' && r.id === oldUser.id; });
oldUser.createdAt = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
oldRow.data = JSON.stringify(oldUser);
const oldPush = await call('/api/push', {
  cookie: regOld.cookie,
  body: {
    collections: { complaints: [Object.assign(complaint(7), {
      id: 'c-quota-old',
      createdBy: regOld.data.session.userId,
      citizenId: regOld.data.session.citizenId
    })] },
    generation: generation
  }
});
check('حساب أقدم من 5 أيام يُرفض بـ403 TRIAL_ENDED',
  oldPush.status === 403 && oldPush.code === 'TRIAL_ENDED' && oldPush.data.limit === 0 &&
  !!oldPush.data.trialEndsAt);
check('طلب الحساب المنتهي لم يُحفظ ولم يفز بحجز',
  !stored('complaints', function (c) { return c.id === 'c-quota-old'; }) &&
  countOf('daily_claims') === DEMO_DAILY_LIMIT &&
  !!stored('notifications', function (note) {
    return note.userId === regOld.data.session.userId && /انتهت مدة التجربة/.test(String(note.message || ''));
  }));

// ═══ 3) موظف بلا مصلحة: رفض بلا حساب ═══
const noDepartment = account(2, { accountType: 'employee', department: '' });
const regNoDepartment = await call('/api/register', { body: noDepartment, ip: '10.2.0.2' });
check('تسجيل موظف بلا مصلحة يُرفض بـ400',
  regNoDepartment.status === 400 && /يرجى اختيار المصلحة/.test(regNoDepartment.error));
check('الموظف المرفوض لم يُنشأ له حساب ولا جلسة',
  !regNoDepartment.data.session && !regNoDepartment.cookie &&
  !stored('users', function (u) { return u.username === noDepartment.username; }));

// ═══ 4) موظف بمصلحة من القائمة: قبول وربط ═══
const employeeAccount = account(3, { accountType: 'employee', department: DEPARTMENT });
const regEmployee = await call('/api/register', { body: employeeAccount, ip: '10.2.0.3' });
const employee = stored('users', function (u) { return u.username === employeeAccount.username; });
check('تسجيل موظف بمصلحة يُقبل ويعيد جلسة',
  regEmployee.status === 200 && regEmployee.data.ok === true &&
  !!regEmployee.data.session && /^sawt_session=/.test(regEmployee.cookie));
check('حساب الموظف بدور technical مرتبط بالمصلحة المختارة',
  !!employee && employee.role === 'technical' && employee.department === DEPARTMENT &&
  employee.status === 'active' && employee.isActive === true && !employee.citizenId);
check('جلسة الموظف تحمل الدور والمصلحة',
  regEmployee.data.session.role === 'technical' && regEmployee.data.session.department === DEPARTMENT);
const employeeLogin = await call('/api/login', {
  body: { username: employeeAccount.username, password: 'secret123', portal: 'employee' },
  ip: '10.2.0.4'
});
check('الموظف يدخل بوابة الموظفين بكلمة مروره',
  employeeLogin.status === 200 && !!employeeLogin.data.session &&
  employeeLogin.data.session.role === 'technical' && /^sawt_session=/.test(employeeLogin.cookie));
check('مصلحة غير موجودة في القائمة تُرفض بـ400',
  (await call('/api/register', {
    body: account(4, { accountType: 'employee', department: 'مصلحة غير موجودة' }),
    ip: '10.2.0.5'
  })).status === 400);

// ═══ 5) خارج الديمو: تسجيل الموظف ممنوع ═══
const prodEnv = { DB: createFakeDb(), AUTH_SECRET };
const prodReq = new Request('http://localhost/api/register', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.2.0.6' },
  body: JSON.stringify(account(5, { accountType: 'employee', department: DEPARTMENT }))
});
const prodRes = await worker.fetch(prodReq, prodEnv, {});
const prodData = await prodRes.json().catch(function () { return null; });
check('خارج الديمو تسجيل الموظف يُرفض بـ403',
  prodRes.status === 403 && /مدير النظام/.test(String((prodData && prodData.error) || '')));

// ═══ 6) حسابات البذرة (الدليل) لا تنتهي نافذتها ═══
const seedLogin = await call('/api/login', {
  body: { username: 'citizen', password: '123456', portal: 'citizen' }, ip: '10.2.0.8'
});
const seedUser = stored('users', function (u) { return u.username === 'citizen'; });
// نُقدّم تاريخ إنشاء الحساب 40 يومًا: حساب زائر كان يُقفل بعد 5 أيام
seedUser.createdAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
const seedRow = db.records.find(function (r) { return r.collection === 'users' && r.id === seedUser.id; });
seedRow.data = JSON.stringify(seedUser);
const seedPush = await call('/api/push', {
  cookie: seedLogin.cookie,
  body: {
    collections: { complaints: [Object.assign(complaint(9), {
      id: 'c-quota-seed',
      createdBy: seedLogin.data.session.userId,
      citizenId: seedLogin.data.session.citizenId
    })] },
    generation: generation
  }
});
check('حساب الدليل citizen يبقى قادرًا على الإرسال بعد 40 يومًا',
  seedLogin.status === 200 && seedUser.id.indexOf('u-demo-') === 0 &&
  seedPush.status === 200 && seedPush.data.ok === true &&
  !!stored('complaints', function (c) { return c.id === 'c-quota-seed'; }));

// ══ 7) زائر دخل بحساب admin لا يحذف شيئًا في الديمو ═══
// أولًا: كلمة المرور التجريبية لا تفتح حساب مدير النظام
const visitorAdminLogin = await call('/api/login', {
  body: { username: 'admin', password: '123456', portal: 'console' }, ip: '10.2.1.9'
});
check('الزائر لا يدخل باسم admin بكلمة 123456 في الديمو',
  visitorAdminLogin.status === 401 && !visitorAdminLogin.cookie);
// المالك وحده يدخل بالرمز السري
const adminLogin = await call('/api/login', {
  body: { username: 'admin', password: OWNER_KEY, portal: 'console' }, ip: '10.2.0.9'
});
const deleteTargets = [['users', 'u-demo-tech'], ['citizens', 'cit-demo'], ['complaints', 'c-demo-1']];
const deleteResults = [];
for (const target of deleteTargets) {
  deleteResults.push(await call('/api/delete-record', {
    cookie: adminLogin.cookie,
    body: { collection: target[0], id: target[1] }
  }));
}
check('حذف الحسابات والطلبات مرفوض في الديمو بـ403 DEMO_NO_DELETE',
  adminLogin.status === 200 &&
  deleteResults.every(function (r) { return r.status === 403 && r.code === 'DEMO_NO_DELETE'; }));
check('السجلات الثلاثة بقيت في القاعدة بعد محاولات الحذف',
  !!stored('users', function (u) { return u.id === 'u-demo-tech'; }) &&
  !!stored('citizens', function (c) { return c.id === 'cit-demo'; }) &&
  !!stored('complaints', function (c) { return c.id === 'c-demo-1'; }));
const purgeTry = await call('/api/archive/purge', { cookie: adminLogin.cookie, body: { ids: ['c-demo-2'] } });
check('الحذف النهائي بعد الأرشفة مرفوض أيضًا في الديمو',
  purgeTry.status === 403 && purgeTry.code === 'DEMO_NO_DELETE' &&
  !!stored('complaints', function (c) { return c.id === 'c-demo-2'; }));

// ══ 8) زر «الدخول كزائر تجريبي»: حساب خاص لكل زائر وحصة يوم خاصة ═══
const guestA = await call('/api/demo/guest', { body: {}, ip: '10.3.0.1' });
const guestB = await call('/api/demo/guest', { body: {}, ip: '10.3.0.2' });
check('زر الزائر التجريبي ينشئ حسابًا خاصًا ويعيد كوكي جلسة',
  guestA.status === 200 && guestA.data.ok === true &&
  /^sawt_session=/.test(guestA.cookie) &&
  !!guestA.data.session && guestA.data.session.role === 'citizen' && !!guestA.data.session.citizenId);
check('كل زائر يحصل على بطاقة مواطن مستقلة',
  !!guestB.data.session && guestB.data.session.citizenId !== guestA.data.session.citizenId &&
  guestB.data.session.userId !== guestA.data.session.userId);
check('حساب الزائر محفوظ بالاسم guest- وبطاقته في القاعدة',
  !!stored('users', function (u) {
    return u.id === guestA.data.session.userId && String(u.username).indexOf('guest-') === 0 &&
      u.role === 'citizen' && u.isActive === true;
  }) &&
  !!stored('citizens', function (c) { return c.id === guestA.data.session.citizenId && c.status === 'active'; }));
const guestPush = await call('/api/push', {
  cookie: guestA.cookie,
  body: {
    collections: { complaints: [Object.assign(complaint(11), {
      id: 'c-guest-1',
      createdBy: guestA.data.session.userId,
      citizenId: guestA.data.session.citizenId
    })] },
    generation: generation
  }
});
check('زائر تجريبي يرسل طلبه بنجاح رغم استهلاك حساب citizen حصته',
  guestPush.status === 200 && guestPush.data.ok === true &&
  !!stored('complaints', function (c) {
    return c.id === 'c-guest-1' && !!c.referenceNo && c.citizenId === guestA.data.session.citizenId;
  }));
const guestProdRes = await worker.fetch(
  new Request('http://localhost/api/demo/guest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }),
  { DB: createFakeDb(), AUTH_SECRET },
  {}
);
check('خارج الديمو /api/demo/guest يعيد 404 بلا إنشاء حساب', guestProdRes.status === 404);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
