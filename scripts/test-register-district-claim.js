/* فحص التسجيل المعلّق واعتماد رئيس الحي (بلا D1 حقيقية وبلا شبكة):
   1) التسجيل يُنشئ طلبًا معلّقًا: 200 pending، بلا جلسة ولا كوكي، ولا يحجز حيًّا.
   2) الدخول قبل الاعتماد 403 PENDING_APPROVAL، والإشعار يصل مدير النظام وحده.
   3) طلبان للحي نفسه يُقبلان معلّقين؛ الحي الفعّال وحده يرفض تسجيلًا جديدًا.
   4) الاعتماد محصور بمدير النظام، ويحجز الحي ذرّيًا ويُفعّل الدخول.
   5) اعتماد الطلب الثاني لنفس الحي 409، والرفض يبقي السجل ولا يمسّ الحي.
   6) الطلب المرفوض يُعاد تقديمه بعد تصحيح بياناته: السجل نفسه معلّقًا، وقيد الرفض بقي.
   7) اعتماد حساب غير معلّق 400، ومعرّف مجهول 404.
   8) فشل حفظ الطلب يُبلَّغ بلا أثر ولا حجز.
   القاعدة الوهمية المشتركة: scripts/fake-d1.js. */
import worker, { __google, DEFAULT_DISTRICTS } from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';

const { hashPassStrong } = __google;
const AUTH_SECRET = 'test-auth-secret-1234567890';

const db = createFakeDb();
const env = { DB: db, AUTH_SECRET };

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

async function call(path, { body, ip, cookie } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip || '10.0.0.1' };
  if (cookie) headers.cookie = cookie;
  const req = new Request('http://localhost' + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {})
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
function districtKeys() {
  return [...db.meta.keys()].filter(function (key) { return String(key).indexOf('district:') === 0; });
}

// مدير النظام ورئيس حي فعّال يُزرعان مباشرة (التسجيل لا يُنشئ موظفين)
async function seedUser(id, username, role, fullName) {
  const user = {
    id: id, username: username, fullName: fullName, role: role,
    passwordHash: await hashPassStrong('secret123'), isActive: true,
    createdAt: new Date().toISOString()
  };
  db.records.push({ collection: 'users', id: id, updated_at: Date.now(), rev: 0, data: JSON.stringify(user) });
  return user;
}
await seedUser('u-admin', 'admin.test', 'admin', 'مدير النظام');
await seedUser('u-mayor', 'mayor.test', 'mayor', 'رئيس حي قائم');

const DIST = DEFAULT_DISTRICTS[7];
const DIST_B = DEFAULT_DISTRICTS[8];
function applicant(n, address) {
  return {
    fullName: 'مقدّم الطلب ' + n,
    username: 'applicant' + n + '.test',
    phone: '055000000' + n,
    email: 'applicant' + n + '@example.com',
    address: address,
    password: 'secret123'
  };
}

// 1. طلبان للحي نفسه: التسجيل ينتج طلبًا معلّقًا بلا جلسة ولا حجز حي
const first = applicant(1, DIST);
const second = applicant(2, DIST);
const reg = await call('/api/register', { body: first, ip: '10.0.0.1' });
const citizen1 = stored('citizens', function (c) { return c.email === first.email; });
const user1 = stored('users', function (u) { return u.username === first.username; });
check('التسجيل يعيد 200 معلّقًا بلا جلسة ولا كوكي',
  reg.status === 200 && reg.data.ok === true && reg.data.pending === true &&
  !reg.data.session && !reg.cookie);
check('الطلب يُحفظ معلّقًا وغير فعّال',
  !!citizen1 && citizen1.status === 'pending' &&
  !!user1 && user1.status === 'pending' && user1.isActive === false);
check('التسجيل لا يحجز حيًّا', districtKeys().length === 0);
check('إشعار الطلب يصل مدير النظام وحده',
  !!stored('notifications', function (n) { return n.userId === 'u-admin' && /طلب تسجيل/.test(n.message); }) &&
  !stored('notifications', function (n) { return n.userId === 'u-mayor'; }));

const regSecond = await call('/api/register', { body: second, ip: '10.0.0.2' });
const user2 = stored('users', function (u) { return u.username === second.username; });
check('طلب ثانٍ للحي نفسه يُقبل معلّقًا',
  regSecond.status === 200 && !!user2 && user2.status === 'pending' && districtKeys().length === 0);

// 2. الدخول قبل الاعتماد
const loginPending = await call('/api/login', { body: { username: first.username, password: 'secret123', portal: 'citizen' } });
check('الدخول قبل الاعتماد يُرفض بـ403 PENDING_APPROVAL',
  loginPending.status === 403 && loginPending.code === 'PENDING_APPROVAL' && !loginPending.cookie);

// 3. الاعتماد محصور بمدير النظام
const adminCookie = (await call('/api/login', { body: { username: 'admin.test', password: 'secret123', portal: 'staff' } })).cookie;
const mayorCookie = (await call('/api/login', { body: { username: 'mayor.test', password: 'secret123', portal: 'staff' } })).cookie;
const approveByMayor = await call('/api/admin/mayor-applications/approve', {
  body: { userId: user1.id }, cookie: mayorCookie
});
check('الاعتماد بجلسة غير مدير يُرفض بـ403', approveByMayor.status === 403 && /مدير النظام/.test(approveByMayor.error));
check('الحساب بقي معلّقًا بعد المحاولة المرفوضة',
  stored('users', function (u) { return u.id === user1.id; }).status === 'pending');

// 4. الاعتماد الناجح: حجز الحي + تفعيل الدخول
// انزياح زمني بميلي‌ثوانٍ بين createdAt وupdated_at (كما في D1 الحقيقية): بلا updatedAt
// في سجل الاعتماد ترفض عبارة UPSERT الكتابة بصمت ويبقى الحساب معلّقًا مع حجز حيًّا.
[['users', user1.id], ['citizens', user1.citizenId]].forEach(function (pair) {
  const row = db.records.find(function (r) { return r.collection === pair[0] && r.id === pair[1]; });
  row.updated_at = Date.parse(user1.createdAt) + 5;
});
// ونسخة منشورة أعلى من أعلى سجل (حذف أحدث سجل مثلًا): الكتابة الجديدة يجب أن تتجاوزها
// وإلا اعتبرها العملاء مقروءة فلا يصلهم التغيير أبدًا.
db.meta.set('rev', '50');
const approved = await call('/api/admin/mayor-applications/approve', { body: { userId: user1.id }, cookie: adminCookie });
const activeUser = stored('users', function (u) { return u.id === user1.id; });
const activeCitizen = stored('citizens', function (c) { return c.id === citizen1.id; });
check('الاعتماد ينجح ويُفعّل الحساب', approved.status === 200 && approved.data.approved === true &&
  activeUser.status === 'active' && activeUser.isActive === true && activeCitizen.status === 'active');
check('الحي حُجز لصاحب الطلب لحظة الاعتماد', db.meta.get('district:' + DIST) === citizen1.id);
const approvedLog = stored('audit', function (e) { return e.action === 'mayor_application_approved'; });
check('سجل التدقيق يحفظ الاعتماد: من قرّر ومتى وعلى أي حي',
  !!approvedLog && approvedLog.userId === 'u-admin' && approvedLog.district === DIST &&
  approvedLog.applicantId === user1.id && !!Date.parse(approvedLog.timestamp));
check('رقم نسخة الاعتماد يتجاوز المنشور فيصل للعملاء',
  Number(db.meta.get('rev')) > 50 &&
  Number(db.records.find(function (r) { return r.collection === 'users' && r.id === user1.id; }).rev) > 50);
const loginActive = await call('/api/login', { body: { username: first.username, password: 'secret123', portal: 'citizen' } });
check('الدخول يُفتح بعد الاعتماد', loginActive.status === 200 && /^sawt_session=/.test(loginActive.cookie));
const regAfterActive = await call('/api/register', { body: applicant(9, DIST), ip: '10.0.0.9' });
check('الحي الذي صار له رئيس يرفض طلبًا جديدًا بـ409',
  regAfterActive.status === 409 && /له رئيس مسجّل/.test(regAfterActive.error));

// 5. اعتماد الطلب الثاني للحي نفسه يُرفض، ثم الرفض يبقي السجل
const approveSecond = await call('/api/admin/mayor-applications/approve', { body: { userId: user2.id }, cookie: adminCookie });
check('اعتماد طلب ثانٍ للحي المحجوز يُرفض بـ409',
  approveSecond.status === 409 && /صار له رئيس/.test(approveSecond.error));
check('الحي بقي لصاحبه والطلب الثاني معلّق',
  db.meta.get('district:' + DIST) === citizen1.id &&
  stored('users', function (u) { return u.id === user2.id; }).status === 'pending');

const rejected = await call('/api/admin/mayor-applications/reject', {
  body: { userId: user2.id, reason: 'بيانات غير مطابقة' }, cookie: adminCookie
});
const rejectedUser = stored('users', function (u) { return u.id === user2.id; });
check('الرفض ينجح ويُبقي السجل',
  rejected.status === 200 && rejected.data.rejected === true &&
  !!rejectedUser && rejectedUser.status === 'rejected' && rejectedUser.isActive === false &&
  !!stored('citizens', function (c) { return c.id === user2.citizenId && c.status === 'rejected'; }));
check('الرفض لا يحرّر ولا يغيّر حجز الحي', db.meta.get('district:' + DIST) === citizen1.id);
const rejectedLog = stored('audit', function (e) { return e.action === 'mayor_application_rejected'; });
check('سجل التدقيق يحفظ الرفض وسببه وصاحبه',
  !!rejectedLog && rejectedLog.userId === 'u-admin' && rejectedLog.district === DIST &&
  rejectedLog.applicantId === user2.id && rejectedLog.reason === 'بيانات غير مطابقة' &&
  !!Date.parse(rejectedLog.timestamp));
const rejectNote = stored('notifications', function (n) { return n.userId === user2.id; });
check('إشعار الرفض يصل لصاحب الطلب بسببه',
  !!rejectNote && /بيانات غير مطابقة/.test(String(rejectNote.message || '')) && rejectNote.read === false);
const loginRejected = await call('/api/login', { body: { username: second.username, password: 'secret123', portal: 'citizen' } });
check('الدخول بعد الرفض 403 REJECTED',
  loginRejected.status === 403 && loginRejected.code === 'REJECTED' && !loginRejected.cookie);
check('رسالة الرفض تحمل سبب الرفض لصاحبه', loginRejected.data.reason === 'بيانات غير مطابقة');

// 6. إعادة تقديم الطلب المرفوض بعد تصحيح البيانات: السجل نفسه والأثر محفوظ
const resubmit = applicant(2, DIST_B);
resubmit.fullName = 'المقدّم المصحّح';
const resub = await call('/api/register', { body: resubmit, ip: '10.0.0.5' });
const resubUser = stored('users', function (u) { return u.id === user2.id; });
const resubCitizen = stored('citizens', function (c) { return c.id === user2.citizenId; });
check('الطلب المرفوض يُعاد تقديمه بـ200 معلّقًا بلا جلسة ولا كوكي',
  resub.status === 200 && resub.data.pending === true && !resub.data.session && !resub.cookie);
check('إعادة التقديم تصحّح البيانات على السجل نفسه لا بسطر جديد',
  !!resubUser && resubUser.status === 'pending' && resubUser.isActive === false &&
  resubUser.fullName === 'المقدّم المصحّح' &&
  !!resubCitizen && resubCitizen.status === 'pending' && resubCitizen.address === DIST_B &&
  db.records.filter(function (r) { return r.collection === 'users' && r.id === user2.id; }).length === 1);
check('قيد الرفض السابق وسببه بقيًا في التدقيق',
  db.records.filter(function (r) {
    return r.collection === 'audit' && JSON.parse(r.data).action === 'mayor_application_rejected';
  }).length === 1 &&
  stored('audit', function (e) { return e.action === 'mayor_application_rejected'; }).reason === 'بيانات غير مطابقة');
const loginResubmitted = await call('/api/login', { body: { username: second.username, password: 'secret123', portal: 'citizen' } });
check('الدخول بعد إعادة التقديم PENDING_APPROVAL لا REJECTED',
  loginResubmitted.status === 403 && loginResubmitted.code === 'PENDING_APPROVAL');
const phoneTaken = applicant(7, DIST_B);
phoneTaken.phone = second.phone;
phoneTaken.fullName = 'شخص آخر تمامًا';
check('هاتف الطلب المعلّق يبقى محجوزًا على غيره',
  (await call('/api/register', { body: phoneTaken, ip: '10.0.0.7' })).status === 409);
const rejectAgain = await call('/api/admin/mayor-applications/reject', {
  body: { userId: user2.id, reason: 'الحي لا يطابق العنوان' }, cookie: adminCookie
});
const loginRejectedAgain = await call('/api/login', { body: { username: second.username, password: 'secret123', portal: 'citizen' } });
check('رفض ثانٍ يُضيف قيدًا جديدًا ويُعرض سببه الأحدث',
  rejectAgain.status === 200 &&
  db.records.filter(function (r) {
    return r.collection === 'audit' && JSON.parse(r.data).action === 'mayor_application_rejected';
  }).length === 2 &&
  loginRejectedAgain.code === 'REJECTED' && loginRejectedAgain.data.reason === 'الحي لا يطابق العنوان');

const nameOnly = applicant(8, DIST_B);
nameOnly.fullName = 'المقدّم المصحّح';
const nameOnlyRes = await call('/api/register', { body: nameOnly, ip: '10.0.0.8' });
check('الاسم المحفوظ في طلب مرفوض يُرفض بـ409 برسالة تُرشد لا تُغلق الباب',
  nameOnlyRes.status === 409 && /أعِد التقديم برقم الهاتف أو البريد/.test(nameOnlyRes.error));

// 7. حالات غير صالحة
const approveActive = await call('/api/admin/mayor-applications/approve', { body: { userId: user1.id }, cookie: adminCookie });
check('اعتماد حساب غير معلّق يُرفض بـ400', approveActive.status === 400 && /ليس طلبًا معلّقًا/.test(approveActive.error));
const approveUnknown = await call('/api/admin/mayor-applications/approve', { body: { userId: 'ghost' }, cookie: adminCookie });
check('معرّف مجهول 404', approveUnknown.status === 404);

// 8. فشل حفظ الطلب لا يترك أثرًا ولا يحجز شيئًا
const third = applicant(3, DIST_B);
db.failNextWrite(function (sql) { return sql.indexOf('into records') !== -1; });
const regFail = await call('/api/register', { body: third, ip: '10.0.0.3' });
check('فشل حفظ الطلب يُبلَّغ بـ500 بلا أثر',
  regFail.status === 500 && /خطأ داخلي/.test(regFail.error) &&
  !stored('users', function (u) { return u.username === third.username; }) &&
  !db.meta.has('district:' + DIST_B));

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
