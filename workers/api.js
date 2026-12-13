/* ═══════════════════════════════════════════════════════════════
   منصة صوت المواطن — Worker للاستضافة السحابية
   يخدم الصفحات (assets) ويحفظ الطلبات والإشعارات في قاعدة D1.

   الحماية: تسجيل دخول حقيقي على الخادم بجلسة موقّعة (HMAC) في
   كوكي HttpOnly. /api/state لا يرجع إلا ما يحق للدور رؤيته،
   و/api/push يرفض أي تعديل خارج صلاحية صاحب الجلسة.

   المسارات: /api/health  /api/login  /api/logout  /api/session
             /api/register  /api/state?since=  /api/push  /api/export
             /api/migrate-attachments  /api/cleanup-orphan-files
             /api/change-password
   ═══════════════════════════════════════════════════════════════ */

const COLLECTIONS = ['complaints', 'citizens', 'users', 'audit', 'notifications'];

// ═══════════════════════════════════════════════════════════════
// Feature flag: Google Sign-In (login / registration / account linking).
// Set to true to re-enable Google auth. Single switch — touches nothing else.
// ═══════════════════════════════════════════════════════════════
const GOOGLE_AUTH_ENABLED = false;

// ═══════════════════════════════════════════════════════════════
// Feature flag: النسخة التجريبية (Demo).
// تُفعَّل بمتغيّر البيئة DEMO_MODE=1 وحده؛ بلا ضبطه لا يتغيّر الإنتاج.
// عند التفعيل: تسجيل معتمد فورًا + حسابات وبيانات تجريبية + لافتة في الصفحات.
// ═══════════════════════════════════════════════════════════════
function isDemo(env) {
  return String((env && env.DEMO_MODE) || '') === '1';
}

const TYPE_DEPARTMENT = {
  environment: 'البيئة', security: 'الأمن', roads: 'الطرقات', electricity_gas: 'الكهرباء والغاز',
  water: 'المياه', health: 'الصحة', education: 'التعليم', transport: 'النقل',
  infrastructure: 'البنية التحتية', other: 'أخرى'
};
// قائمة المصالح المعروضة في الموقع — يُختار منها نوع مصلحة حساب الموظف في النسخة التجريبية
const DEPARTMENTS = ['البيئة', 'الأمن', 'الطرقات', 'الكهرباء والغاز', 'المياه', 'الصحة', 'التعليم', 'النقل', 'البنية التحتية', 'أخرى'];
// النسخة التجريبية: رئيس الحي يجرّب 3 طلبات في اليوم، ولمدة 5 أيام من إنشاء الحساب
const DEMO_DAILY_LIMIT = 3;
const DEMO_TRIAL_DAYS = 5;
// حسابات البذرة (الدليل) تحمل هذه البادئة في معرّفها، فتميّزها عن حسابات الزوار
const DEMO_SEED_ID_PREFIX = 'u-demo-';
// حصة اليوم: طلب واحد في الإنتاج، وثلاثة في النسخة التجريبية
function dailyComplaintLimit(env) { return isDemo(env) ? DEMO_DAILY_LIMIT : 1; }
// نافذة التجربة تخصّ الحسابات التي ينشئها الزوار وحدها؛ حسابات الدليل تبقى
// صالحة حتى تصفير النسخة التجريبية، فلا يتعطّل الدليل بعد خمسة أيام.
function isDemoSeedUser(user) {
  return !!user && String(user.id || '').indexOf(DEMO_SEED_ID_PREFIX) === 0;
}
// كائن الجلسة يحمل المعرف في userId لا id، فحساب الجلسة يُقرأ من هناك.
function isDemoSeedSession(session) {
  return !!session && String(session.userId || '').indexOf(DEMO_SEED_ID_PREFIX) === 0;
}
// حسابات البذرة التجريبية تعمل في وضع العرض وحده: معرفاتها موجودة في أي قاعدة
// نُسخت أو زُرعت خطأً، فخارج العرض تُرفض عند الدخول وعند إصدار أي جلسة جديدة
// مهما كانت كلمة المرور، ولا تبقى صالحة جلسة قديمة لها.
function demoSeedBlocked(env, user) {
  return !isDemo(env) && (isDemoSeedUser(user) || isDemoSeedSession(user));
}
// نهاية التجربة: خمسة أيام من إنشاء الحساب
function demoTrialEndsAt(user) {
  const started = Date.parse(String((user && user.createdAt) || ''));
  return started > 0 ? started + DEMO_TRIAL_DAYS * 24 * 60 * 60 * 1000 : 0;
}
const MAX_BODY = 20 * 1024 * 1024;
// حدود مرفقات الطلب: تُفرض على الخادم فلا يمكن تجاوزها بتعديل الواجهة
const ATTACHMENT_LIMITS = {
  count: 3,                    // عدد صور المرفقات في الطلب
  eachBytes: 2 * 1024 * 1024,  // حجم الصورة الواحدة (قبل التخزين)
  totalBytes: 5 * 1024 * 1024  // مجموع صور الطلب
};
// مساحات الخطة المجانية: D1 = 100 م.ب تقريبًا، R2 = 1 غ.ب
const STORAGE_QUOTAS = { d1: 100000000, r2: 1000000000 };
// مجموعات النسخة الاحتياطية: لا تشمل الحسابات (تجنبًا لتصدير كلمات المرور المشفّرة)
const BACKUP_COLLECTIONS = ['complaints', 'citizens', 'notifications', 'audit'];
const BACKUP_INTERVAL_DAYS = 7;            // دورة اللقطة التلقائية والتذكير
const AUTO_BACKUP_PREFIX = 'backups/';     // لقطات الخادم الأسبوعية في R2
const AUTO_BACKUP_KEEP = 4;                // نحتفظ بآخر 4 لقطات فقط
const AUTO_BACKUP_CHECK_MS = 60 * 60 * 1000; // لا نفحص الاستحقاق أكثر من مرة كل ساعة
const STORAGE_WARN_RATIO = 0.8;
const STORAGE_WARN_FILES = 500;          // عدد ملفات R2 الإرشادي
const STORAGE_CHECK_INTERVAL = 6 * 60 * 60 * 1000; // فحص دوري احتياطي
const STORAGE_MIN_INTERVAL = 30 * 1000;  // لا نكرر الفحص الكامل كل لحظة
// كل بوابة تقبل أدوارها فقط: المواطن في بوابة المواطن، الموظف في بوابة الموظفين،
// ومدير المصلحة يدخل بوابة الموظفين عند غياب الموظف، أما لوحة الإدارة فلمدير المصلحة ومدير النظام
const PORTAL_ROLES = {
  citizen: ['citizen'],
  employee: ['technical', 'mayor'],
  console: ['mayor', 'admin'],
  staff: ['mayor', 'technical', 'admin']
};
const PORTAL_HINTS = {
  citizen: 'هذه البوابة مخصّصة لرؤساء الأحياء فقط',
  employee: 'بوابة الموظفين مخصّصة للموظفين ومدير المصلحة فقط',
  console: 'لوحة الإدارة مخصّصة لمدير المصلحة ومدير النظام فقط',
  staff: 'هذه البوابة مخصّصة لموظفي المصلحة فقط'
};
const CHUNK = 20;
const SESSION_TTL = 12 * 60 * 60; // 12 ساعة
const COOKIE_NAME = 'sawt_session';
const MAX_FAILS = 8;
const FAIL_WINDOW = 15 * 60 * 1000;
const MAX_RESET_FAILS = 5;               // فشل رمز التصفير قبل القفل المؤقت
const RESET_FAIL_WINDOW = 15 * 60 * 1000; // نافذة قفل رمز التصفير

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, PRIMARY KEY (collection, id))',
  'CREATE INDEX IF NOT EXISTS idx_audit_applicant ON records (json_extract(data, \'$.applicantId\')) WHERE collection = \'audit\'',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  "INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '1')"
];

const TYPES = {
  environment: 'البيئة', security: 'الأمن', roads: 'الطرقات', electricity_gas: 'الكهرباء والغاز',
  water: 'المياه', health: 'الصحة', education: 'التعليم', transport: 'النقل',
  infrastructure: 'البنية التحتية', other: 'أخرى'
};
// أحياء المصلحة الافتراضية: المرجع الوحيد على الخادم (يستوردها server.js)،
// وللواجهة قائمة احتياطية مطابقة في assets/js/districts.js.
// المصلحة تتوفر على 40 حيًا كأقصى تقدير، ولكل حي رئيس واحد فقط
const DISTRICTS = ['حي 8 ماي', 'حي أول نوفمبر', 'حي الاستقلال', 'حي الجيلالي بونعامة', 'حي محمد بونعامة', 'حي المجاهد عماني الطيب', 'حي 60 سكن', 'حي 40 سكن', 'حي 120 سكن', 'حي 50 سكن', 'حي 80 سكن', 'حي الدرب', 'حي 20 أوت', 'حي 104 سكن', 'حي 5 جويلية', 'حي 150 سكن', 'حي 200 سكن', 'حي 300 سكن', 'حي النصر', 'حي السلام', 'حي الأمل', 'حي الفتح', 'حي الوئام', 'حي الشهداء', 'حي الزيتون', 'حي الياسمين', 'حي النخيل', 'حي الرمال', 'حي المنظر الجميل', 'حي الجامع الكبير'];
const MAX_DISTRICTS = 40;

// سقف سنوي للطلبات: تُحتسب طلبات السنة الحالية (بتوقيت UTC نفسه المستعمل
// في قاعدة «طلب واحد يوميًا») فقط، ويتجدد تلقائيًا مع بداية كل سنة دون حذف شيء.
// 15000 = 40 حيًا × 365 يومًا (أقصى استخدام ممكن) بهامش صغير.
// متغيّر البيئة MAX_COMPLAINTS_PER_YEAR يتيح تعديل الحصة دون تعديل الكود.
const MAX_COMPLAINTS_PER_YEAR = 15000;
function complaintCap(env) {
  const raw = Math.floor(Number(env && env.MAX_COMPLAINTS_PER_YEAR));
  return Number.isFinite(raw) && raw > 0 ? raw : MAX_COMPLAINTS_PER_YEAR;
}
// سنة الطلب: createdAt، وإلا updatedAt للسجلات القديمة التي لا تحمل createdAt
function complaintYearOf(record) {
  const raw = (record && (record.createdAt || record.updatedAt)) || '';
  const year = Number(String(raw).slice(0, 4));
  return Number.isFinite(year) && year >= 2000 ? year : null;
}
function complaintYearNow() { return new Date().getUTCFullYear(); }
// إحصاء طلبات سنة واحدة داخل D1 دون تحميل كل السجلات
const COUNT_YEAR_COMPLAINTS_SQL =
  "SELECT COUNT(*) AS n FROM records WHERE collection = 'complaints' " +
  "AND CAST(substr(COALESCE(json_extract(data, '$.createdAt'), json_extract(data, '$.updatedAt'), ''), 1, 4) AS INTEGER) = ?";
async function countedComplaintsThisYear(env, year) {
  const row = await env.DB.prepare(COUNT_YEAR_COMPLAINTS_SQL).bind(year).first();
  return Number(row && row.n) || 0;
}

// حجز اليوم: سجل فريد يُدرج ذرّيًا بـINSERT OR IGNORE، فيفوز طلب واحد فقط
// حتى لو قرأ طلبان متزامنان القاعدة قبل أن يُحفظ أي منهما. الحجز لسجل طلب حُذف
// يُحرَّر تلقائيًا، فحذف طلب اليوم يفتح اليوم من جديد كما كان قبل الحجز.
const DAILY_CLAIM_COLLECTION = 'daily_claims';
// مهلة سماح قصيرة لا يُحرَّر خلالها حجز طلبٌ لم يُحفظ بعد (الرفع المتزامن يحفظ
// الشكوى بعد الحجز). حذف طلب اليوم يحرّر اليوم فورًا عبر releaseDailyClaimsOf.
const CLAIM_GRACE_MS = 10 * 1000;
function dailyClaimId(ownerKey, day, slot) {
  const base = 'daily-' + String(day).replace(/-/g, '') + '-' + safeId(ownerKey);
  return Number(slot) > 1 ? base + '-s' + Number(slot) : base;
}
// الحجز صالح ليومه فقط: يُحذف كل حجز ليس ليوم الحجز الحالي (يوم سابق أو يوم
// شاذّ بسبب تغيّر الساعة) حتى لا تتراكم سجلات daily_claims في D1 بلا حدّ.
// معرّف الحجز يبدأ باليوم، فالمقارنة على العمود id بلا تحليل JSON: لا يتعثّر
// بسجل تالف ولا يُكلّف قراءة البيانات.
async function pruneDailyClaims(env, day) {
  const stampDay = String(day || '').replace(/-/g, '');
  if (!/^\d{8}$/.test(stampDay)) return;
  await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id NOT LIKE ?')
    .bind(DAILY_CLAIM_COLLECTION, 'daily-' + stampDay + '-%').run();
}
// ownerKey = معرّف الحي إن وُجد وإلا معرّف الحساب، فالحجز لكل حي لا لكل جلسة.
// limit = حصة اليوم (1 في الإنتاج، 3 في النسخة التجريبية): خانة مستقلة لكل طلب،
// فالحجز ذرّي لكل خانة ولا يتجاوز أحد الحصة حتى مع رفعين متزامنين.
// يعيد معرّف الحجز الذي فاز به الطلب، أو null إذا امتلأت الحصة.
async function claimDailySlot(env, ownerKey, day, complaintId, limit) {
  const slots = Math.max(1, Math.min(10, Math.floor(Number(limit) || 1)));
  await pruneDailyClaims(env, day);
  for (let slot = 1; slot <= slots; slot += 1) {
    const id = dailyClaimId(ownerKey, day, slot);
    const claim = { id: id, ownerKey: String(ownerKey), day: day, slot: slot, complaintId: String(complaintId), createdAt: new Date().toISOString() };
    const insert = function () {
      return env.DB.prepare(INSERT_RECORD_IGNORE)
        .bind(DAILY_CLAIM_COLLECTION, id, stamp(claim), JSON.stringify(claim)).run();
    };
    let result = await insert();
    if (result && result.meta && Number(result.meta.changes) > 0) return id;
    const row = await env.DB.prepare('SELECT data FROM records WHERE collection = ? AND id = ?')
      .bind(DAILY_CLAIM_COLLECTION, id).first();
    const previous = parseRecord(row);
    const previousId = previous && previous.complaintId ? String(previous.complaintId) : '';
    // حجز أحدث من مهلة السماح قد يكون صاحبه لم يحفظ شكواه بعد (رفعان متزامنان):
    // يُعامل كحجز قائم، وتُجرَّب الخانة التالية
    const claimAge = Date.now() - Date.parse((previous && previous.createdAt) || 0);
    if (previousId && !(claimAge >= CLAIM_GRACE_MS)) continue;
    const alive = previousId
      ? await env.DB.prepare("SELECT 1 AS ok FROM records WHERE collection = 'complaints' AND id = ?").bind(previousId).first()
      : null;
    if (previousId && alive) continue;
    // خانة حجزها طلب حُذف أو لا طلب لها: تُحرَّر وتُؤخذ من جديد
    await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?').bind(DAILY_CLAIM_COLLECTION, id).run();
    result = await insert();
    if (result && result.meta && Number(result.meta.changes) > 0) return id;
  }
  return null;
}
// حذف طلب اليوم يفتح اليوم فورًا: يُحرَّر حجزه المعلّق بدل انتظار انقضاء مهلة السماح
async function releaseDailyClaimsOf(env, complaintId) {
  const id = String(complaintId || '');
  if (!id) return;
  const rows = await env.DB.prepare('SELECT data FROM records WHERE collection = ?').bind(DAILY_CLAIM_COLLECTION).all();
  for (const row of (rows.results || [])) {
    const claim = parseRecord(row);
    if (!claim || String(claim.complaintId || '') !== id) continue;
    await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
      .bind(DAILY_CLAIM_COLLECTION, String(claim.id)).run();
  }
}
async function releaseDailyClaim(env, claimId) {
  const id = String(claimId || '');
  if (!id) return;
  await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
    .bind(DAILY_CLAIM_COLLECTION, id).run();
}

function dailyLimitMessage(limit) {
  if (limit > 1) {
    return '⛔ رُفض تقديم طلبك: سجّلت اليوم ' + limit + ' طلبات بالفعل، وهي الحصة اليومية لكل حي. ' +
      'لم يُحفظ الطلب الجديد، ويمكنك تقديم طلبات جديدة غدًا.';
  }
  return '⛔ رُفض تقديم طلبك: سجّلت اليوم طلبًا واحدًا بالفعل، ويُسمح بطلب واحد كل يوم لكل حي. ' +
    'لم يُحفظ الطلب الجديد، ويمكنك تقديم طلب جديد غدًا.';
}

// رفض موحّد لطلبات النسخة التجريبية (حصة اليوم أو نهاية مدة التجربة):
// إشعار واحد لصاحب الطلب، ثم ردّ صريح يحمل الرمز والحدّ. الفرق بين الحالتين
// في القيم وحدها (status/code/scope/limit/extra)، فلا تُكرَّر الكتابة مرتين.
async function rejectQuota(env, target, opts) {
  const owner = citizenAccountOf(await loadCollection(env, 'users'), target);
  let rev = await readRev(env);
  if (owner) {
    const note = {
      id: 'n-' + opts.noteKey + '-' + safeId(target.id) + '-' + safeId(owner.id),
      userId: owner.id,
      message: opts.message,
      complaintId: null,
      createdAt: new Date().toISOString(),
      read: false
    };
    const inserted = await env.DB.prepare(INSERT_RECORD_IGNORE)
      .bind('notifications', note.id, stamp(note), JSON.stringify(note)).run();
    if (inserted && inserted.meta && Number(inserted.meta.changes) > 0) rev = await syncRev(env);
  }
  return json(opts.status, Object.assign({
    ok: false,
    code: opts.code,
    scope: opts.scope,
    error: opts.message,
    limit: opts.limit,
    complaintId: target.id,
    rev: rev
  }, opts.extra || {}));
}

function rejectDailyLimit(env, target, day, limit) {
  const quota = Math.max(1, Math.floor(Number(limit) || 1));
  return rejectQuota(env, target, {
    status: 507,
    code: 'DAILY_LIMIT',
    scope: 'day',
    message: dailyLimitMessage(quota),
    limit: quota,
    noteKey: 'daily-' + String(day).replace(/-/g, ''),
    extra: { date: day }
  });
}

// نهاية مدة التجربة (5 أيام من إنشاء الحساب): تُقفل الطلبات الجديدة برسالة صريحة
function rejectTrialEnded(env, target, trialEndsAt) {
  return rejectQuota(env, target, {
    status: 403,
    code: 'TRIAL_ENDED',
    scope: 'trial',
    message: '⛔ رُفض تقديم طلبك: انتهت مدة التجربة (' + DEMO_TRIAL_DAYS + ' أيام من إنشاء الحساب). ' +
      'أنشئ حسابًا جديدًا لتجربة جديدة، أو تواصل مع المصلحة.',
    limit: 0,
    noteKey: 'trial',
    extra: { trialEndsAt: trialEndsAt ? new Date(trialEndsAt).toISOString() : null }
  });
}

// أسماء الأحياء قابلة للتعديل من لوحة مدير النظام: تُحفظ في meta تحت المفتاح 'districts'
// والقائمة الافتراضية أعلاه تُستعمل ما دام لم يُحفظ تعديل بعد
const DISTRICTS_META_KEY = 'districts';
const MAX_DISTRICT_NAME = 40;

function cleanDistricts(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_DISTRICTS) return null;
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const name = String(raw == null ? '' : raw).trim();
    if (!name || name.length > MAX_DISTRICT_NAME || seen.has(name)) return null;
    seen.add(name);
    out.push(name);
  }
  return out;
}

async function readDistricts(env) {
  try {
    const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(DISTRICTS_META_KEY).first();
    if (row && row.value) {
      const saved = cleanDistricts(JSON.parse(row.value));
      if (saved) return saved;
    }
  } catch (e) { /* تُستعمل القائمة الافتراضية */ }
  return DISTRICTS.slice();
}

// يُطبّق قائمة تغييرات [{from, to}] على القائمة الحالية ويعيد القائمة الجديدة
// وأسماء الأحياء المُعاد تسميتها. مشتركة مع الخادم المحلي (server.js)
// حتى تبقى قواعد التعديل والتحقق في مكان واحد.
function planDistrictChanges(prev, changes) {
  if (!Array.isArray(changes)) return { error: 'صيغة الطلب غير صحيحة' };
  const next = prev.slice();
  for (const change of changes) {
    const from = String((change && change.from) || '').trim();
    const to = String((change && change.to) || '').trim();
    const index = prev.indexOf(from);
    if (index === -1 || !to) return { error: 'اسم الحي القديم أو الجديد غير صالح' };
    next[index] = to;
  }
  const districts = cleanDistricts(next);
  if (!districts) {
    return { error: 'اسم الحي غير صالح: لا يكون فارغًا ولا مكررًا ولا يتجاوز ' + MAX_DISTRICT_NAME + ' حرفًا' };
  }
  const renames = new Map();
  prev.forEach(function (name, i) { if (districts[i] !== name) renames.set(name, districts[i]); });
  return { districts: districts, renames: renames, changed: renames.size > 0 };
}

// مرجع الحي في السجلات يبدأ باسم الحي ثم تفصيل اختياري بعد « — » كما تكتبه الواجهة.
// يُستبدل اسم الحي وحده ويبقى التفصيل كما هو، ولا تُمسّ النصوص الحرة (الوصف والملاحظات).
// يعيد { from, to, text }، أو null إذا لم يكن مرجعًا لحي أُعيدت تسميته.
function districtRenameFor(value, renames) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  for (const entry of renames) {
    if (text === entry[0]) return { from: entry[0], to: entry[1], text: entry[1] };
    if (text.indexOf(entry[0] + ' — ') === 0) {
      return { from: entry[0], to: entry[1], text: entry[1] + text.slice(entry[0].length) };
    }
  }
  return null;
}

let schemaReady = false;
const failures = new Map();
// عدّاد إنشاء الحسابات لكل عنوان IP (نافذة زمنية): يمنع تسجيل حسابات بالجملة.
// مثل failures يعيش في ذاكرة العامل الواحد، وهو سقف أوّلي لا بديل عن حدّ Cloudflare.
const signupHits = new Map();
const SIGNUP_WINDOW = 60 * 60 * 1000; // ساعة
const MAX_SIGNUPS_PER_IP = 5;
// حدّ منفصل لحسابات «زائر تجريبي»: الحساب يُنشأ بضغطة واحدة، فأكثر من خمسة
// في الساعة لكل عنوان قد يكون إساءة استعمال. المفتاح منفصل عن مفتاح التسجيل.
const MAX_GUESTS_PER_IP = 20;
function hitLimit(map, key, max, windowMs) {
  const entry = map.get(key);
  if (!entry || Date.now() - entry.first > windowMs) {
    if (map.size > 5000) map.clear();
    map.set(key, { count: 1, first: Date.now() });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}
const encoder = new TextEncoder();

/* ───────────── أدوات عامة ───────────── */
function json(status, payload, extraHeaders) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach(function (key) { headers[key] = extraHeaders[key]; });
  }
  return new Response(JSON.stringify(payload), { status: status, headers: headers });
}

function stamp(record) {
  if (!record) return 0;
  const raw = record.updatedAt || record.createdAt || record.timestamp || record.at || 0;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
}

function hashPass(value) {
  let h = 5381;
  const s = String(value || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'h' + h.toString(16);
}

/* ───────────── تخزين كلمة مرور المواطن ─────────────
   PBKDF2-SHA256 بملح عشوائي لكل حساب (60 ألف تكرار).
   التجزئة القديمة (DJB2) تُقرأ للتحقّق فقط، وتُرقّى تلقائيًا عند أول دخول ناجح،
   فلا يتعطّل أي حساب قديم ولا تُحفظ أي كلمة مرور بصيغة ضعيفة بعد اليوم. */
const PBKDF2_ITERATIONS = 60000;

function toB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function stretchPassword(value, salt, iterations) {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(String(value || '')), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' }, key, 256
  );
  return new Uint8Array(bits);
}

async function hashPassStrong(value) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await stretchPassword(value, salt, PBKDF2_ITERATIONS);
  return 'pbkdf2$' + PBKDF2_ITERATIONS + '$' + toB64url(salt) + '$' + toB64url(bits);
}

function needsRehash(stored) { return String(stored || '').indexOf('pbkdf2$') !== 0; }

async function verifyPassword(value, stored) {
  const hash = String(stored || '');
  if (hash.indexOf('pbkdf2$') !== 0) return hash !== '' && hash === hashPass(value);
  const parts = hash.split('$');
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  if (!iterations || iterations < 10000 || iterations > 1000000) return false;
  const salt = b64urlToBytes(parts[2]);
  const expected = b64urlToBytes(parts[3]);
  if (!salt || !expected) return false;
  const actual = await stretchPassword(value, salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

function normalizePhone(value) {
  let s = String(value || '').replace(/[\s\-().]/g, '');
  if (/^\+213\d{9}$/.test(s)) s = '0' + s.slice(4);
  if (/^00213\d{9}$/.test(s)) s = '0' + s.slice(5);
  return s;
}

// مفتاح مقارنة الأسماء الكاملة: يوحّد التشكيل والتطويل وهمزات الألف والتاء المربوطة
// والمسافات، حتى يُرفض تسجيل الاسم نفسه مرتين ولو كُتب بصيغة مختلفة.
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

function isValidPhone(value) { return /^0[5-7]\d{8}$/.test(normalizePhone(value)); }
function isValidEmail(value) { return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(value || '').trim()); }
function newId(prefix) { return prefix + '-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16); }
function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

// الحجم الفعلي للصورة المضمّنة (data URL) بالسنتيمترات الثنائية
function dataUrlBytes(value) {
  if (typeof value !== 'string') return 0;
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
  if (!match) return 0;
  const raw = match[1].replace(/\s/g, '');
  return Math.floor(raw.length * 3 / 4);
}

// رسالة رفض إن تجاوز الطلب حدود المرفقات، أو null إذا كان مقبولًا
function attachmentLimitError(record) {
  const list = Array.isArray(record.attachments) ? record.attachments : [];
  if (list.length > ATTACHMENT_LIMITS.count) {
    return 'الحد الأقصى ' + ATTACHMENT_LIMITS.count + ' صور مرفقة لكل طلب';
  }
  let total = 0;
  for (const att of list) {
    const size = dataUrlBytes(att && att.dataUrl);
    if (size > ATTACHMENT_LIMITS.eachBytes) {
      return 'حجم الصورة المرفقة يتجاوز ' + Math.round(ATTACHMENT_LIMITS.eachBytes / (1024 * 1024)) + ' م.ب';
    }
    total += size;
  }
  if (total > ATTACHMENT_LIMITS.totalBytes) {
    return 'مجموع صور الطلب يتجاوز ' + Math.round(ATTACHMENT_LIMITS.totalBytes / (1024 * 1024)) + ' م.ب';
  }
  const photos = [record.solution && record.solution.photo, record.resolutionPhoto];
  for (const photo of photos) {
    if (dataUrlBytes(photo) > ATTACHMENT_LIMITS.eachBytes) {
      return 'حجم صورة الحل يتجاوز ' + Math.round(ATTACHMENT_LIMITS.eachBytes / (1024 * 1024)) + ' م.ب';
    }
  }
  return null;
}

/* ───────────── مراقبة مساحة التخزين ───────────── */
// تعديل تقدير حجم/عدد ملفات R2 المخزّن في meta (يُصحّح عند كل فحص كامل)
async function bumpFileEstimate(env, bytes, files) {
  if (!bytes && !files) return;
  const items = [['r2_est_bytes', bytes], ['r2_est_files', files]];
  for (const item of items) {
    if (!item[1]) continue;
    await env.DB.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(0, CAST(value AS INTEGER) + ?) AS TEXT)"
    ).bind(item[0], String(Math.max(0, item[1])), item[1]).run();
  }
}

async function fileEstimate(env) {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM meta WHERE key IN ('r2_est_bytes', 'r2_est_files')"
  ).all();
  const out = { bytes: 0, files: 0 };
  (rows.results || []).forEach(function (row) {
    if (row.key === 'r2_est_bytes') out.bytes = Number(row.value) || 0;
    if (row.key === 'r2_est_files') out.files = Number(row.value) || 0;
  });
  return out;
}

// تقرير سريع من تقديرات الملفات دون إحصاء R2 (يُستخدم للزر والتنبيه)
async function quickReport(env, quotas) {
  const d1Row = await env.DB.prepare(
    "SELECT IFNULL(SUM(LENGTH(data) + LENGTH(collection) + LENGTH(id) + 24), 0) AS bytes FROM records"
  ).first();
  const d1 = Number(d1Row && d1Row.bytes) || 0;
  const estimate = await fileEstimate(env);
  return {
    d1Bytes: d1,
    r2Bytes: estimate.bytes,
    r2Objects: estimate.files,
    limits: { d1: quotas.d1, r2: quotas.r2 },
    ratios: {
      d1: quotas.d1 ? d1 / quotas.d1 : 0,
      r2: quotas.r2 ? estimate.bytes / quotas.r2 : 0
    },
    warnRatio: STORAGE_WARN_RATIO,
    warnFiles: STORAGE_WARN_FILES,
    estimated: true
  };
}

async function usageReport(env, quotas) {
  const d1Row = await env.DB.prepare(
    "SELECT IFNULL(SUM(LENGTH(data) + LENGTH(collection) + LENGTH(id) + 24), 0) AS bytes FROM records"
  ).first();
  const d1 = Number(d1Row && d1Row.bytes) || 0;

  let r2 = 0;
  let objects = 0;
  if (env.FILES) {
    let cursor;
    do {
      const page = await env.FILES.list(cursor ? { cursor: cursor } : {});
      for (const object of (page && page.objects) || []) {
        r2 += Number(object.size) || 0;
        objects += 1;
      }
      cursor = page && page.truncated ? page.cursor : undefined;
    } while (cursor);
    // تقدير الملفات يُصحّح على القيم الفعلية بعد كل إحصاء
    await env.DB.batch([
      env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('r2_est_bytes', ?)").bind(String(r2)),
      env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('r2_est_files', ?)").bind(String(objects))
    ]);
  }

  const limits = { d1: quotas.d1, r2: quotas.r2 };
  return {
    d1Bytes: d1,
    r2Bytes: r2,
    r2Objects: objects,
    limits: limits,
    ratios: {
      d1: limits.d1 ? d1 / limits.d1 : 0,
      r2: limits.r2 ? r2 / limits.r2 : 0
    },
    warnRatio: STORAGE_WARN_RATIO
  };
}

// ينبّه مدير المصلحة (ومدير النظام) مرة واحدة يوميًا لكل نوع تخزين عند تجاوز الحد
async function warnStorage(env, report) {
  const day = new Date().toISOString().slice(0, 10);
  const recipients = (await loadCollection(env, 'users')).filter(function (user) {
    return (user.role === 'mayor' || user.role === 'admin') && user.isActive !== false;
  });
  const created = [];
  const kinds = [
    { key: 'd1', label: 'قاعدة البيانات D1' },
    { key: 'r2', label: 'مخزن الملفات R2' }
  ];
  for (const kind of kinds) {
    const ratio = report.ratios[kind.key] || 0;
    if (ratio < STORAGE_WARN_RATIO) continue;
    const percent = Math.round(ratio * 100);
    const quotaBytes = report.limits[kind.key] || 0;
    const quotaLabel = quotaBytes >= 1024 * 1024
      ? Math.round(quotaBytes / (1024 * 1024)) + ' م.ب'
      : Math.max(1, Math.round(quotaBytes / 1024)) + ' ك.ب';
    for (const user of recipients) {
      const note = {
        id: 'n-storage-' + kind.key + '-' + user.id + '-' + day,
        userId: user.id,
        message: '⚠️ مساحة ' + kind.label + ' بلغت ' + percent + '% من الحد (' + quotaLabel + '). يُرجى أرشفة الطلبات المحلولة وحذف الملفات غير اللازمة.',
        complaintId: null,
        createdAt: new Date().toISOString(),
        read: false
      };
      const result = await env.DB.prepare(INSERT_RECORD_IGNORE)
        .bind('notifications', note.id, stamp(note), JSON.stringify(note)).run();
      if (result && result.meta && result.meta.changes > 0) created.push({ userId: user.id, kind: kind.key, percent: percent });
    }
  }

  // عدد الملفات عتبة مستقلة عن الحجم: تراكم ملفات صغيرة كثيرة يملأ المخزن أيضًا
  if (report.r2Objects >= STORAGE_WARN_FILES) {
    for (const user of recipients) {
      const note = {
        id: 'n-storage-files-' + user.id + '-' + day,
        userId: user.id,
        message: '⚠️ عدد ملفات مخزن R2 بلغ ' + report.r2Objects + ' ملفًا (الحد الإرشادي ' + STORAGE_WARN_FILES + '). يُرجى أرشفة الطلبات المحلولة وحذف الملفات غير اللازمة.',
        complaintId: null,
        createdAt: new Date().toISOString(),
        read: false
      };
      const result = await env.DB.prepare(INSERT_RECORD_IGNORE)
        .bind('notifications', note.id, stamp(note), JSON.stringify(note)).run();
      if (result && result.meta && result.meta.changes > 0) created.push({ userId: user.id, kind: 'r2-files', files: report.r2Objects });
    }
  }
  return created;
}

// فحص المساحة بعد كل كتابة: يعتمد على الحجم أو عدد الملفات المقدّرة،
// والفحص الكامل (إحصاء R2) يُصحّح التقدير مرة كل ست ساعات على الأكثر.
async function maybeCheckStorage(env) {
  const d1Row = await env.DB.prepare(
    "SELECT IFNULL(SUM(LENGTH(data) + LENGTH(collection) + LENGTH(id) + 24), 0) AS bytes FROM records"
  ).first();
  const d1 = Number(d1Row && d1Row.bytes) || 0;
  const estimate = await fileEstimate(env);

  const d1High = d1 >= STORAGE_QUOTAS.d1 * STORAGE_WARN_RATIO;
  const r2High = estimate.bytes >= STORAGE_QUOTAS.r2 * STORAGE_WARN_RATIO;
  const filesHigh = estimate.files >= STORAGE_WARN_FILES;
  const thresholdReached = d1High || r2High || filesHigh;

  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'storage_checked_at'").first();
  const last = Number(row && row.value) || 0;
  const now = Date.now();
  const stale = now - last >= STORAGE_CHECK_INTERVAL;
  if (!thresholdReached && !stale) return null;
  if (now - last < STORAGE_MIN_INTERVAL) return null;

  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('storage_checked_at', ?)")
    .bind(String(now)).run();
  const report = await usageReport(env, STORAGE_QUOTAS);
  const warned = await warnStorage(env, report);
  return { report: report, warned: warned, trigger: thresholdReached ? 'threshold' : 'periodic' };
}

/* ───────────── قاعدة البيانات ───────────── */
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map(function (sql) { return env.DB.prepare(sql); }));
  // ترقية قاعدة قائمة: عمود نسخة لكل سجل + فهرس، ثم تعبئة أولية مرة واحدة فقط
  try { await env.DB.prepare('ALTER TABLE records ADD COLUMN rev INTEGER NOT NULL DEFAULT 0').run(); }
  catch (e) { /* العمود موجود مسبقًا */ }
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_records_rev ON records (rev)').run();
  const ready = await env.DB.prepare("SELECT value FROM meta WHERE key = 'rev_ready'").first();
  if (!ready) {
    await env.DB.prepare("UPDATE records SET rev = (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'rev') WHERE rev = 0").run();
    await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('rev_ready', '1')").run();
  }
  if (isDemo(env)) {
    // بذرة النسخة التجريبية: فشلها لا يعطّل الطلبات
    try { await seedDemo(env); } catch (e) { /* تبقى النسخة التجريبية قابلة للاستعمال */ }
  }
  schemaReady = true;
}

/* ───────────── النسخة التجريبية (DEMO_MODE=1) ───────────── */
const DEMO_PASSWORD_HASH = 'pbkdf2$60000$BMNPgM7f6GWKtpg8d7v_IQ$pqd2j6rZCit2YaiAVUdocxx2_Noyob5fYN7Sey5Qe3s'; // كلمة المرور: 123456
const DEMO_BANNER_HTML =
  // الارتفاع الفعلي للشريط يُقاس في المتصفح ويُخزَّن في
  // --demo-banner-h على :root، وكل عنصر عائم سفلي يرتفع به:
  // زر القائمة والتنبيهات وشارة المزامنة ومسافة المحتوى السفلية.
  // .login-wrap يبقى 78px ثابتة: قيمتها السالبة السابقة لم تكن حاسمة (الزر فيها داخل البطاقة لا في الأسفل)
  '<style>:root{--demo-banner-h:0px}body{padding-bottom:calc(var(--demo-banner-h) + 8px)!important}' +
  '.login-wrap{padding-bottom:calc(var(--demo-banner-h) + 22px)!important}</style>' +
  '<div id="demo-banner" dir="rtl" style="position:fixed;inset-inline:0;bottom:0;z-index:2147483647;background:#b45309;color:#fff;' +
  'font:600 13px/1.7 system-ui,Tahoma,sans-serif;text-align:center;padding:8px 14px;box-shadow:0 -2px 10px rgba(0,0,0,.3)">' +
  '🧪 نسخة تجريبية للتجربة فقط — البيانات وهمية ولا تصل إلى المصلحة، وقد تُحذف في أي وقت. ' +
  '<a href="/guide" style="color:#fff;font-weight:800;text-decoration:underline;text-underline-offset:3px">دليل الزائر ←</a></div>' +
  '<script>(function(){var b=document.getElementById("demo-banner");if(!b)return;' +
  'function set(){var h=Math.ceil(b.getBoundingClientRect().height);document.documentElement.style.setProperty("--demo-banner-h",h+"px");}' +
  'function setTwice(){set();requestAnimationFrame(function(){requestAnimationFrame(set);});}' +
  'setTwice();if(window.ResizeObserver){new ResizeObserver(set).observe(b);}' +
  'if(document.fonts&&document.fonts.ready){document.fonts.ready.then(setTwice);}' +
  'window.addEventListener("resize",set);window.addEventListener("orientationchange",set);' +
  'window.addEventListener("load",setTwice);})();</script>';

// حسابات وطلبات جاهزة للتجربة: تُكتب مرة واحدة في قاعدة النسخة التجريبية وحدها.
// معرّفات حساباتها تبدأ بـDEMO_SEED_ID_PREFIX، فلا تنتهي نافذة تجربتها.
async function seedDemo(env) {
  const done = await env.DB.prepare("SELECT value FROM meta WHERE key = 'demo_seeded'").first();
  if (done) return;
  const now = new Date().toISOString();
  // طلبا البذرة بتاريخ الأمس: قاعدة «طلب واحد في اليوم» تُبقي حساب citizen قادرًا
  // على الإرسال فور التصفير بدل أن يجد «أدرجتَ مشكلة اليوم بالفعل».
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const user = function (id, username, fullName, role, department) {
    return ['users', {
      id: id, username: username, fullName: fullName, role: role, department: department || null,
      passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true,
      isActive: true, status: 'active', createdAt: now, updatedAt: now
    }];
  };
  const citizen = {
    id: 'cit-demo', fullName: 'مواطن تجريبي', phone: '0550000001', email: 'demo@example.com',
    address: 'حي السلام', status: 'active', createdAt: now, updatedAt: now
  };
  const citizenAccount = {
    id: DEMO_SEED_ID_PREFIX + 'citizen', username: 'citizen', fullName: citizen.fullName, role: 'citizen',
    citizenId: citizen.id, email: citizen.email,
    passwordHash: DEMO_PASSWORD_HASH, passwordDefault: true, isActive: true, status: 'active',
    createdAt: now, updatedAt: now
  };
  const complaint = function (id, referenceNo, status, type, department, assignedTo, priority, description) {
    return ['complaints', {
      id: id, referenceNo: referenceNo, status: status, priority: priority,
      type: type, subType: '', description: description, location: citizen.address,
      citizenId: citizen.id,
      citizenData: { fullName: citizen.fullName, phone: citizen.phone, email: citizen.email, address: citizen.address },
      department: department, assignedTo: assignedTo, assignedToName: assignedTo ? 'رئيس مصلحة الطرقات (تجريبي)' : null,
      attachments: [], comments: [], createdAt: yesterday, updatedAt: yesterday, resolvedAt: null,
      createdBy: citizenAccount.id, rejectedReason: null, resolutionPhoto: null,
      solution: null, solutionApproval: null
    }];
  };
  const records = [
    user(DEMO_SEED_ID_PREFIX + 'admin', 'admin', 'مدير النظام (تجريبي)', 'admin'),
    user(DEMO_SEED_ID_PREFIX + 'mayor', 'mayor', 'مدير المصلحة (تجريبي)', 'mayor'),
    user(DEMO_SEED_ID_PREFIX + 'tech', 'tech', 'رئيس مصلحة الطرقات (تجريبي)', 'technical', 'الطرقات'),
    ['citizens', citizen],
    ['users', citizenAccount],
    complaint('c-demo-1', 'OB-DEMO-00001', 'new', 'water', 'المياه', null, 'normal',
      'انقطاع المياه عن الحي منذ يومين، نرجو التدخل (طلب تجريبي).'),
    complaint('c-demo-2', 'OB-DEMO-00002', 'in_progress', 'roads', 'الطرقات', 'u-demo-tech', 'urgent',
      'حفرة كبيرة في الطريق أمام المدرسة تعرّض المارّة للخطر (طلب تجريبي).')
  ];
  const statements = records.map(function (pair) {
    return env.DB.prepare(UPSERT_RECORD).bind(pair[0], pair[1].id, stamp(pair[1]), JSON.stringify(pair[1]));
  });
  statements.push(env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('demo_seeded', '1')"));
  await env.DB.batch(statements);
  await syncRev(env);
}

// نسخة تجريبية: جلسة لحساب حُذف بالتصفير قد تبقى صالحة في متصفّح مفتوح،
// فيجب ألا تكتب شيئًا يعيد بيانات الموجة السابقة بعد التصفير.
async function demoSessionIsLive(env, session) {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM records WHERE collection = 'users' AND id = ?")
    .bind(String(session.userId)).first();
  return !!row;
}

// جيل بيانات القاعدة: يتغير بالتصفير، فيعرف العميل أن ذاكرته من موجة سابقة
async function dbGeneration(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'db_generation'").first();
  return String((row && row.value) || '1');
}

// تصفير النسخة التجريبية: تُحذف السجلات وملفات R2 كلها ثم تُكتب البذرة من جديد.
// rev يهبط إلى ما بعد البذرة، وcloud-sync يعتبر ذلك إعادة ضبط فيُزامن كاملًا.
async function resetDemo(env) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM records'),
    env.DB.prepare('DELETE FROM meta')
  ]);
  await env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '1')").run();
  if (env.FILES) {
    let cursor = null;
    do {
      const page = await env.FILES.list(cursor ? { limit: 500, cursor: cursor } : { limit: 500 });
      for (const object of page.objects) await env.FILES.delete(object.key);
      cursor = page.truncated ? page.cursor : null;
    } while (cursor);
  }
  await seedDemo(env);
  // جيل جديد: عميل بقيت ذاكرته مفتوحة من الموجة السابقة يمسحها بدل رفعها من جديد
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('db_generation', ?)")
    .bind(String(Date.now())).run();
}

// الملفات الثابتة تحمل المضيف النائب SITE_HOST في وسوم المشاركة، فتظل الروابط صحيحة
// في المعاينة والإنتاج معًا بلا نسخ مختلفة لكل بيئة. ولافتة النسخة التجريبية تُحقن في
// الصفحات عند DEMO_MODE=1 دون تعديل ملفاتها.
async function servePageHtml(response, request, env) {
  if (request.method !== 'GET' || response.status !== 200) return response;
  if (String(response.headers.get('content-type') || '').indexOf('text/html') === -1) return response;
  let html = await response.text();
  if (html.indexOf('SITE_HOST') !== -1) {
    const host = new URL(request.url).host;
    if (host) html = html.split('SITE_HOST').join(host);
  }
  if (isDemo(env)) {
    const at = html.lastIndexOf('</body>');
    html = at === -1 ? html + DEMO_BANNER_HTML : html.slice(0, at) + DEMO_BANNER_HTML + html.slice(at);
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('etag');
  return new Response(html, { status: 200, statusText: response.statusText, headers: headers });
}

async function readRev(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'rev'").first();
  const n = Number(row && row.value);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

// يرفع رقم النسخة العام إلى أعلى نسخة في السجلات بعد الكتابة
async function syncRev(env) {
  await env.DB.prepare(
    "UPDATE meta SET value = CAST(MAX(CAST(value AS INTEGER), (SELECT IFNULL(MAX(rev), 0) FROM records)) AS TEXT) WHERE key = 'rev'"
  ).run();
  return readRev(env);
}

// ترقيم مرجعي فريد حتى مع رفعين متزامنين: عدّاد ذرّي في meta، فقد كان الرقم
// يُحسب من لقطة الطلبات عند بداية الطلب فيتكرر الرقم نفسه في الدفعتين.
async function takeReferenceNumber(env, year, base) {
  const key = 'ref_seq_' + year;
  const floor = Number.isFinite(base) && base > 0 ? base : 0;
  await env.DB.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)')
    .bind(key, String(floor)).run();
  // لا ينزل العدّاد عن أعلى رقم موجود في الطلبات الحالية
  await env.DB.prepare('UPDATE meta SET value = CAST(MAX(CAST(value AS INTEGER), ?) AS TEXT) WHERE key = ?')
    .bind(floor, key).run();
  const advanced = await env.DB.prepare(
    'UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = ? RETURNING value'
  ).bind(key).all();
  const row = (advanced && advanced.results && advanced.results[0]) || null;
  const value = row ? parseInt(row.value, 10) : NaN;
  return Number.isFinite(value) ? value : floor + 1;
}

async function loadCollection(env, name) {
  const rows = await env.DB.prepare('SELECT data FROM records WHERE collection = ?').bind(name).all();
  return (rows.results || []).map(function (row) {
    try { return JSON.parse(row.data); } catch (e) { return null; }
  }).filter(Boolean);
}

async function loadAll(env) {
  const out = {};
  for (const name of COLLECTIONS) out[name] = await loadCollection(env, name);
  return out;
}

/* ───────────── صور الشكاوى والملفات الشخصية في R2 ───────────── */
// يُحفظ في السجل رابط الصورة فقط؛ الصورة نفسها في مخزن R2 (env.FILES)
const MEDIA_KEY_RE = /^(complaints|profiles)\/[A-Za-z0-9_-]{1,80}\/[A-Za-z0-9_-]{1,80}\.(jpg|png|webp)$/;
// مهلة أمان للملفات الحديثة في مسح اليتيمة: قد تكون صورة رُفعت لطلب push لم يُكتب سجله بعد
const ORPHAN_GRACE_MS = 60 * 60 * 1000;
// احتفاظ الأرشيف: ما تجاوز هذه المدة وأُغلق يُؤرشف PDF على جهاز المصلحة ثم يُحذف من الخادم
const ARCHIVE_RETENTION_DAYS = 30;
const ARCHIVE_PURGE_BATCH = 50;

// عبارة الحفظ الموحّدة لكل السجلات: rev يتقدّم مع كل كتابة
// رقم النسخة يجب أن يتجاوز المنشور (meta.rev) لا أعلى سجل فقط: بعد حذف أحدث سجل
// أو بذرة أولية يهبط MAX(rev) فيأخذ سجل جديد رقمًا اعتبره العملاء مقروءًا فلا يصلهم أبدًا.
const NEXT_REV =
  '(SELECT MAX(IFNULL((SELECT MAX(rev) FROM records), 0), ' +
  "IFNULL((SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'rev'), 0)) + 1)";
const UPSERT_RECORD =
  'INSERT INTO records (collection, id, updated_at, rev, data) VALUES (?, ?, ?, ' + NEXT_REV + ', ?) ' +
  'ON CONFLICT(collection, id) DO UPDATE SET updated_at = excluded.updated_at, rev = excluded.rev, data = excluded.data ' +
  'WHERE excluded.updated_at >= records.updated_at';
// الإشعارات تحمل معرّفًا ثابتًا أحيانًا: الإدراج المكرر يُتجاهل ولا يُعاد كتابته
const INSERT_RECORD_IGNORE =
  'INSERT OR IGNORE INTO records (collection, id, updated_at, rev, data) VALUES (?, ?, ?, ' + NEXT_REV + ', ?)';

function safeId(value) { return String(value || '').replace(/[^A-Za-z0-9_-]/g, ''); }
// بصمة قصيرة للصورة: يتغير رابط الملف عند تغيّر الصورة فلا يبقى المخزّن القديم في الكاش
function shortHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// يرفع صورة dataUrl إلى R2 ويعيد رابطها (أو null إن لم تكن صورة مضمّنة)
async function putDataUrl(env, folder, name, dataUrl) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!match) return null;
  const type = match[1].toLowerCase();
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const key = folder + '/' + (safeId(name) || newId('att')) + '.' + ext;
  const bin = atob(match[2].replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: type } });
  await bumpFileEstimate(env, bytes.length, 1);
  return { key: key, url: '/api/file/' + key, type: type, size: bytes.length };
}

// يحوّل كل الصور المضمّنة في الشكوى (المرفقات وصورة الحل) إلى روابط R2
// يعيد true إذا تغيّر السجل فعلًا
async function storeAttachments(env, complaint) {
  if (!env.FILES || !complaint) return false;
  let changed = false;
  const list = Array.isArray(complaint.attachments) ? complaint.attachments : [];
  for (const att of list) {
    const stored = await putDataUrl(env, 'complaints/' + safeId(complaint.id), att && att.id, att && att.dataUrl);
    if (!stored) continue;
    delete att.dataUrl;
    Object.assign(att, stored); // key + url + type + size
    if (!att.name) att.name = 'صورة المشكلة';
    changed = true;
  }
  const folder = 'complaints/' + safeId(complaint.id);
  // اسم الملف يحمل بصمة المحتوى: صورة جديدة ⇒ رابط جديد يخترق الكاش،
  // ولا تبقى النسخة السابقة معروضة للمواطن حتى تنتهي صلاحية التخزين المؤقت
  if (typeof complaint.resolutionPhoto === 'string' && complaint.resolutionPhoto.indexOf('data:image/') === 0) {
    const resolution = await putDataUrl(env, folder, 'resolution-' + shortHash(complaint.resolutionPhoto), complaint.resolutionPhoto);
    if (resolution) {
      complaint.resolutionPhoto = resolution.url;
      changed = true;
    }
  }
  if (complaint.solution && typeof complaint.solution.photo === 'string' && complaint.solution.photo.indexOf('data:image/') === 0) {
    const solution = await putDataUrl(env, folder, 'solution-' + shortHash(complaint.solution.photo), complaint.solution.photo);
    if (solution) {
      complaint.solution.photo = solution.url;
      changed = true;
    }
  }
  return changed;
}

// صورة الملف الشخصي (المستخدم أو المواطن) تُخزَّن في profiles/<citizenId>/photo-<hash>.jpg
async function storeProfilePhoto(env, record) {
  if (!env.FILES || !record || typeof record.photo !== 'string' || record.photo.indexOf('data:image/') !== 0) return false;
  const owner = safeId(record.citizenId) || safeId(record.id);
  const stored = await putDataUrl(env, 'profiles/' + owner, 'photo-' + shortHash(record.photo), record.photo);
  if (!stored) return false;
  record.photo = stored.url;
  return true;
}

// الملفات التي يشير إليها السجل: صورة شخصية، مرفقات شكوى، صورة الحل
function mediaUrls(record) {
  if (!record) return [];
  const urls = [];
  if (record.photo) urls.push(record.photo);
  (Array.isArray(record.attachments) ? record.attachments : []).forEach(function (att) {
    if (att && att.url) urls.push(att.url);
  });
  if (record.resolutionPhoto) urls.push(record.resolutionPhoto);
  if (record.solution && record.solution.photo) urls.push(record.solution.photo);
  return urls;
}

// يحذف ملفًا من R2 لم يبقَ له مرجع في أي سجل. المواطن وحسابه يشتركان في الصورة نفسها،
// وبعض الملفات يحمل «مفتاحًا» بدل الرابط، لذا يُبحث بالمفتاح داخل بيانات السجل كلها.
async function dropUnusedFile(env, url) {
  if (!env.FILES || typeof url !== 'string' || url.indexOf('/api/file/') !== 0) return false;
  const key = url.slice('/api/file/'.length);
  const row = await env.DB.prepare('SELECT 1 AS n FROM records WHERE instr(data, ?) > 0 LIMIT 1')
    .bind(key).first();
  if (row) return false;
  let size = 0;
  let existed = false;
  try {
    const head = await env.FILES.head(key);
    if (head) { size = Number(head.size) || 0; existed = true; }
  } catch (e) { /* الملف قد يكون مفقودًا */ }
  await env.FILES.delete(key);
  // التقدير لا يُخصم إلا لملف كان موجودًا فعلًا، وإلا تراكم خطأ سالب في العدد والحجم
  if (existed) await bumpFileEstimate(env, -size, -1);
  return existed;
}

function parseRecord(row) {
  if (!row) return null;
  try { return JSON.parse(row.data); } catch (e) { return null; }
}

// ما تغيّر بعد نسخة العميل فقط (المزامنة التفاضلية)
async function loadChanged(env, since, toRev) {
  const out = {};
  COLLECTIONS.forEach(function (name) { out[name] = []; });
  const rows = await env.DB.prepare(
    'SELECT collection, data FROM records WHERE rev > ? AND rev <= ?'
  ).bind(since, toRev).all();
  (rows.results || []).forEach(function (row) {
    if (!out[row.collection]) return;
    try {
      const record = JSON.parse(row.data);
      if (record && record.id) out[row.collection].push(record);
    } catch (e) { /* سجل تالف يُتجاهل */ }
  });
  return out;
}

/* ───────────── الجلسات الموقّعة ───────────── */
function b64urlFromBytes(bytes) {
  let s = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) s += String.fromCharCode(view[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64url(value) { return b64urlFromBytes(encoder.encode(value)); }

function fromB64url(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function secretOf(env) {
  const secret = env && env.AUTH_SECRET;
  return typeof secret === 'string' && secret.length >= 16 ? secret : null;
}

async function signToken(env, session) {
  const secret = secretOf(env);
  if (!secret) return null;
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    u: session.userId,
    n: session.fullName,
    r: session.role,
    un: session.username,
    d: session.department || null,
    c: session.citizenId || null,
    iat: now,
    exp: now + SESSION_TTL
  };
  const body = b64url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return body + '.' + b64urlFromBytes(sig);
}

async function verifyToken(env, token) {
  const secret = secretOf(env);
  if (!secret || !token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const sig = Uint8Array.from(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (parts[1].length % 4)) % 4)), function (ch) { return ch.charCodeAt(0); });
  const valid = await crypto.subtle.verify('HMAC', key, sig, encoder.encode(parts[0]));
  if (!valid) return null;
  let payload = null;
  try { payload = JSON.parse(fromB64url(parts[0])); } catch (e) { return null; }
  if (!payload || !payload.u || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return {
    userId: payload.u,
    fullName: payload.n || '',
    role: payload.r,
    username: payload.un || '',
    department: payload.d || null,
    citizenId: payload.c || null,
    loginAt: new Date(payload.iat * 1000).toISOString()
  };
}

function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  const parts = raw.split(';');
  for (let i = 0; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq === -1) continue;
    if (parts[i].slice(0, eq).trim() === name) return parts[i].slice(eq + 1).trim();
  }
  return null;
}

async function sessionOf(request, env) {
  const session = await verifyToken(env, readCookie(request, COOKIE_NAME));
  // جلسة حساب بذرة قديمة لا تصح خارج وضع العرض: تُرفض قبل أي مسار
  if (session && demoSeedBlocked(env, session)) return null;
  return session;
}

function sessionCookie(token) {
  return COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + SESSION_TTL;
}

function clearCookie() {
  return COOKIE_NAME + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}

function sessionFor(user) {
  return {
    userId: user.id,
    fullName: user.fullName || '',
    role: user.role,
    username: user.username || '',
    department: user.department || null,
    citizenId: user.citizenId || null,
    loginAt: new Date().toISOString()
  };
}

/* ───────────── الدخول المباشر بحساب Google ─────────────
   سياسة دخول المواطن: بحساب Gmail مباشرةً عبر Google Identity Services.
   المتصفّح يجلب «ID token» موقّعًا من Google، والخادم يتحقّق من توقيعه
   بمفاتيح Google العلنية ومن الجمهور (aud) قبل إصدار الجلسة، فلا يُقبل
   رمز صادر لتطبيق آخر. لا حاجة إلى client secret: GOOGLE_CLIENT_ID وحده. */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const GOOGLE_CERTS_TTL = 60 * 60 * 1000;
let googleCertsCache = { at: 0, keys: [] };

function googleClientId(env) {
  const value = env && env.GOOGLE_CLIENT_ID;
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id) ? id : null;
}

async function googleCertKeys(refresh) {
  const cached = googleCertsCache.keys.length && Date.now() - googleCertsCache.at < GOOGLE_CERTS_TTL;
  if (!refresh && cached) return googleCertsCache.keys;
  const response = await fetch(GOOGLE_CERTS_URL, { cf: { cacheTtl: 3600 } });
  if (!response.ok) throw new Error('google-certs-' + response.status);
  const data = await response.json();
  const keys = data && Array.isArray(data.keys)
    ? data.keys.filter(function (k) { return k && k.kid && k.n && k.e; })
    : [];
  if (!keys.length) throw new Error('google-certs-empty');
  googleCertsCache = { at: Date.now(), keys: keys };
  return keys;
}

async function verifyGoogleCredential(env, credential) {
  const clientId = googleClientId(env);
  if (!clientId) return { status: 503, error: 'الدخول بحساب Google غير مهيّأ على الخادم — تواصل مع مدير النظام' };
  const parts = String(credential || '').split('.');
  if (parts.length !== 3) return { status: 400, error: 'رمز Google غير صالح' };
  let header = null;
  let payload = null;
  try {
    header = JSON.parse(fromB64url(parts[0]));
    payload = JSON.parse(fromB64url(parts[1]));
  } catch (e) { return { status: 400, error: 'رمز Google غير صالح' }; }
  if (!header || header.alg !== 'RS256' || !header.kid) return { status: 400, error: 'نوع توقيع Google غير مدعوم' };
  const signature = b64urlToBytes(parts[2]);
  if (!signature) return { status: 400, error: 'توقيع Google غير صالح' };

  const signed = encoder.encode(parts[0] + '.' + parts[1]);
  let verified = false;
  // محاولتان: مفتاح Google قد يكون جديدًا (تدوير المفاتيح) فنحدّث ثم نتحقّق ثانية
  for (const refresh of [false, true]) {
    let keys = null;
    try { keys = await googleCertKeys(refresh); } catch (err) { return { status: 502, error: 'تعذّر جلب مفاتيح Google للتحقّق — أعد المحاولة' }; }
    const jwk = keys.find(function (k) { return k.kid === header.kid; });
    if (!jwk) continue;
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    verified = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed);
    break;
  }
  if (!verified) return { status: 401, error: 'تعذّر التحقّق من توقيع Google — أعد المحاولة' };

  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.indexOf(clientId) === -1) return { status: 401, error: 'رمز Google صادر لتطبيق آخر — أعد المحاولة' };
  if (GOOGLE_ISSUERS.indexOf(String(payload.iss || '')) === -1) return { status: 401, error: 'مُصدر رمز Google غير معروف' };
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || Number(payload.exp) < nowSec) {
    return { status: 401, error: 'انتهت صلاحية رمز Google — أعد المحاولة' };
  }
  // رمز قديم يُرفض حتى لو ما زال ساريًا: يضيّق نافذة إعادة استعمال الرمز المسروق
  const iat = Number(payload.iat || 0);
  if (!iat || iat > nowSec + 120 || nowSec - iat > 600) {
    return { status: 401, error: 'رمز Google قديم أو غير صالح — اضغط زر Google من جديد' };
  }
  const email = String(payload.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) return { status: 400, error: 'حساب Google لا يحمل بريدًا صالحًا' };
  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    return { status: 403, error: 'بريد حساب Google غير موثّق — وثّقه من حسابك ثم أعد المحاولة' };
  }
  return {
    email: email,
    sub: String(payload.sub || ''),
    name: String(payload.name || '').trim(),
    picture: String(payload.picture || '')
  };
}

function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === url.host; } catch (e) { return false; }
}

/* ───────────── الصلاحيات ───────────── */
// سبب الرفض يعيش في قيد التدقيق وحده، ويُقرأ باستعلام مباشر على قيد صاحب الحساب
// (يخدمه فهرس idx_audit_applicant) لا بتحميل مجموعة audit كاملة: المجموعة تكبر
// مع كل دخول Google، والقرار يحتاج قيدًا واحدًا فقط.
const REJECTION_REASON_SQL =
  "SELECT data FROM records WHERE collection = 'audit'" +
  " AND json_extract(data, '$.action') = 'mayor_application_rejected'" +
  " AND json_extract(data, '$.applicantId') = ?" +
  " ORDER BY json_extract(data, '$.timestamp') DESC LIMIT 1";

async function rejectionReasonOf(env, userId) {
  const row = await env.DB.prepare(REJECTION_REASON_SQL).bind(String(userId)).first();
  if (!row || !row.data) return '';
  try { return String(JSON.parse(row.data).reason || ''); } catch (e) { return ''; }
}

// الطلب المعلّق والمرفوض ليسا تعطيلًا إداريًا: لكلٍّ رمزه ورسالته، والمرفوض يحمل
// سبب الرفض المقروء من قيد التدقيق فيراه صاحبه في شاشة الدخول. مسارا الدخول
// (كلمة المرور وGoogle) يمرّان من هنا، فلا يفترق حكمهما.
async function approvalBlocker(env, user) {
  if (!user) return null;
  const status = user.status || 'active';
  if (status === 'pending') {
    return { ok: false, code: 'PENDING_APPROVAL', error: 'طلب حسابك قيد مراجعة مدير النظام — ستصلك الموافقة عند اعتماده' };
  }
  if (status !== 'rejected') return null;
  return {
    ok: false,
    code: 'REJECTED',
    error: 'رُفض طلب حسابك — صحّح بياناتك وأعد التقديم، أو تواصل مع مدير النظام',
    reason: await rejectionReasonOf(env, user.id)
  };
}

function publicUser(user) {
  const copy = Object.assign({}, user);
  // الهاش ومعرّف حساب Google الداخلي لا يخرجان أبدًا إلى الواجهات
  delete copy.passwordHash;
  delete copy.googleSub;
  return copy;
}

function visibleComplaints(session, all) {
  if (!session) return [];
  if (session.role === 'mayor' || session.role === 'admin') return all;
  if (session.role === 'technical') {
    return all.filter(function (c) {
      return c.assignedTo === session.userId ||
        (!c.assignedTo && session.department && c.department === session.department);
    });
  }
  if (session.role === 'citizen') {
    return all.filter(function (c) {
      return c.citizenId === session.citizenId || c.createdBy === session.userId;
    });
  }
  return [];
}

function filterState(session, all) {
  const complaints = visibleComplaints(session, all.complaints || []);
  const complaintIds = new Set(complaints.map(function (c) { return String(c.id); }));
  const citizenIds = new Set();
  complaints.forEach(function (c) { if (c && c.citizenId) citizenIds.add(String(c.citizenId)); });
  if (session.citizenId) citizenIds.add(String(session.citizenId));

  const full = session.role === 'mayor' || session.role === 'admin';

  const citizens = (all.citizens || []).filter(function (c) {
    return full || citizenIds.has(String(c.id));
  });

  const users = (all.users || []).filter(function (u) {
    if (full) return true;
    if (u.id === session.userId) return true;
    if (u.role === 'citizen') return !!u.citizenId && citizenIds.has(String(u.citizenId));
    if (session.role === 'technical') return true;
    return false;
  }).map(publicUser);

  const notifications = (all.notifications || []).filter(function (n) {
    // المدير يحتاجها كلها ليعمل جسر المزامنة بين الخادم المحلي والسحابة
    return session.role === 'admin' || n.userId === session.userId;
  });

  const audit = (all.audit || []).filter(function (entry) {
    if (full) return true;
    if (entry.userId === session.userId) return true;
    return session.role === 'technical' && entry.complaintId && complaintIds.has(String(entry.complaintId));
  });

  return { complaints: complaints, citizens: citizens, users: users, audit: audit, notifications: notifications };
}

const PROTECTED_USER_FIELDS = ['username', 'role', 'department', 'citizenId', 'isActive', 'createdAt'];

function sameValue(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}

function canWrite(session, name, record, existing) {
  const role = session.role;
  if (role === 'admin') return true;

  if (name === 'complaints') {
    if (role === 'mayor') return true;
    if (!isObject(record) || !record.id) return false;
    if (role === 'technical') {
      // يرى رئيس المصلحة طلبات مصلحته الجديدة، لكنه لا يعدّل إلا ما وجّهه إليه مدير المصلحة
      if (!existing || existing.assignedTo !== session.userId) return false;
      return sameValue(existing.citizenId, record.citizenId) &&
        sameValue(existing.createdBy, record.createdBy) &&
        sameValue(existing.referenceNo, record.referenceNo) &&
        sameValue(existing.assignedTo, record.assignedTo) &&
        sameValue(existing.department, record.department);
    }
    if (role === 'citizen') {
      if (!existing) {
        return record.createdBy === session.userId &&
          !!session.citizenId && record.citizenId === session.citizenId;
      }
      const own = existing.createdBy === session.userId ||
        (!!session.citizenId && existing.citizenId === session.citizenId);
      if (!own) return false;
      // المواطن لا يعدّل إلا رسائله على الطلب (لا حالة ولا تعيين ولا حل ولا مرفقات)
      // المرفقات تُتجاهل في المقارنة لأن الخادم يستبدل الصورة المضمّنة برابط R2
      const copy = Object.assign({}, record);
      copy.comments = existing.comments;
      copy.updatedAt = existing.updatedAt;
      copy.attachments = existing.attachments;
      return JSON.stringify(copy) === JSON.stringify(existing);
    }
    return false;
  }

  if (name === 'citizens') {
    if (role === 'mayor') return true;
    if (role === 'citizen') {
      return !!existing && existing.id === session.citizenId;
    }
    return false;
  }

  if (name === 'users') {
    if (role === 'mayor') return true;
    if (record.id !== session.userId) return false;
    if (!existing) return false;
    for (const field of PROTECTED_USER_FIELDS) {
      if (!sameValue(existing[field], record[field])) return false;
    }
    // لا يُسمح بمسح كلمة المرور المخزّنة على الخادم
    if (!record.passwordHash) return true;
    return record.passwordHash === existing.passwordHash;
  }

  if (name === 'notifications') {
    return !!record.userId && record.userId === session.userId;
  }

  if (name === 'audit') {
    return record.userId === session.userId;
  }

  return false;
}

/* ───────────── إشعارات يولّدها الخادم ───────────── */
function citizenAccountOf(users, complaint) {
  return users.find(function (u) {
    return u.role === 'citizen' && (u.citizenId === complaint.citizenId || u.id === complaint.createdBy);
  });
}

function buildNotifications(session, applied, users) {
  const notes = [];
  const seen = new Set();
  const mayors = users.filter(function (u) { return u.role === 'mayor' && u.isActive !== false; });

  function add(userId, message, complaintId, id) {
    if (!userId || userId === session.userId) return;
    const key = userId + '|' + message;
    if (seen.has(key)) return;
    seen.add(key);
    notes.push({
      // معرّف ثابت لبعض الإشعارات يجعل تكرار الرفع لا يكرّرها
      id: id || newId('n'),
      userId: userId,
      message: message,
      complaintId: complaintId || null,
      createdAt: new Date().toISOString(),
      read: false
    });
  }

  applied.forEach(function (item) {
    const prev = item.existing;
    const next = item.record;
    if (!next || !next.id) return;
    const ref = next.referenceNo || next.id;
    const citizen = citizenAccountOf(users, next);

    if (!prev) {
      const typeLabel = TYPES[next.type] || next.type || '';
      mayors.forEach(function (u) {
        add(u.id, 'طلب جديد ' + ref + (typeLabel ? ' (' + typeLabel + ')' : '') + ' وصل إلى لوحة مدير المصلحة', next.id,
          'n-new-' + next.id + '-' + u.id);
      });
      return;
    }

    if (prev.status !== next.status) {
      if (next.status === 'in_progress') {
        if (next.assignedTo) {
          add(next.assignedTo, 'تم توجيه الطلب ' + ref + ' إليك من طرف مدير المصلحة' +
            (next.department ? ' (' + next.department + ')' : ''), next.id);
        }
        if (citizen) {
          add(citizen.id, prev.status === 'resolved'
            ? 'أعاد مدير المصلحة طلبك ' + ref + ' لاستكمال المعالجة'
            : 'تم قبول طلبك ' + ref + ' وتوجيهه إلى مصلحة ' + (next.department || '') , next.id);
        }
      }
      if (next.status === 'resolved' && next.solutionApproval === 'pending') {
        mayors.forEach(function (u) {
          add(u.id, 'أنجزت مصلحة ' + (next.department || '') + ' الطلب ' + ref + ' — بانتظار مصادقتك', next.id);
        });
        if (citizen) add(citizen.id, 'قدّم رئيس المصلحة حلًا لطلبك ' + ref + '، وهو الآن بانتظار مصادقة مدير المصلحة', next.id);
      }
      if (next.status === 'rejected') {
        if (citizen) add(citizen.id, 'تم رفض طلبك ' + ref + ' — السبب: ' + (next.rejectedReason || 'غير محدد'), next.id);
        if (next.assignedTo) add(next.assignedTo, 'تم رفض الطلب ' + ref + ' من طرف مدير المصلحة', next.id);
      }
    }

    // المصادقة لا تغيّر الحالة (تبقى resolved)، فلا بد من فحصها خارج كتلة تغيّر الحالة
    // وإلا لم يصل المواطن ولا رئيس المصلحة خبر اعتماد الحل أبدًا
    if (next.status === 'resolved' && next.solutionApproval === 'approved' && prev.solutionApproval !== 'approved') {
      if (next.assignedTo) add(next.assignedTo, 'تمت المصادقة على حلك للطلب ' + ref, next.id);
      if (citizen) add(citizen.id, 'تم حل مشكلتك ' + ref + ' واعتماد الحل. شكرًا لمساهمتك في تحسين الحي', next.id);
    }

    const oldComments = Array.isArray(prev.comments) ? prev.comments.length : 0;
    const newComments = Array.isArray(next.comments) ? next.comments.length : 0;
    if (newComments > oldComments) {
      const last = next.comments[newComments - 1];
      if (last && last.userId === session.userId) {
        if (session.role === 'citizen') {
          mayors.forEach(function (u) { add(u.id, 'رسالة جديدة من المواطن على الطلب ' + ref, next.id); });
          if (next.assignedTo) add(next.assignedTo, 'رسالة جديدة من المواطن على الطلب ' + ref, next.id);
        } else {
          if (citizen) add(citizen.id, 'ردّ جديد من المصلحة على طلبك ' + ref, next.id);
          if (session.role === 'technical') {
            mayors.forEach(function (u) { add(u.id, 'ملاحظة من رئيس المصلحة على الطلب ' + ref, next.id); });
          }
          if (session.role === 'mayor' && next.assignedTo) {
            add(next.assignedTo, 'ملاحظة من مدير المصلحة على الطلب ' + ref, next.id);
          }
        }
      }
    }
  });

  return notes;
}

/* ───────────── إشعارات الهاتف (Web Push) ─────────────
   إشعار حقيقي على هاتف رئيس الحي/الموظف عند تغيّر حالة الطلب أو وصول رسالة،
   بدل أن يفتح التطبيق ليتفقّد — فيقلّ الاستطلاع ويقلّ استهلاك الحصة.
   - المفاتيح في سرّ البيئة VAPID_KEYS (JSON: publicKey + privateJwk + subject).
   - الاشتراكات في مجموعة push_subs مستقلة عن COLLECTIONS، فلا تظهر في /api/state ولا في النسخة الاحتياطية.
   - التشفير aes128gcm (RFC 8291) والتوقيع ES256 (RFC 8292) بالويب كريبتو، بلا أي حزمة خارجية.
   - إن لم يُضبط السرّ يبقى كل شيء معطلًا بهدوء (الواجهة تخفي الزر). */
const PUSH_COLLECTION = 'push_subs';
const PUSH_MAX_PER_USER = 5;        // أجهزة/متصفحات لكل حساب
const PUSH_TTL = 60 * 60 * 24;      // يوم واحد: هاتف مغلق لا يجعل الإشعارات تتراكم
const PUSH_PER_REQUEST = 3;         // أقصى إشعارات تُرسل للحساب في دفعة واحدة

function vapidConfig(env) {
  const raw = env && env.VAPID_KEYS;
  if (typeof raw !== 'string' || raw.length < 20) return null;
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { return null; }
  if (!data || !data.publicKey || !data.privateJwk || !data.privateJwk.d) return null;
  return {
    publicKey: String(data.publicKey),
    privateJwk: data.privateJwk,
    subject: typeof data.subject === 'string' && data.subject ? data.subject : 'mailto:admin@localhost'
  };
}

function b64urlToBytes(value) {
  const raw = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  if (!raw) return null;
  try {
    const bin = atob(raw + '='.repeat((4 - (raw.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch (e) { return null; }
}

function bytesConcat(list) {
  let total = 0;
  list.forEach(function (part) { total += part.length; });
  const out = new Uint8Array(total);
  let at = 0;
  list.forEach(function (part) { out.set(part, at); at += part.length; });
  return out;
}

async function hkdfBytes(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt, info: info }, key, length * 8
  );
  return new Uint8Array(bits);
}

// ترويسة RFC 8292: JWT موقّع بمفتاح VAPID + المفتاح العام للناشر
async function vapidAuthHeader(config, endpoint) {
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: config.subject
  }));
  const input = header + '.' + claims;
  const key = await crypto.subtle.importKey('jwk', config.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(input)));
  return 'vapid t=' + input + '.' + b64urlFromBytes(signature) + ', k=' + config.publicKey;
}

// جسم الرسالة بصيغة aes128gcm: salt(16) + rs(4) + idlen(1) + المفتاح المؤقّت(65) + المشفّر
async function encryptPushPayload(uaPublic, auth, plaintext) {
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, ephemeral.privateKey, 256));
  const ikm = await hkdfBytes(auth, shared,
    bytesConcat([encoder.encode('WebPush: info\u0000'), uaPublic, ephemeralPublic]), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfBytes(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\u0000'), 16);
  const nonce = await hkdfBytes(salt, ikm, encoder.encode('Content-Encoding: nonce\u0000'), 12);
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const record = bytesConcat([plaintext, new Uint8Array([2])]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, record));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, 4096, false);
  return bytesConcat([salt, size, new Uint8Array([ephemeralPublic.length]), ephemeralPublic, cipher]);
}

// 'ok' | 'gone' (اشتراك انتهى فيُحذف) | 'error'
async function sendPushMessage(config, sub, payload) {
  try {
    const endpoint = String(sub.endpoint || '');
    if (!/^https:\/\//.test(endpoint)) return 'gone';
    const uaPublic = b64urlToBytes(sub.p256dh);
    const auth = b64urlToBytes(sub.auth);
    if (!uaPublic || uaPublic.length !== 65 || !auth || !auth.length) return 'gone';
    const body = await encryptPushPayload(uaPublic, auth, encoder.encode(JSON.stringify(payload)));
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': await vapidAuthHeader(config, endpoint),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': String(PUSH_TTL),
        'Urgency': 'normal'
      },
      body: body
    });
    if (response.status === 404 || response.status === 410) return 'gone';
    return response.ok ? 'ok' : 'error';
  } catch (error) {
    console.error('push send failed:', error && error.message ? error.message : error);
    return 'error';
  }
}

// يُرسل إشعارات هذه الدفعة إلى هواتف أصحابها (يُستدعى بعد الرد عبر waitUntil)
async function deliverPush(env, notes, roleByUser) {
  const config = vapidConfig(env);
  if (!config || !env.DB || !Array.isArray(notes) || !notes.length) return { sent: 0, removed: 0 };
  const subs = await loadCollection(env, PUSH_COLLECTION);
  if (!subs.length) return { sent: 0, removed: 0 };
  const byUser = new Map();
  notes.forEach(function (note) {
    if (!note || !note.userId) return;
    if (!byUser.has(note.userId)) byUser.set(note.userId, []);
    byUser.get(note.userId).push(note);
  });
  const stale = [];
  let sent = 0;
  for (const entry of byUser) {
    const userId = entry[0];
    const userNotes = entry[1].slice(-PUSH_PER_REQUEST);
    const devices = subs.filter(function (item) { return item.userId === userId; });
    if (!devices.length) continue;
    const role = roleByUser ? roleByUser[userId] : '';
    const url = role === 'citizen' ? '/citizen' : '/employee';
    for (const device of devices) {
      for (const note of userNotes) {
        const outcome = await sendPushMessage(config, device, {
          title: 'صوت المواطن',
          body: String(note.message || '').slice(0, 180),
          url: url,
          tag: note.id || undefined
        });
        if (outcome === 'gone') { stale.push(device.id); break; }
        if (outcome === 'ok') sent += 1;
      }
    }
  }
  for (const id of stale) {
    await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
      .bind(PUSH_COLLECTION, id).run().catch(function () {});
  }
  return { sent: sent, removed: stale.length };
}

/* ───────────── تنبيه تلغرام ─────────────
   رسالة فورية إلى محادثة المصلحة على تلغرام عند كل حدث مهم (طلب جديد، قبول،
   إنجاز بانتظار المصادقة، رفض، اعتماد الحل، ملاحظة جديدة).
   - التوكن ومعرّف المحادثة في سرّي البيئة TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID.
   - بلا أي حزمة خارجية: نداء HTTPS واحد إلى sendMessage بعد الرد عبر waitUntil،
     فلا يبطئ حفظ الطلب ولا ينتظره المستخدم.
   - إن غاب أحد السرّين يبقى التنبيه معطّلًا بهدوء. */
const TELEGRAM_MAX_LINES = 12;        // أقصى عدد أحداث في رسالة واحدة (لا نُغرق المحادثة)
const TELEGRAM_MAX_CHARS = 3500;      // حد تلغرام 4096 حرفًا، نبقى تحته بهامش
const TELEGRAM_TIMEOUT_MS = 8000;
const TELEGRAM_ROLE_LABEL = {
  citizen: 'رئيس الحي', technical: 'رئيس المصلحة', mayor: 'رئيس', admin: 'مدير النظام'
};

function telegramConfig(env) {
  const token = env && typeof env.TELEGRAM_BOT_TOKEN === 'string' ? env.TELEGRAM_BOT_TOKEN.trim() : '';
  const chatId = env && env.TELEGRAM_CHAT_ID != null ? String(env.TELEGRAM_CHAT_ID).trim() : '';
  if (!token || token.length < 20 || token.indexOf(':') === -1 || !chatId) return null;
  return { token: token, chatId: chatId };
}

function shorten(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

// يبني نص الرسالة من نفس التغييرات المقبولة التي وُلدت منها الإشعارات
function buildTelegramDigest(session, applied) {
  const lines = [];
  const who = TELEGRAM_ROLE_LABEL[session.role] || session.role || 'مستخدم';

  (Array.isArray(applied) ? applied : []).forEach(function (item) {
    const next = item && item.record;
    const prev = item && item.existing;
    if (!next || !next.id) return;
    const ref = next.referenceNo || next.id;

    if (!prev) {
      const place = String(next.location || (next.citizenData && next.citizenData.address) || '').trim();
      lines.push('🆕 طلب جديد ' + ref + ' — ' + (TYPES[next.type] || next.type || '') +
        (place ? '\n   📍 ' + shorten(place, 80) : '') +
        '\n   ' + shorten(next.description, 120));
      return;
    }

    if (prev.status !== next.status) {
      if (next.status === 'in_progress') {
        lines.push(next.redoReason
          ? '↩️ أعاد مدير المصلحة الطلب ' + ref + ' إلى مصلحة ' + (next.department || '') +
            ' — ' + shorten(next.redoReason, 100)
          : '▶️ قُبل الطلب ' + ref + ' وأُحيل إلى مصلحة ' + (next.department || ''));
      } else if (next.status === 'resolved' && next.solutionApproval === 'pending') {
        lines.push('🛠️ أنجزت مصلحة ' + (next.department || '') + ' الطلب ' + ref +
          ' — بانتظار مصادقة مدير المصلحة');
      } else if (next.status === 'resolved' && next.solutionApproval === 'approved') {
        lines.push('🏁 اعتُمد حل الطلب ' + ref +
          (next.solution ? '\n   ' + shorten(next.solution, 120) : ''));
      } else if (next.status === 'rejected') {
        lines.push('⛔ رُفض الطلب ' + ref + ' — ' + shorten(next.rejectedReason || 'سبب غير محدد', 120));
      }
    } else if (next.status === 'resolved' && next.solutionApproval === 'approved' &&
      prev.solutionApproval !== 'approved') {
      // المصادقة لا تغيّر الحالة، فتُفحص خارجها وإلا لم يصل خبر الاعتماد أبدًا
      lines.push('🏁 اعتُمد حل الطلب ' + ref);
    }

    const before = Array.isArray(prev.comments) ? prev.comments.length : 0;
    const after = Array.isArray(next.comments) ? next.comments.length : 0;
    if (after > before) {
      const last = next.comments[after - 1];
      if (last && last.userId === session.userId) {
        lines.push('💬 ' + who + ' على الطلب ' + ref + ':\n   ' + shorten(last.text || last.message, 120));
      }
    }
  });

  if (!lines.length) return '';
  const shown = lines.slice(0, TELEGRAM_MAX_LINES);
  let text = 'صوت المواطن — المصلحة\n' + shown.join('\n\n');
  if (lines.length > shown.length) text += '\n\n… و' + (lines.length - shown.length) + ' تحديثًا آخر';
  return text.slice(0, TELEGRAM_MAX_CHARS);
}

async function sendTelegram(env, text) {
  const config = telegramConfig(env);
  if (!config) return { ok: false, status: 'disabled' };
  if (!text) return { ok: false, status: 'empty' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(function () { controller.abort(); }, TELEGRAM_TIMEOUT_MS) : null;
  try {
    const response = await fetch('https://api.telegram.org/bot' + config.token + '/sendMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.chatId,
        text: text,
        disable_web_page_preview: true
      }),
      signal: controller ? controller.signal : undefined
    });
    if (!response.ok) {
      // جسم خطأ تلغرام لا يحوي التوكن، لكن نقتصر على أول 200 حرف في السجل
      const detail = await response.text().catch(function () { return ''; });
      console.error('telegram send failed:', response.status, String(detail || '').slice(0, 200));
      return { ok: false, status: 'error', code: response.status };
    }
    return { ok: true, status: 'ok' };
  } catch (error) {
    console.error('telegram send error:', error && error.message ? error.message : error);
    return { ok: false, status: 'error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// يُستدعى بعد الرد عبر waitUntil مثل الإشعارات الفورية
async function deliverTelegram(env, session, applied) {
  if (!telegramConfig(env)) return { ok: false, status: 'disabled' };
  const text = buildTelegramDigest(session, applied);
  if (!text) return { ok: false, status: 'empty' };
  return sendTelegram(env, text);
}

/* ───────────── SLA والتصعيد ───────────── */
// أهداف SLA بساعات حسب الأولوية (مطابقة لجدول SLA Targets في README).
// الاستجابة = وقت أول إجراء (نقل من «جديدة»)؛ الإنجاز = وقت الحل.
const SLA_HOURS = {
  critical: { response: 2, resolution: 24 },
  urgent: { response: 24, resolution: 72 },
  normal: { response: 48, resolution: 168 }
};
const SLA_CHECK_INTERVAL = 5 * 60 * 1000;

function slaTargets(priority) {
  return SLA_HOURS[priority] || SLA_HOURS.normal;
}

function addHoursIso(iso, hours) {
  const base = Date.parse(iso);
  const t = Number.isFinite(base) ? base : Date.now();
  return new Date(t + hours * 3600000).toISOString();
}

// يضمن وجود حقول SLA في الشكوى (للطلبات القديمة قبل هذه الميزة أيضًا).
// previousPriority: الأولوية السابقة (إن وُجدت) للكشف عن تغيّر الأولوية وإعادة حساب الأهداف.
// يعيد true إن عُدّلت الشكوى.
function ensureComplaintSla(record, previousPriority) {
  if (!record || !record.id) return false;
  let changed = false;
  const priority = record.priority || 'normal';
  const targets = slaTargets(priority);
  const created = record.createdAt || new Date().toISOString();
  if (!record.createdAt) { record.createdAt = created; changed = true; }
  // كشف تغيّر الأولوية: إن كانت الأولوية السابقة مسجّلة ومختلفة، أعد حساب الأهداف
  const oldPriority = (previousPriority !== undefined) ? previousPriority : record.slaPriority;
  const priorityChanged = oldPriority !== undefined && oldPriority !== null && String(oldPriority) !== String(priority);
  if (!record.slaResponseDueAt || priorityChanged) { record.slaResponseDueAt = addHoursIso(created, targets.response); changed = true; }
  if (!record.slaResolutionDueAt || priorityChanged) { record.slaResolutionDueAt = addHoursIso(created, targets.resolution); changed = true; }
  if (record.slaResponseBreached === undefined) { record.slaResponseBreached = false; changed = true; }
  if (record.slaResolutionBreached === undefined) { record.slaResolutionBreached = false; changed = true; }
  if (record.slaPriority !== priority) { record.slaPriority = priority; changed = true; }
  return changed;
}

function slaPriorityLabel(priority) {
  if (priority === 'critical') return 'حرجة';
  if (priority === 'urgent') return 'عاجلة';
  return 'عادية';
}

// فحص SLA وتصعيد الشكاوى المتأخرة: إنشاء إشعارات لمدير المصلحة ورئيس المصلحة المعنية
// مرة كل SLA_CHECK_INTERVAL على الأكثر، مع معرّف ثابت يوميًا لمنع التكرار.
async function maybeEscalateSla(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'sla_checked_at'").first();
  const last = Number(row && row.value) || 0;
  const now = Date.now();
  if (now - last < SLA_CHECK_INTERVAL) return { skipped: true };
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('sla_checked_at', ?)").bind(String(now)).run();

  const complaints = await loadCollection(env, 'complaints');
  const users = await loadCollection(env, 'users');
  const mayors = users.filter(function (u) { return (u.role === 'mayor' || u.role === 'admin') && u.isActive !== false; });
  const day = new Date().toISOString().slice(0, 10);
  let changed = false;
  let created = 0;

  for (const c of complaints) {
    let cChanged = false;
    const slaChanged = ensureComplaintSla(c);
    if (slaChanged) {
      await env.DB.prepare('UPDATE records SET data = ?, updated_at = ?, rev = ' + NEXT_REV + ' WHERE collection = ? AND id = ?')
        .bind(JSON.stringify(c), stamp(c), 'complaints', String(c.id)).run();
      cChanged = true;
    }
    const status = c.status;
    let breachKind = null;
    let due = null;
    if (status === 'new' && c.slaResponseDueAt && now > Date.parse(c.slaResponseDueAt)) { breachKind = 'response'; due = c.slaResponseDueAt; }
    else if (status === 'in_progress' && c.slaResolutionDueAt && now > Date.parse(c.slaResolutionDueAt)) { breachKind = 'resolution'; due = c.slaResolutionDueAt; }
    if (!breachKind) {
      if (cChanged) changed = true;
      continue;
    }

    let breachFlagChanged = false;
    if (breachKind === 'response' && !c.slaResponseBreached) { c.slaResponseBreached = true; breachFlagChanged = true; }
    if (breachKind === 'resolution' && !c.slaResolutionBreached) { c.slaResolutionBreached = true; breachFlagChanged = true; }
    if (breachFlagChanged) {
      await env.DB.prepare('UPDATE records SET data = ?, updated_at = ?, rev = ' + NEXT_REV + ' WHERE collection = ? AND id = ?')
        .bind(JSON.stringify(c), stamp(c), 'complaints', String(c.id)).run();
      cChanged = true;
    }

    const overdueHours = Math.max(1, Math.round((now - Date.parse(due)) / 3600000));
    const kindLabel = breachKind === 'response' ? 'استجابة' : 'إنجاز';
    const ref = c.referenceNo || c.id;
    const prioLabel = slaPriorityLabel(c.priority);
    const recipients = mayors.slice();
    if (c.assignedTo) {
      const tech = users.find(function (u) { return u.id === c.assignedTo; });
      if (tech) recipients.push(tech);
    }
    let createdHere = 0;
    for (const u of recipients) {
      const note = {
        id: 'n-sla-' + breachKind + '-' + safeId(c.id) + '-' + safeId(u.id) + '-' + day,
        userId: u.id,
        message: '⏰ تجاوز SLA (' + kindLabel + ') للطلب ' + ref + ' — الأولوية ' + prioLabel + ' — تأخر ' + overdueHours + ' ساعة',
        complaintId: c.id,
        createdAt: new Date().toISOString(),
        read: false
      };
      const res = await env.DB.prepare(INSERT_RECORD_IGNORE)
        .bind('notifications', note.id, stamp(note), JSON.stringify(note)).run();
      if (res && res.meta && Number(res.meta.changes) > 0) { created += 1; createdHere += 1; }
    }
    if (createdHere > 0) changed = true;
    if (cChanged) changed = true;
  }

  if (changed) await syncRev(env);
  return { skipped: false, created: created, checked: complaints.length };
}

/* ───────────── حدّ محاولات الدخول ───────────── */
function throttleKey(request, username) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  return ip + '|' + String(username || '').toLowerCase();
}

// عدّاد محاولات الفشل محفوظ في meta، لا في ذاكرة العامل الواحد. ذاكرة العامل
// تنسى العدّ عند تحوّل الطلبات إلى نسخ أخرى، فلا يعمل الحدّ حيًّا. المفتاح
// مُجزّأ لا يُحفظ فيه عنوان المصدر ولا اسم المستخدم كما هما.
async function throttleHash(key) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(key));
  return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}
async function readThrottleEntry(env, hashed) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?")
    .bind('throttle:' + hashed).first();
  if (!row || !row.value) return null;
  const parsed = JSON.parse(row.value);
  if (!parsed || typeof parsed !== 'object') return null;
  if (Date.now() - Number(parsed.first || 0) > FAIL_WINDOW) {
    await env.DB.prepare("DELETE FROM meta WHERE key = ?")
      .bind('throttle:' + hashed).run();
    return null;
  }
  return { count: Number(parsed.count || 0), first: Number(parsed.first || 0) };
}
async function readThrottle(env, key) {
  try { return await readThrottleEntry(env, await throttleHash(key)); }
  catch (e) { return null; }
}
// زيادة العدّاد بعبارة واحدة داخل قاعدة البيانات: القراءة ثم الكتابة منفصلتين
// تضيّعان زيادة عند التزامن، فتصل محاولات متزامنة فوق الحدّ. هنا تحسب قاعدة
// البيانات نفسها القيمة الجديدة من القيمة المخزّنة في اللحظة نفسها، وتُعيدها
// بقائمة RETURNING نفسها فيُرفض صاحب المحاولة التي تجاوزت الحدّ. نافذة منتهية
// تبدأ عدًّا جديدًا (1) بوقت بداية جديد، وإلّا يُزاد العدّ ويبقى بدؤه.
// عند أي خطأ لا يُمسّ السطر القائم أبدًا: يعيد (0) فيرفض المتصل الطلب بلا عدّ،
// فلا مسار بديل يُصفّر عدّاد الرمز الصحيح ولا غيره (كما كان INSERT OR REPLACE).
async function incrementThrottle(env, key, windowMs) {
  const hashed = 'throttle:' + (await throttleHash(key));
  const now = Date.now();
  try {
    const row = await env.DB.prepare(
      "INSERT INTO meta (key, value) VALUES (?, json_object('count', 1, 'first', ?)) " +
      "ON CONFLICT(key) DO UPDATE SET value = json_object(" +
      "'count', CASE WHEN ? - COALESCE(CAST(json_extract(meta.value, '$.first') AS INTEGER), 0) > ? THEN 1 " +
      "ELSE COALESCE(CAST(json_extract(meta.value, '$.count') AS INTEGER), 0) + 1 END, " +
      "'first', CASE WHEN ? - COALESCE(CAST(json_extract(meta.value, '$.first') AS INTEGER), 0) > ? THEN ? " +
      "ELSE COALESCE(CAST(json_extract(meta.value, '$.first') AS INTEGER), 0) END) " +
      "RETURNING value"
    ).bind(hashed, now, now, windowMs, now, windowMs, now).first();
    if (!row || !row.value) return 0;
    const parsed = JSON.parse(row.value);
    const count = Number(parsed && parsed.count);
    return Number.isFinite(count) ? count : 0;
  } catch (e) { return 0; }
}
async function clearThrottle(env, key) {
  try {
    await env.DB.prepare("DELETE FROM meta WHERE key = ?")
      .bind('throttle:' + (await throttleHash(key))).run();
  } catch (e) {}
}
async function tooManyAttempts(env, key) {
  const entry = await readThrottle(env, key);
  return !!entry && entry.count >= MAX_FAILS;
}
// تُعيد true عندما يجب رفض المحاولة الحالية: بلغ العدّ الذرّي الجديد الحدَّ،
// أو تعذّرت الزيادة أصلًا (0) فنُغلق احتياطًا ولا نردّ الخطأ الأصلي مكشوفًا.
async function recordFailure(env, key) {
  const count = await incrementThrottle(env, key, FAIL_WINDOW);
  return count === 0 || count > MAX_FAILS;
}
async function clearFailures(env, key) { await clearThrottle(env, key); }
// تراكم مفاتيح meta: كل فشل ناجح يبقى حتى يزوره صاحبه بعد انقضاء النافذة أو
// يحذفه نجاح لاحق. مفتاح لم يُعاد لمسه أبدًا يبقى للأبد. التنظيف بتكاسل على
// نفس نمط اللقطات التلقائية: عندما يزيد العدد عن السقف يُحذف المنتهي دفعة
// واحدة. لا يوجد Cron تكميلي، ولا جدول ولا خدمة جديدة.
let throttleSweepAt = 0;
const THROTTLE_SWEEP_MS = 60 * 60 * 1000;
const THROTTLE_SWEEP_MAX = 1000;
async function sweepThrottles(env) {
  const now = Date.now();
  if (now - throttleSweepAt < THROTTLE_SWEEP_MS) return;
  throttleSweepAt = now;
  try {
    const rows = await env.DB.prepare("SELECT key, value FROM meta WHERE key LIKE 'throttle:%'")
      .limit(THROTTLE_SWEEP_MAX + 1).all();
    const keys = ((rows && rows.results) || []);
    if (keys.length <= THROTTLE_SWEEP_MAX) return;
    const stmt = env.DB.prepare("DELETE FROM meta WHERE key = ?");
    const batch = [];
    for (const row of keys) {
      let parsed = null;
      try { parsed = JSON.parse(row.value || '{}'); } catch (e) { parsed = null; }
      if (!parsed || typeof parsed !== 'object' || now - Number(parsed.first || 0) > FAIL_WINDOW) batch.push(stmt.bind(String(row.key)));
    }
    if (batch.length) await env.DB.batch(batch);
  } catch (e) {}
}
function scheduleThrottleSweep(env, ctx) {
  const sweep = sweepThrottles(env);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sweep);
  else sweep.catch(function () {});
}
async function recordResetFailureAndSweep(env, key, ctx) {
  const rejected = await recordResetFailure(env, key);
  scheduleThrottleSweep(env, ctx);
  return rejected;
}

// حدّ محاولات رمز التصفير: عدّاد مستقل محفوظ في meta بالمفتاح المُجزّأ.
// يقفل على عنوان المصدر وحده بعد فشل متكرر، فلا يُخمَّن الرمز من أي مصدر آخر.
function resetThrottleKey(request) {
  return 'reset|' + (request.headers.get('cf-connecting-ip') || 'local');
}
async function tooManyResetAttempts(env, key) {
  const entry = await readThrottle(env, key);
  return !!entry && entry.count >= MAX_RESET_FAILS;
}
async function recordResetFailure(env, key) {
  const count = await incrementThrottle(env, key, RESET_FAIL_WINDOW);
  return count === 0 || count > MAX_RESET_FAILS;
}

/* ───────────── لقطة احتياطية تلقائية في R2 ─────────────
   لا يوجد Cron في Sites المجاني، لذا تُلتقط اللقطة بتكاسل: أول طلب API بعد
   انقضاء BACKUP_INTERVAL_DAYS يكتب نسخة كاملة في R2 ويحذف ما زاد عن آخر 4. */

// يبني جسم النسخة (JSON) وأعداد كل مجموعة — لا يشمل الحسابات
async function buildBackupBody(env) {
  const all = await loadAll(env);
  const collections = {};
  const counts = {};
  for (const name of BACKUP_COLLECTIONS) {
    collections[name] = all[name] || [];
    counts[name] = collections[name].length;
  }
  const exportedAt = new Date().toISOString();
  const body = JSON.stringify({
    app: 'صوت المواطن — المصلحة',
    exportedAt: exportedAt,
    rev: await readRev(env),
    counts: counts,
    collections: collections
  }, null, 2);
  return { body: body, counts: counts, exportedAt: exportedAt };
}

// لقطات R2 الحالية مرتبة من الأحدث إلى الأقدم
async function listAutoBackups(env) {
  if (!env.FILES) return [];
  const page = await env.FILES.list({ prefix: AUTO_BACKUP_PREFIX });
  return ((page && page.objects) || []).map(function (object) {
    const uploaded = object.uploaded ? new Date(object.uploaded).getTime() : 0;
    return { key: object.key, size: Number(object.size) || 0, at: uploaded };
  }).sort(function (a, b) { return b.at - a.at || (a.key < b.key ? 1 : -1); });
}

// حجز الحق في إنشاء لقطة الآن: كتابة شرطية تمنع تكرار اللقطات عند الطلبات المتزامنة
async function claimAutoBackup(env, now) {
  const res = await env.DB.prepare(
    "INSERT INTO meta (key, value) VALUES ('last_auto_backup_at', ?) " +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(meta.value AS INTEGER) <= ?'
  ).bind(String(now), String(now - BACKUP_INTERVAL_DAYS * 86400000)).run();
  return !!(res && res.meta && Number(res.meta.changes) > 0);
}

// يُستدعى فقط من maybeAutoBackup بعد التأكد من وجود R2 واستحقاق الموعد
async function runAutoBackup(env) {
  const now = Date.now();
  if (!(await claimAutoBackup(env, now))) return { skipped: 'not-due' };
  try {
    const payload = await buildBackupBody(env);
    const key = AUTO_BACKUP_PREFIX + 'sawt-backup-' + payload.exportedAt.slice(0, 10) + '-' + now + '.json';
    const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload.body));
    const hashHex = Array.from(new Uint8Array(hashBuffer)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    await env.FILES.put(key, payload.body, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { sha256: hashHex }
    });
    await env.FILES.put(key + '.sha256', hashHex + '  ' + key.split('/').pop() + '\n', {
      httpMetadata: { contentType: 'text/plain; charset=utf-8' }
    });
    await bumpFileEstimate(env, payload.body.length + hashHex.length + 16, 2);

    const list = await listAutoBackups(env);
    const extra = list.slice(AUTO_BACKUP_KEEP);
    for (const item of extra) {
      await env.FILES.delete(item.key);
      await env.FILES.delete(item.key + '.sha256');
      await bumpFileEstimate(env, -item.size, -1);
    }
    return { key: key, counts: payload.counts, pruned: extra.length };
  } catch (err) {
    // لا نحجب المحاولة أسبوعًا كاملًا بسبب خطأ عابر: نعيدها بعد 6 ساعات
    await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_auto_backup_at', ?)")
      .bind(String(now - BACKUP_INTERVAL_DAYS * 86400000 + 6 * 3600000)).run().catch(function () {});
    return { error: String((err && err.message) || err) };
  }
}

let autoBackupCheckedAt = 0;

// فحص رخيص أولًا (ذاكرة العزل ثم meta) قبل أي كتابة
async function maybeAutoBackup(env) {
  if (!env.FILES) return null;
  const now = Date.now();
  if (now - autoBackupCheckedAt < AUTO_BACKUP_CHECK_MS) return null;
  autoBackupCheckedAt = now;
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_auto_backup_at'").first();
  const last = row && Number(row.value) ? Number(row.value) : 0;
  if (last && now - last < BACKUP_INTERVAL_DAYS * 86400000) return null;
  return runAutoBackup(env);
}

async function handleRequest(request, env, ctx) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    if (!env.DB) {
      return json(503, { ok: false, error: 'قاعدة البيانات غير مربوطة' });
    }

    try {
      await ensureSchema(env);

      // تنظيف مفاتيح throttle المنتهية بتكاسل (لا يعطّل الطلب الحالي)
      const sweepTask = sweepThrottles(env);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sweepTask);
      else sweepTask.catch(function () {});

      // لقطة أسبوعية تلقائية في R2 (لا تعطّل الطلب الحالي)
      const backupTask = maybeAutoBackup(env);
      if (backupTask) {
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(backupTask);
        else backupTask.catch(function () {});
      }

      if (url.pathname === '/api/health' && request.method === 'GET') {
        const counts = {};
        const rows = await env.DB.prepare(
          'SELECT collection, COUNT(*) AS n FROM records GROUP BY collection'
        ).all();
        COLLECTIONS.forEach(function (name) { counts[name] = 0; });
        (rows.results || []).forEach(function (row) { counts[row.collection] = Number(row.n) || 0; });
        return json(200, {
          ok: true,
          demo: isDemo(env),
          // حصة اليوم ومدة التجربة: تقرأهما الواجهة فتضبط عدّاد الطلبات والعدّ التنازلي
          demoDailyLimit: dailyComplaintLimit(env),
          demoTrialDays: isDemo(env) ? DEMO_TRIAL_DAYS : 0,
          rev: await readRev(env),
          updatedAt: new Date().toISOString(),
          counts: counts
        });
      }

      /* ── تصفير النسخة التجريبية: يحذف ما أنشأه المتجرّبون ويعيد البيانات الأولى ──
         لا وجود له في الإنتاج: بلا DEMO_MODE و DEMO_RESET_TOKEN يعيد 404. */
      if (url.pathname === '/api/demo/reset' && request.method === 'POST') {
        const token = String(env.DEMO_RESET_TOKEN || '');
        if (!isDemo(env) || !token) return json(404, { ok: false, error: 'غير موجود' });
        const resetKey = resetThrottleKey(request);
        if (await tooManyResetAttempts(env, resetKey)) {
          return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
        }
        if (String(request.headers.get('x-demo-token') || '') !== token) {
          if (await recordResetFailureAndSweep(env, resetKey, ctx)) {
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          return json(403, { ok: false, error: 'رمز التصفير غير صحيح' });
        }
        await clearFailures(env, resetKey);
        await resetDemo(env);
        return json(200, { ok: true, message: 'أُعيدت النسخة التجريبية إلى بياناتها الأولى' });
      }

      /* ── الدخول كزائر تجريبي: حساب خاص بكل زائر بضغطة واحدة (في الديمو وحده) ──
         لكل زائر بطاقة مواطن وحساب خاص، فتصبح له حصة اليوم وحدها (3 طلبات)،
         ولا يزاحم غيره على حساب citizen المشترك. بلا DEMO_MODE يعيد 404. */
      if (url.pathname === '/api/demo/guest' && request.method === 'POST') {
        if (!isDemo(env)) return json(404, { ok: false, error: 'غير موجود' });
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        if (!secretOf(env)) return json(503, { ok: false, error: 'الخادم غير مهيّأ للمصادقة — تواصل مع مدير النظام' });
        const ip = request.headers.get('cf-connecting-ip') || 'local';
        if (hitLimit(signupHits, 'guest|' + ip, MAX_GUESTS_PER_IP, SIGNUP_WINDOW)) {
          return json(429, { ok: false, error: 'محاولات كثيرة — انتظر قليلًا ثم أعد المحاولة' });
        }
        const nowIso = new Date().toISOString();
        const guestNo = 1000 + Math.floor(Math.random() * 9000);
        const districts = await readDistricts(env);
        const address = districts[Math.floor(Math.random() * districts.length)] || districts[0] || '';
        const citizenId = newId('cit');
        const citizen = {
          id: citizenId,
          fullName: 'زائر تجريبي #' + guestNo,
          phone: '05' + String(Math.floor(10000000 + Math.random() * 89999999)),
          address: address,
          status: 'active',
          createdAt: nowIso,
          updatedAt: nowIso
        };
        const guest = {
          id: newId('u'),
          username: 'guest-' + crypto.randomUUID().replace(/-/g, '').slice(0, 5),
          fullName: citizen.fullName,
          role: 'citizen',
          citizenId: citizenId,
          passwordHash: DEMO_PASSWORD_HASH,
          passwordDefault: false,
          isActive: true,
          status: 'active',
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await env.DB.batch([
          env.DB.prepare(UPSERT_RECORD).bind('citizens', citizen.id, stamp(citizen), JSON.stringify(citizen)),
          env.DB.prepare(UPSERT_RECORD).bind('users', guest.id, stamp(guest), JSON.stringify(guest))
        ]);
        await syncRev(env);
        const session = sessionFor(guest);
        const token = await signToken(env, session);
        return json(200, { ok: true, session: session }, { 'Set-Cookie': sessionCookie(token) });
      }

      /* ── صورة مرفقة (R2): لا تُخدَم إلا لمن يحق له رؤية الشكوى ── */
      if (url.pathname.indexOf('/api/file/') === 0 && request.method === 'GET') {
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        const key = decodeURIComponent(url.pathname.slice('/api/file/'.length));
        if (!env.FILES || !MEDIA_KEY_RE.test(key)) return json(404, { ok: false, error: 'غير موجود' });
        const parts = key.split('/');
        const ownerId = parts[1];
        if (parts[0] === 'complaints') {
          // صورة شكوى: لا تُخدَم إلا لمن يحق له رؤية الشكوى نفسها
          const complaint = parseRecord(await env.DB.prepare(
            "SELECT data FROM records WHERE collection = 'complaints' AND id = ?"
          ).bind(ownerId).first());
          if (!complaint || !visibleComplaints(session, [complaint]).length) {
            return json(403, { ok: false, error: 'غير مصرّح' });
          }
        } else {
          // صورة شخصية: للموظفين، وللمواطن صاحبها وحده
          const staff = session.role === 'mayor' || session.role === 'admin' || session.role === 'technical';
          const owner = session.userId === ownerId || session.citizenId === ownerId;
          if (!staff && !owner) return json(403, { ok: false, error: 'غير مصرّح' });
        }
        const object = await env.FILES.get(key);
        if (!object) return json(404, { ok: false, error: 'غير موجود' });
        return new Response(object.body, {
          headers: {
            'Content-Type': (object.httpMetadata && object.httpMetadata.contentType) || 'image/jpeg',
            'Cache-Control': 'private, max-age=31536000, immutable'
          }
        });
      }

      /* ── ترحيل مرفقات قديمة من base64 إلى R2 (مرة واحدة، إضافي) ── */
      if (url.pathname === '/api/migrate-attachments' && request.method === 'POST') {
        const session = await sessionOf(request, env);
        if (!session || (session.role !== 'admin' && session.role !== 'mayor')) {
          return json(403, { ok: false, error: 'غير مصرّح' });
        }
        if (!env.FILES) return json(503, { ok: false, error: 'مخزن الملفات غير مربوط' });
        const moved = [];
        for (const name of ['complaints', 'users', 'citizens']) {
          for (const record of await loadCollection(env, name)) {
            const migrated = name === 'complaints'
              ? await storeAttachments(env, record)
              : await storeProfilePhoto(env, record);
            if (!migrated) continue;
            await env.DB.prepare(UPSERT_RECORD)
              .bind(name, String(record.id), stamp(record), JSON.stringify(record)).run();
            moved.push(record.referenceNo || record.fullName || record.id);
          }
        }
        if (moved.length) await syncRev(env);
        return json(200, { ok: true, moved: moved.length, references: moved });
      }

      /* ── مسح لمرة واحدة: ما لا يشير إليه أي سجل في R2 يُحذف (ملفات يتيمة قديمة) ── */
      if (url.pathname === '/api/cleanup-orphan-files' && request.method === 'POST') {
        const session = await sessionOf(request, env);
        if (!session || (session.role !== 'admin' && session.role !== 'mayor')) {
          return json(403, { ok: false, error: 'غير مصرّح' });
        }
        if (!env.FILES) return json(503, { ok: false, error: 'مخزن الملفات غير مربوط' });
        // بحث نصي عن المفتاح في كل بيانات السجلات: أي ذكر يمنع الحذف (متحفّظ).
        // المفاتيح من مقاطع [A-Za-z0-9_-] بلا نقاط، فلا يكون مفتاح جزءًا من مفتاح آخر:
        // الخطأ الوحيد الممكن هو «مرجع وهمي» يُبقي ملفًا، ولا يُحذف ملف حيّ.
        const rows = await env.DB.prepare('SELECT data FROM records').all();
        const referenced = (rows.results || []).map(function (row) { return String(row.data || ''); }).join('\n');
        const dryRun = url.searchParams.get('dry') === '1';
        // ملف رُفع للتوّ قد تكون صورته من push لم يُكتب سجله بعد (أو وقت رفعه غير معروف): لا يُحذف
        const cutoff = Date.now() - ORPHAN_GRACE_MS;
        const orphans = [];
        let scanned = 0;
        let recent = 0;
        let cursor;
        do {
          const page = await env.FILES.list(cursor ? { cursor: cursor } : {});
          for (const object of (page && page.objects) || []) {
            scanned += 1;
            const uploaded = object.uploaded instanceof Date ? object.uploaded.getTime() : Date.parse(object.uploaded || '');
            if (referenced.indexOf(object.key) >= 0) continue;
            if (!(uploaded > 0) || uploaded > cutoff) { recent += 1; continue; }
            orphans.push(object.key);
            if (!dryRun) {
              await env.FILES.delete(object.key);
              await bumpFileEstimate(env, -(Number(object.size) || 0), -1);
            }
          }
          cursor = page && page.truncated ? page.cursor : undefined;
        } while (cursor);
        return json(200, { ok: true, dryRun: dryRun, scanned: scanned, deleted: orphans.length, recent: recent, keys: orphans.slice(0, 100) });
      }

      /* ── تغيير كلمة المرور الخاصة بالحساب الحالي ── */
      if (url.pathname === '/api/change-password' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        // النسخة التجريبية: حسابات مشتركة، تغيير كلمة المرور يُقفل الجميع حتى التصفير
        if (isDemo(env)) return json(403, { ok: false, error: 'تغيير كلمة المرور غير متاح في النسخة التجريبية' });
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        if (!secretOf(env)) return json(503, { ok: false, error: 'الخادم غير مهيّأ للمصادقة — تواصل مع مدير النظام' });
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const currentPassword = String((payload && payload.currentPassword) || '');
        const newPassword = String((payload && payload.newPassword) || '');
        if (!currentPassword) return json(400, { ok: false, error: 'أدخل كلمة المرور الحالية' });
        if (newPassword.length < 8) return json(400, { ok: false, error: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل' });
        if (newPassword === currentPassword) return json(400, { ok: false, error: 'اختر كلمة مرور مختلفة عن الحالية' });
        const key = throttleKey(request, 'cp-' + session.username);
        if (await tooManyAttempts(env, key)) return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
        const user = (await loadCollection(env, 'users')).find(function (u) {
          return String(u.id) === String(session.userId);
        });
        if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
          if (await recordFailure(env, key)) {
            scheduleThrottleSweep(env, ctx);
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          scheduleThrottleSweep(env, ctx);
          return json(403, { ok: false, error: 'كلمة المرور الحالية غير صحيحة' });
        }
        await clearFailures(env, key);
        const updated = Object.assign({}, user, {
          passwordHash: await hashPassStrong(newPassword),
          passwordDefault: false,
          updatedAt: new Date().toISOString()
        });
        await env.DB.prepare(UPSERT_RECORD)
          .bind('users', String(updated.id), stamp(updated), JSON.stringify(updated)).run();
        await syncRev(env);
        return json(200, { ok: true });
      }

      /* ── مزوّدو الدخول المتاحون (تقرأهم الصفحة لتُظهر زر Google) ── */
      if (url.pathname === '/api/auth/providers' && request.method === 'GET') {
        const clientId = GOOGLE_AUTH_ENABLED ? googleClientId(env) : null;
        return json(200, {
          ok: true,
          google: clientId ? { clientId: clientId } : null,
          password: true
        });
      }

      /* ── الدخول المباشر بحساب Google (بوابة المواطن) ── */
      if (url.pathname === '/api/auth/google' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        if (!secretOf(env)) {
          return json(503, { ok: false, error: 'الخادم غير مهيّأ للمصادقة — تواصل مع مدير النظام' });
        }
        const ip = request.headers.get('cf-connecting-ip') || 'local';
        const key = 'google|' + ip;
        if (await tooManyAttempts(env, key)) {
          return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
        }

        let body = null;
        try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
        if (!body || typeof body !== 'object') {
          return json(400, { ok: false, error: 'صيغة الطلب غير صحيحة' });
        }

        const verified = await verifyGoogleCredential(env, body.credential);
        if (verified.error) {
          if (await recordFailure(env, key)) {
            scheduleThrottleSweep(env, ctx);
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          scheduleThrottleSweep(env, ctx);
          return json(verified.status, { ok: false, error: verified.error });
        }

        const email = verified.email;
        const users = await loadCollection(env, 'users');
        const citizens = await loadCollection(env, 'citizens');
        const citizen = citizens.find(function (c) {
          return String(c.email || '').trim().toLowerCase() === email;
        });
        let user = citizen
          ? users.find(function (u) { return u.role === 'citizen' && u.citizenId === citizen.id; })
          : null;
        if (!user) {
          user = users.find(function (u) {
            return String(u.email || '').trim().toLowerCase() === email ||
              String(u.username || '').trim().toLowerCase() === email;
          });
        }
        if (user && user.role !== 'citizen') {
          return json(403, { ok: false, error: 'هذا البريد مسجّل لحساب موظّف — استعمل بوابة الموظفين' });
        }
        const blocker = await approvalBlocker(env, user);
        if (blocker) return json(403, blocker);
        // حسابات البذرة لا تصح بجلسة Google خارج وضع العرض أيضًا
        if (demoSeedBlocked(env, user)) {
          return json(403, { ok: false, error: 'هذا الحساب للتجريب فقط' });
        }
        if (user && user.isActive === false) {
          return json(403, { ok: false, error: 'هذا الحساب معطّل — راجعوا مدير النظام' });
        }

        // لا إنشاءَ حساب من نافذة Google: التسجيل مسار واحد في «حساب جديد»،
        // وهذه النافذة للدخول فقط بعد تسجيل الحساب والتحقّق من بريده بحساب Google.
        if (!user) {
          return json(404, {
            ok: false,
            code: 'NOT_REGISTERED',
            error: 'لا يوجد حساب بهذا البريد — أنشئ حسابك من «حساب جديد» ثم تحقّق من بريدك بحساب Google'
          });
        }
        // بريد مسجّل بكلمة مرور فقط (بلا تحقّق من Google) لا يُفتح بحساب Google
        if (user.emailVerified !== true && user.authProvider !== 'google') {
          return json(403, {
            ok: false,
            error: 'هذا البريد مسجّل بكلمة مرور ولم يُوثَّق بحساب Google — ادخل باسم المستخدم وكلمة المرور'
          });
        }

        await clearFailures(env, key);
        const updated = Object.assign({}, user, {
          lastLogin: new Date().toISOString(),
          authProvider: 'google',
          emailVerified: true,
          googleSub: user.googleSub || verified.sub || null
        });
        await env.DB.prepare(UPSERT_RECORD)
          .bind('users', String(updated.id), stamp(updated), JSON.stringify(updated)).run();
        user = updated;

        // سجل التدقيق: كل دخول بحساب Google يُحفظ في مجموعة audit (يُصدَّر مع /api/export)
        const nowIso = new Date().toISOString();
        const entry = {
          id: newId('log'),
          complaintId: null,
          userId: user.id,
          userName: user.fullName || email,
          action: 'citizen_login_google',
          provider: 'google',
          email: email,
          timestamp: nowIso
        };
        await env.DB.prepare(INSERT_RECORD_IGNORE)
          .bind('audit', entry.id, stamp(entry), JSON.stringify(entry)).run();
        await syncRev(env);

        const session = sessionFor(user);
        const token = await signToken(env, session);
        return json(200, {
          ok: true,
          session: session
        }, { 'Set-Cookie': sessionCookie(token) });
      }

      /* ── تسجيل الدخول ── */
      if (url.pathname === '/api/login' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const username = String((payload && payload.username) || '').trim().toLowerCase();
        const password = String((payload && payload.password) || '');
        const requestedPortal = String((payload && payload.portal) || 'staff');
        const portal = Object.prototype.hasOwnProperty.call(PORTAL_ROLES, requestedPortal) ? requestedPortal : 'staff';

        if (!username || !password) {
          return json(400, { ok: false, error: 'أدخل اسم المستخدم وكلمة المرور' });
        }
        if (!secretOf(env)) {
          return json(503, { ok: false, error: 'الخادم غير مهيّأ للمصادقة — تواصل مع مدير النظام' });
        }

        const key = throttleKey(request, username);
        if (await tooManyAttempts(env, key)) {
          return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
        }

        const users = await loadCollection(env, 'users');
        const user = users.find(function (u) {
          return String(u.username || '').toLowerCase() === username;
        });

        // حسابات البذرة التجريبية لا تعمل خارج وضع العرض إطلاقًا، ولو صحّت كلمتها:
        // كلماتها معروفة في الدليل، فتُرفض قبل أي تحقق من الكلمة أو كشف لوجود الحساب
        if (demoSeedBlocked(env, user)) {
          if (await recordFailure(env, key)) {
            scheduleThrottleSweep(env, ctx);
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          scheduleThrottleSweep(env, ctx);
          return json(403, { ok: false, error: 'هذا الحساب للتجريب فقط' });
        }

        // النسخة التجريبية: الدخول باسم مدير النظام لمالك النسخة وحده.
        // كلمة المرور هي رمز التصفير (DEMO_RESET_TOKEN)، وكلمة 123456 لا تعمل له.
        const demoAdmin = !!(isDemo(env) && user && user.role === 'admin');
        const ownerKey = demoAdmin ? String(env.DEMO_RESET_TOKEN || '') : '';
        const ownerLogin = !!ownerKey && password === ownerKey;
        if (demoAdmin && !ownerLogin) {
          if (await recordFailure(env, key)) {
            scheduleThrottleSweep(env, ctx);
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          scheduleThrottleSweep(env, ctx);
          return json(401, { ok: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
        }
        if (!user || (!ownerLogin && !(await verifyPassword(password, user.passwordHash)))) {
          if (await recordFailure(env, key)) {
            scheduleThrottleSweep(env, ctx);
            return json(429, { ok: false, error: 'محاولات كثيرة — انتظر ربع ساعة ثم أعد المحاولة' });
          }
          scheduleThrottleSweep(env, ctx);
          return json(401, { ok: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
        }
        const blocker = await approvalBlocker(env, user);
        if (blocker) return json(403, blocker);
        if (user.isActive === false) {
          return json(403, { ok: false, error: 'هذا الحساب معطّل — راجعوا مدير النظام' });
        }

        const allowed = PORTAL_ROLES[portal];
        if (allowed.indexOf(user.role) === -1) {
          return json(403, {
            ok: false,
            error: portal === 'citizen' && user.role !== 'citizen'
              ? 'هذا الحساب ليس حساب رئيس حي'
              : PORTAL_HINTS[portal]
          });
        }

        await clearFailures(env, key);

        // جسر المزامنة المحلي يسجّل الدخول عند كل إعادة تشغيل، فلو حُدّث lastLogin هنا
        // لارتفع rev الإنتاج مرة في كل إعادة تشغيل بلا تغيّر في البيانات. الترويسة تخصّ
        // طلبًا واحدًا وأثرها الوحيد تخطّي طابع زمني، فلا تُمنح أي صلاحية إضافية.
        const bridgeLogin = request.headers.get('x-sync-bridge') === '1';
        // ترقية شفّافة لتجزئة قديمة عند أول دخول ناجح: كلمة المرور نفسها لا تتغيّر
        const upgradedHash = (!bridgeLogin && needsRehash(user.passwordHash)) ? await hashPassStrong(password) : null;
        const updated = bridgeLogin ? user : Object.assign({}, user, { lastLogin: new Date().toISOString() });
        if (upgradedHash) updated.passwordHash = upgradedHash;
        updated.passwordDefault = !!user.passwordDefault || user.passwordHash === hashPass('123456');
        if (!bridgeLogin) {
          await env.DB.prepare(UPSERT_RECORD)
            .bind('users', String(user.id), stamp(updated), JSON.stringify(updated)).run();
          await syncRev(env);
        }

        const session = sessionFor(updated);
        // كلمة المرور الافتراضية تُكشف كعلم فقط (الهاش لا يُرسل للعميل أبدًا)
        session.passwordDefault = !!updated.passwordDefault || updated.passwordHash === hashPass('123456');
        const token = await signToken(env, session);
        return json(200, { ok: true, session: session }, { 'Set-Cookie': sessionCookie(token) });
      }

      /* ── الجلسة الحالية ── */
      if (url.pathname === '/api/session' && request.method === 'GET') {
        const session = await sessionOf(request, env);
        // فحص حالة الجلسة: أن يكون الزائر غير مسجّل أمر عادي وليس خطأ مصادقة،
        // فنردّ 200 مع ok:false حتى لا يظهر خطأ 401 في المتصفح قبل الدخول.
        if (!session) return json(200, { ok: false, code: 'UNAUTHENTICATED', error: 'لا توجد جلسة صالحة' });
        // يُعاد حساب العلم في كل طلب حتى يختفي التنبيه فور تغيير كلمة المرور
        const me = (await loadCollection(env, 'users')).find(function (u) {
          return String(u.id) === String(session.userId);
        });
        // جلسة حساب بذرة لا تصح خارج وضع العرض ولو بقي كوكيها
        if (!isDemo(env) && isDemoSeedSession(session)) {
          return json(200, { ok: false, code: 'UNAUTHENTICATED', error: 'لا توجد جلسة صالحة' });
        }
        // بعد تصفير النسخة التجريبية تبقى كوكي الجلسة صالحة لحساب محذوف: نُسقطها
        if (!me && isDemo(env)) return json(200, { ok: false, code: 'UNAUTHENTICATED', error: 'أُعيد ضبط النسخة التجريبية — سجّل الدخول من جديد' });
        session.passwordDefault = !!me && (me.passwordDefault === true || me.passwordHash === hashPass('123456'));
        return json(200, { ok: true, session: session, demo: isDemo(env) });
      }

      /* ── تسجيل الخروج ── */
      if (url.pathname === '/api/logout' && request.method === 'POST') {
        return json(200, { ok: true }, { 'Set-Cookie': clearCookie() });
      }

      /* ── تسجيل مواطن جديد (عام) ── */
      // قائمة الأحياء الحالية (يقبلها مدير النظام لتعديل الأسماء)
      if (url.pathname === '/api/districts' && request.method === 'GET') {
        const districts = await readDistricts(env);
        return json(200, { ok: true, districts: districts });
      }

      // حفظ أسماء الأحياء (مدير النظام وحده): كل التعديلات تُطبَّق في كتابة واحدة،
      // مع نقل حجز كل حي وتحديث بطاقات رؤسائه
      if (url.pathname === '/api/districts' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (session.role !== 'admin') {
          return json(403, { ok: false, error: 'تعديل أسماء الأحياء من صلاحية مدير النظام وحده' });
        }
        const contentType = request.headers.get('content-type') || '';
        if (contentType.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let input = null;
        try { input = JSON.parse((await request.text()) || '{}'); } catch (e) { input = null; }

        const plan = planDistrictChanges(await readDistricts(env), input && input.changes);
        if (plan.error) return json(400, { ok: false, error: plan.error });
        if (!plan.changed) {
          return json(200, { ok: true, changed: false, districts: plan.districts, updatedCitizens: 0 });
        }

        const nowIso = new Date().toISOString();
        const statements = [
          env.DB.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
            .bind(DISTRICTS_META_KEY, JSON.stringify(plan.districts))
        ];
        // حجوزات الأحياء (district:<الاسم>) تُقرأ قبل الحذف ثم تُكتب بالأسماء الجديدة،
        // فيبقى لكل حي رئيسه حتى لو تبادل حيّان اسميهما في الحفظ نفسه
        const grants = await env.DB.prepare("SELECT key, value FROM meta WHERE key LIKE 'district:%'").all();
        const holders = new Map(((grants && grants.results) || []).map(function (row) { return [row.key, row.value]; }));
        plan.renames.forEach(function (to, from) {
          statements.push(env.DB.prepare('DELETE FROM meta WHERE key = ?').bind('district:' + from));
        });
        plan.renames.forEach(function (to, from) {
          const holder = holders.get('district:' + from);
          if (holder) {
            statements.push(env.DB.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
              .bind('district:' + to, holder));
          }
        });

        // عدّاد لكل حي على حدة ليظهر في سجل التدقيق ما تأثّر بكل إعادة تسمية
        const affected = new Map();
        plan.renames.forEach(function (to, from) { affected.set(from, { citizens: 0, complaints: 0 }); });

        let updatedCitizens = 0;
        const citizens = await loadCollection(env, 'citizens');
        citizens.forEach(function (c) {
          const hit = districtRenameFor(c.address, plan.renames);
          if (!hit) return;
          const updated = Object.assign({}, c, { address: hit.text, updatedAt: nowIso });
          statements.push(env.DB.prepare(UPSERT_RECORD)
            .bind('citizens', String(c.id), stamp(updated), JSON.stringify(updated)));
          updatedCitizens += 1;
          affected.get(hit.from).citizens += 1;
        });

        // الطلبات القديمة: يتغيّر مرجع الحي (بداية location ولقطة citizenData.address)
        // دون المساس بـ updatedAt أو بالنصوص الحرة، فيبقى سجل الطلب التاريخي سليمًا
        let updatedComplaints = 0;
        const complaints = await loadCollection(env, 'complaints');
        complaints.forEach(function (c) {
          if (!c || !c.id) return;
          const location = districtRenameFor(c.location, plan.renames);
          const address = c.citizenData ? districtRenameFor(c.citizenData.address, plan.renames) : null;
          if (!location && !address) return;
          const updated = Object.assign({}, c);
          if (location) updated.location = location.text;
          if (address) updated.citizenData = Object.assign({}, c.citizenData, { address: address.text });
          statements.push(env.DB.prepare(UPSERT_RECORD)
            .bind('complaints', String(c.id), stamp(updated), JSON.stringify(updated)));
          updatedComplaints += 1;
          affected.get((location || address).from).complaints += 1;
        });

        // قيد في سجل التدقيق لكل حي أُعيدت تسميته: الاسم القديم والجديد وما تأثّر به
        plan.renames.forEach(function (to, from) {
          const counts = affected.get(from) || { citizens: 0, complaints: 0 };
          const entry = {
            id: newId('log'),
            complaintId: null,
            userId: session.userId,
            userName: session.fullName || session.username || 'مدير النظام',
            action: 'district_renamed',
            oldValue: from,
            newValue: to,
            affectedCitizens: counts.citizens,
            affectedComplaints: counts.complaints,
            timestamp: nowIso
          };
          statements.push(env.DB.prepare(INSERT_RECORD_IGNORE)
            .bind('audit', entry.id, stamp(entry), JSON.stringify(entry)));
        });

        // دفعات صغيرة: قد تكون الطلبات كثيرة، ولكل طلب حدّ لعدد الاستعلامات
        for (let i = 0; i < statements.length; i += CHUNK) {
          await env.DB.batch(statements.slice(i, i + CHUNK));
        }
        const rev = await syncRev(env);
        return json(200, {
          ok: true,
          changed: true,
          rev: rev,
          districts: plan.districts,
          updatedCitizens: updatedCitizens,
          updatedComplaints: updatedComplaints
        });
      }

      if (url.pathname === '/api/register' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        if (!secretOf(env)) {
          return json(503, { ok: false, error: 'الخادم غير مهيّأ للمصادقة — تواصل مع مدير النظام' });
        }
        // حدّ إنشاء الحسابات لكل عنوان IP قبل قراءة الجسم (رخص القراءة والكتابة)
        if (hitLimit(signupHits, 'signup|' + (request.headers.get('cf-connecting-ip') || 'local'), MAX_SIGNUPS_PER_IP, SIGNUP_WINDOW)) {
          return json(429, { ok: false, error: 'عدد كبير من إنشاء الحسابات من هذا الجهاز — أعد المحاولة بعد ساعة' });
        }
        const raw = await request.text();
        if (raw.length > 1024 * 1024) return json(413, { ok: false, error: 'حجم البيانات كبير جدًا' });
        let input = null;
        try { input = JSON.parse(raw || '{}'); } catch (e) { input = null; }
        if (!input || typeof input !== 'object') {
          return json(400, { ok: false, error: 'صيغة الطلب غير صحيحة' });
        }

        const fullName = String(input.fullName || '').trim();
        const username = String(input.username || '').trim().toLowerCase();
        const phone = normalizePhone(input.phone);
        const email = String(input.email || '').trim();
        const address = String(input.address || '').trim();
        const password = String(input.password || '');
        const photo = typeof input.photo === 'string' && input.photo.indexOf('data:image/') === 0 ? input.photo : null;
        const credential = typeof input.credential === 'string' ? input.credential : '';
        // نوع الحساب: رئيس حي (الافتراضي) أو موظف برئيس مصلحة في النسخة التجريبية
        const accountType = String(input.accountType || '') === 'employee' ? 'employee' : 'citizen';
        const department = String(input.department || '').trim();

        if (fullName.length < 3) return json(400, { ok: false, error: 'الاسم الكامل مطلوب (3 أحرف على الأقل)' });
        if (!/^[a-z0-9._-]{3,30}$/.test(username)) return json(400, { ok: false, error: 'اسم المستخدم: أحرف لاتينية أو أرقام فقط (3 إلى 30)' });
        if (!isValidPhone(phone)) return json(400, { ok: false, error: 'رقم الهاتف غير صحيح — يجب أن يكون رقمًا جزائريًا مثل 0550112233' });
        if (!isValidEmail(email)) return json(400, { ok: false, error: 'البريد الإلكتروني غير صحيح — مثال: nom@example.com' });
        if (password.length < 6) return json(400, { ok: false, error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' });
        if (accountType !== 'employee' && !address) return json(400, { ok: false, error: 'يرجى اختيار الحي' });
        if (photo && photo.length > 700 * 1024) return json(413, { ok: false, error: 'حجم الصورة كبير جدًا' });

        // نسخة تجريبية: التسجيل يُعتمد فورًا وتُتخطّى قيود التفرّد (انظر أدناه)
        const demo = isDemo(env);

        // Google auth disabled by GOOGLE_AUTH_ENABLED flag above: no credential required.
        if (GOOGLE_AUTH_ENABLED && !credential && googleClientId(env)) {
          return json(400, { ok: false, error: 'التسجيل يتطلّب التحقّق بحساب Google — أعد المحاولة من صفحة «حساب جديد»' });
        }
        let verified = null;
        if (credential) {
          const checked = await verifyGoogleCredential(env, credential);
          if (checked.error) return json(checked.status, { ok: false, error: checked.error });
          if (String(checked.email || '').toLowerCase() !== email.toLowerCase()) {
            return json(400, { ok: false, error: 'البريد المكتوب لا يطابق حساب Google الذي تم التحقّق منه' });
          }
          verified = checked;
        }

        // حساب موظف (النسخة التجريبية وحدها): ينشئه الزائر بنفسه ويُربط بمصلحة
        // من قائمة المصالح، فيرى طلبات مصلحته غير الموجّهة ولا يعدّل إلا ما يُوجّه إليه.
        if (accountType === 'employee') {
          if (!demo) {
            return json(403, { ok: false, error: 'إنشاء حسابات الموظفين من صلاحية مدير النظام وحده' });
          }
          if (DEPARTMENTS.indexOf(department) === -1) {
            return json(400, { ok: false, error: 'يرجى اختيار المصلحة' });
          }
          const employees = await loadCollection(env, 'users');
          if (employees.some(function (u) { return String(u.username || '').toLowerCase() === username; })) {
            return json(409, { ok: false, error: 'اسم المستخدم مستعمل مسبقًا' });
          }
          const nowIso = new Date().toISOString();
          const employeeId = newId('u');
          const storedPhoto = photo
            ? await putDataUrl(env, 'profiles/' + safeId(employeeId), 'photo-' + shortHash(photo), photo)
            : null;
          const employee = {
            id: employeeId,
            username: username,
            fullName: fullName,
            phone: phone,
            email: email,
            role: 'technical',
            department: department,
            authProvider: 'password',
            photo: storedPhoto ? storedPhoto.url : null,
            passwordHash: await hashPassStrong(password),
            passwordDefault: password === '123456',
            isActive: true,
            status: 'active',
            createdAt: nowIso,
            updatedAt: nowIso
          };
          await env.DB.prepare(UPSERT_RECORD)
            .bind('users', employee.id, stamp(employee), JSON.stringify(employee)).run();
          await syncRev(env);
          const employeeSession = sessionFor(employee);
          const employeeToken = await signToken(env, employeeSession);
          return json(200, { ok: true, session: employeeSession }, { 'Set-Cookie': sessionCookie(employeeToken) });
        }

        const users = await loadCollection(env, 'users');
        const citizens = await loadCollection(env, 'citizens');
        const emailKey = email.toLowerCase();
        const nameKey = normalizeName(fullName);

        // طلب مرفوض مطابق: صاحبه يعيد التقديم بعد تصحيح بياناته بدل أن يبقى هاتفه وبريده
        // محجوزين. يُطابق بالهاتف أو البريد أو اسم المستخدم — لا بالاسم — ويُعاد تقديمه
        // على السجل نفسه ولهذا لا تُمسّ قيود التدقيق السابقة ولا سبب الرفض.
        const rejectedMatches = users.filter(function (u) {
          return u.role === 'citizen' && u.status === 'rejected' &&
            (String(u.username || '').toLowerCase() === username ||
             normalizePhone(u.phone) === phone ||
             String(u.email || '').trim().toLowerCase() === emailKey);
        });
        if (rejectedMatches.length > 1) {
          return json(409, { ok: false, error: 'هذه البيانات تخصّ أكثر من طلب مرفوض — تواصل مع مدير النظام' });
        }
        const reuse = rejectedMatches[0] || null;
        const reuseCitizen = reuse
          ? citizens.find(function (c) { return String(c.id) === String(reuse.citizenId); })
          : null;
        // السجلان اللذان يُعاد التقديم عنهما (الحساب وبطاقة المواطن) يُطرحان مرة واحدة،
        // فتبقى فحوص التفرّد على السجلات الأخرى وحدها: صاحبهما يعيد تقديم بياناته فلا
        // يعارض نفسه، وسجلات غيره تبقى محجوزة كما هي.
        const ownIds = new Set();
        if (reuse) ownIds.add(String(reuse.id));
        if (reuseCitizen) ownIds.add(String(reuseCitizen.id));
        const notOwn = function (list) {
          return list.filter(function (record) { return !ownIds.has(String(record.id)); });
        };
        const otherUsers = notOwn(users);
        const otherCitizens = notOwn(citizens);

        if (otherUsers.some(function (u) { return String(u.username || '').toLowerCase() === username; })) {
          return json(409, { ok: false, error: 'اسم المستخدم مستعمل مسبقًا' });
        }
        // فحوص التفرّد: تُتخطّى في النسخة التجريبية فيتجرّب كل زائر بحسابه ولو تكرّر
        // الهاتف أو البريد أو الاسم. اسم المستخدم وحده يبقى فريدًا (مفتاح الدخول).
        if (!demo) {
          if (otherCitizens.some(function (c) { return normalizePhone(c.phone) === phone; }) ||
              otherUsers.some(function (u) { return normalizePhone(u.phone) === phone; })) {
            return json(409, { ok: false, error: 'رقم الهاتف مسجّل مسبقًا' });
          }
          if (otherCitizens.some(function (c) { return String(c.email || '').trim().toLowerCase() === emailKey; }) ||
              otherUsers.some(function (u) { return String(u.email || '').trim().toLowerCase() === emailKey; })) {
            return json(409, { ok: false, error: 'البريد الإلكتروني مسجّل مسبقًا — لا يمكن إنشاء حساب ثانٍ به' });
          }
          const nameConflict = otherCitizens.some(function (c) { return normalizeName(c.fullName) === nameKey; }) ||
              otherUsers.some(function (u) { return u.role === 'citizen' && normalizeName(u.fullName) === nameKey; });
          if (nameConflict) {
            // الاسم نفسه محفوظ في طلب مرفوض: لا يُطابق به (حتى لا يُقرأ سبب رفض غيره)،
            // لكن يُذكر الطريق: إعادة التقديم بهاتف صاحبه أو بريده
            const heldByRejection = otherUsers.some(function (u) {
              return u.role === 'citizen' && u.status === 'rejected' &&
                normalizeName(u.fullName) === nameKey;
            });
            return json(409, {
              ok: false,
              error: heldByRejection
                ? 'هذا الاسم محفوظ في طلب مرفوض — أعِد التقديم برقم الهاتف أو البريد المسجّل لتصحيح بياناتك، أو تواصل مع مدير النظام'
                : 'هذا الاسم الكامل مسجّل مسبقًا — لا يُسمح بتسجيل الاسم نفسه مرتين'
            });
          }
          if (verified && verified.sub) {
            const sub = verified.sub;
            if (otherCitizens.some(function (c) { return String(c.googleSub || '') === sub; }) ||
                otherUsers.some(function (u) { return String(u.googleSub || '') === sub; })) {
              return json(409, { ok: false, error: 'حساب Google هذا مسجّل مسبقًا — استعمل الدخول بحساب Google' });
            }
          }
        }
        // التسجيل مخصّص لرئيس الحي: حي معتمد واحد لكل حساب، ولا يتجاوز المجموع 40 حيًا
        const allowedDistricts = await readDistricts(env);
        if (allowedDistricts.indexOf(address) === -1) {
          return json(400, { ok: false, error: 'يرجى اختيار حي من أحياء المصلحة' });
        }
        // في النسخة التجريبية يتجرّب عدة زوّار الحي نفسه: يُتخطّى حجز الحي وسقفه
        if (!demo) {
          // الطلبات المعلّقة لا تحجز الحي: أكثر من شخص قد يتقدّم للحي نفسه، والمدير يختار
          if (citizens.some(function (c) {
            return String(c.address || '').trim() === address && (c.status || 'active') === 'active';
          })) {
            return json(409, { ok: false, error: 'هذا الحي له رئيس مسجّل مسبقًا — لكل حي رئيس واحد فقط' });
          }
          const districtCount = await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'district:%'"
          ).first();
          if (districtCount && Number(districtCount.n) >= MAX_DISTRICTS) {
            return json(409, { ok: false, error: 'بلغ عدد الأحياء الحد الأقصى (' + MAX_DISTRICTS + ' حيًا) — لا يمكن تسجيل حي جديد' });
          }
        }
        // في إعادة التقديم يحتفظ السجلان بمعرّفيهما (فتبقى قيود التدقيق مرتبطة بهما)
        // وبـcreatedAt الأول، ويتقدّم updatedAt وحده ليصل التعديل للعملاء.
        const nowIso = new Date().toISOString();
        const citizenId = reuseCitizen ? reuseCitizen.id : newId('cit');
        const standard = {
          fullName: fullName,
          email: email,
          authProvider: verified ? 'google' : 'password',
          emailVerified: !!verified,
          googleSub: verified ? (verified.sub || null) : null,
          status: demo ? 'active' : 'pending'
        };

        // الصورة تُخزَّن مرة واحدة ويشير إليها المواطن وحسابه بالرابط نفسه
        const storedPhoto = photo ? await putDataUrl(env, 'profiles/' + safeId(citizenId), 'photo-' + shortHash(photo), photo) : null;
        // بلا صورة جديدة تبقى الصورة السابقة (لا تُمسح بإعادة تقديم بلا صورة)
        const photoUrl = storedPhoto ? storedPhoto.url : (reuseCitizen ? (reuseCitizen.photo || null) : null);
        const citizen = Object.assign({}, standard, {
          id: citizenId,
          photo: photoUrl,
          phone: phone,
          address: address,
          createdAt: reuseCitizen ? (reuseCitizen.createdAt || nowIso) : nowIso,
          updatedAt: nowIso
        });
        const user = Object.assign({}, standard, {
          id: reuse ? reuse.id : newId('u'),
          username: username,
          passwordHash: await hashPassStrong(password),
          passwordDefault: password === '123456',
          photo: photoUrl,
          role: 'citizen',
          citizenId: citizen.id,
          isActive: demo,
          createdAt: reuse ? (reuse.createdAt || nowIso) : nowIso,
          updatedAt: nowIso
        });

        // لا حجز للحي هنا: التسجيل يُنشئ طلبًا معلّقًا، والحجز الذرّي يقع لحظة الموافقة
        const statements = [
          env.DB.prepare(UPSERT_RECORD)
            .bind('citizens', citizen.id, stamp(citizen), JSON.stringify(citizen)),
          env.DB.prepare(UPSERT_RECORD)
            .bind('users', user.id, stamp(user), JSON.stringify(user))
        ];
        // الإشعار لمدير النظام وحده: هو من يعتمد الطلب
        users.filter(function (u) { return u.role === 'admin' && u.isActive !== false; }).forEach(function (admin) {
          const note = {
            id: newId('n'),
            userId: admin.id,
            message: (reuse ? 'إعادة تقديم طلب رئيس حي: ' : 'طلب تسجيل رئيس حي جديد: ') + fullName + ' — ' + address,
            complaintId: null,
            createdAt: nowIso,
            read: false
          };
          statements.push(
            env.DB.prepare(INSERT_RECORD_IGNORE)
              .bind('notifications', note.id, stamp(note), JSON.stringify(note))
          );
        });
        await env.DB.batch(statements);
        await syncRev(env);

        // نسخة تجريبية: الحساب معتمد فورًا، فنفتح له جلسة ونعيده إلى بوابته
        if (demo) {
          const demoSession = sessionFor(user);
          const demoToken = await signToken(env, demoSession);
          return json(200, { ok: true, session: demoSession }, { 'Set-Cookie': sessionCookie(demoToken) });
        }

        // لا جلسة لطلب معلّق: الدخول يُفتح بعد موافقة مدير النظام
        return json(200, {
          ok: true,
          pending: true,
          message: 'تم استلام طلبك — يُفعّل الحساب بعد موافقة مدير النظام'
        });
      }

      /* ── اعتماد رئيس الحي أو رفضه (مدير النظام وحده) ──
         التسجيل يُنشئ طلبًا معلّقًا بلا حجز حي وبلا جلسة. الحجز الذرّي هنا في اللحظة
         التي يوافق فيها المدير، والرفض يبقي السجل للأثر ولا يمسّ الحي. */
      if ((url.pathname === '/api/admin/mayor-applications/approve' ||
           url.pathname === '/api/admin/mayor-applications/reject') && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session || session.role !== 'admin') {
          return json(403, { ok: false, error: 'مدير النظام وحده يعتمد طلبات رؤساء الأحياء' });
        }
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let body = null;
        try { body = JSON.parse(await request.text()); } catch (e) { body = null; }
        const userId = String((body && body.userId) || '').trim();
        if (!userId) return json(400, { ok: false, error: 'طلب غير صالح' });
        const approve = url.pathname.indexOf('/approve') !== -1;

        const users = await loadCollection(env, 'users');
        const citizens = await loadCollection(env, 'citizens');
        const user = users.find(function (u) { return String(u.id) === userId; });
        if (!user || user.role !== 'citizen') return json(404, { ok: false, error: 'الطلب غير موجود' });
        if ((user.status || 'active') !== 'pending') {
          return json(400, {
            ok: false,
            error: approve ? 'هذا الحساب ليس طلبًا معلّقًا' : 'لا يمكن رفض طلب غير معلّق'
          });
        }
        const citizen = citizens.find(function (c) { return String(c.id) === String(user.citizenId); });
        if (!citizen) return json(404, { ok: false, error: 'بطاقة الطلب غير موجودة' });

        const nowIso = new Date().toISOString();
        if (!approve) {
          const reason = String((body && body.reason) || '').trim().slice(0, 200) || null;
          // الحالة وupdatedAt في السجل، ومن قرّر ولماذا ومتى في قيد التدقيق وحده.
          // updatedAt يلزم: الكتابة تقبل فقط إن كانت أحدث من updated_at المخزّن
          const rejectedUser = Object.assign({}, user, { status: 'rejected', isActive: false, updatedAt: nowIso });
          const rejectedCitizen = Object.assign({}, citizen, { status: 'rejected', updatedAt: nowIso });
          // سجل التدقيق في الدفعة نفسها: لا قرار بلا قيد يذكر من قرّر ومتى وعلى أي حي
          const rejectedLog = {
            id: newId('log'),
            complaintId: null,
            userId: session.userId,
            userName: session.fullName || session.username || 'مدير النظام',
            action: 'mayor_application_rejected',
            district: String(rejectedCitizen.address || '').trim(),
            applicantId: rejectedUser.id,
            applicantName: rejectedUser.fullName || '',
            reason: reason,
            timestamp: nowIso
          };
          // إشعار لصاحب الطلب كما يُشعر عند الاعتماد: يبقى في صندوقه حتى يقرأه
          const rejectedNote = {
            id: newId('n'),
            userId: rejectedUser.id,
            message: 'رُفض طلب حسابك كرئيس حي' + (reason ? ' — السبب: ' + reason : '') + ' — صحّح بياناتك وأعد التقديم، أو تواصل مع مدير النظام',
            complaintId: null,
            createdAt: nowIso,
            read: false
          };
          await env.DB.batch([
            env.DB.prepare(UPSERT_RECORD).bind('users', rejectedUser.id, stamp(rejectedUser), JSON.stringify(rejectedUser)),
            env.DB.prepare(UPSERT_RECORD).bind('citizens', rejectedCitizen.id, stamp(rejectedCitizen), JSON.stringify(rejectedCitizen)),
            env.DB.prepare(INSERT_RECORD_IGNORE).bind('notifications', rejectedNote.id, stamp(rejectedNote), JSON.stringify(rejectedNote)),
            env.DB.prepare(INSERT_RECORD_IGNORE).bind('audit', rejectedLog.id, stamp(rejectedLog), JSON.stringify(rejectedLog))
          ]);
          await syncRev(env);
          return json(200, { ok: true, rejected: true });
        }

        const address = String(citizen.address || '').trim();
        // الحجز الذرّي هو الفحص الوحيد للحي: طلبان متزامنان لا يمرّان معًا،
        // ومفتاح عالق يرفض بـ409 بالرسالة نفسها
        const claim = await env.DB.prepare(
          'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING'
        ).bind('district:' + address, citizen.id).run();
        if (!(claim && claim.meta && Number(claim.meta.changes) > 0)) {
          return json(409, { ok: false, error: 'هذا الحي صار له رئيس قبل اعتماد الطلب' });
        }

        const activeUser = Object.assign({}, user, { status: 'active', isActive: true, updatedAt: nowIso });
        const activeCitizen = Object.assign({}, citizen, { status: 'active', updatedAt: nowIso });
        const note = {
          id: newId('n'),
          userId: activeUser.id,
          message: 'تم اعتماد حسابك كرئيس حي لـ' + address + ' — يمكنك الدخول الآن',
          complaintId: null,
          createdAt: nowIso,
          read: false
        };
        // سجل التدقيق في الدفعة نفسها: الحي والمدير والزمن تُقيَّد مع القرار
        const approvedLog = {
          id: newId('log'),
          complaintId: null,
          userId: session.userId,
          userName: session.fullName || session.username || 'مدير النظام',
          action: 'mayor_application_approved',
          district: address,
          applicantId: activeUser.id,
          applicantName: activeUser.fullName || '',
          timestamp: nowIso
        };
        await env.DB.batch([
          env.DB.prepare(UPSERT_RECORD).bind('users', activeUser.id, stamp(activeUser), JSON.stringify(activeUser)),
          env.DB.prepare(UPSERT_RECORD).bind('citizens', activeCitizen.id, stamp(activeCitizen), JSON.stringify(activeCitizen)),
          env.DB.prepare(INSERT_RECORD_IGNORE).bind('notifications', note.id, stamp(note), JSON.stringify(note)),
          env.DB.prepare(INSERT_RECORD_IGNORE).bind('audit', approvedLog.id, stamp(approvedLog), JSON.stringify(approvedLog))
        ]);
        await syncRev(env);
        return json(200, { ok: true, approved: true });
      }

      /* ── ربط بريد حساب مسجّل بكلمة مرور بحساب Google من داخل البوابة ──
         الرمز يُتحقّق منه على الخادم، ويجب أن يطابق بريد الحساب نفسه؛
         بعد الربط يصبح الدخول بزر Google ممكنًا، والاسم يبقى ما كتبه المواطن. */
      if (url.pathname === '/api/account/link-google' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const credential = typeof (payload && payload.credential) === 'string' ? payload.credential : '';
        if (!credential) return json(400, { ok: false, error: 'رمز Google مطلوب' });

        const checked = await verifyGoogleCredential(env, credential);
        if (checked.error) return json(checked.status, { ok: false, error: checked.error });

        const users = await loadCollection(env, 'users');
        const user = users.filter(function (u) { return String(u.id) === String(session.userId); })[0];
        if (!user) return json(404, { ok: false, error: 'الحساب غير موجود' });
        if (user.role !== 'citizen') {
          return json(403, { ok: false, error: 'ربط Google متاح لحساب المواطن فقط' });
        }

        const accountEmail = String(user.email || '').trim().toLowerCase();
        const googleEmail = String(checked.email || '').trim().toLowerCase();
        if (!accountEmail) {
          return json(400, { ok: false, error: 'لا يوجد بريد في حسابك — راجع مدير النظام' });
        }
        if (accountEmail !== googleEmail) {
          return json(400, {
            ok: false,
            error: 'حساب Google هذا لا يطابق بريد حسابك (' + accountEmail + ') — ادخل بحساب Google الذي بريده هو نفسه'
          });
        }

        const sub = String(checked.sub || '');
        if (!sub) return json(400, { ok: false, error: 'رمز Google بلا معرّف حساب — أعد المحاولة' });
        if (String(user.googleSub || '') && String(user.googleSub) !== sub) {
          return json(409, { ok: false, error: 'حسابك مرتبط مسبقًا بحساب Google آخر — راجع مدير النظام' });
        }
        const taken = users.some(function (u) {
          return String(u.id) !== String(user.id) && String(u.googleSub || '') === sub;
        });
        if (taken) {
          return json(409, { ok: false, error: 'حساب Google هذا مرتبط بحساب آخر — استعمل الدخول بحساب Google' });
        }

        const nowIso = new Date().toISOString();
        const updated = Object.assign({}, user, {
          authProvider: 'google',
          emailVerified: true,
          googleSub: sub,
          updatedAt: nowIso
        });
        await env.DB.prepare(UPSERT_RECORD)
          .bind('users', String(updated.id), stamp(updated), JSON.stringify(updated)).run();

        // نفس علامة التوثيق في سجل المواطن، بلا أي تغيير في الاسم
        if (user.citizenId) {
          const citizens = await loadCollection(env, 'citizens');
          const citizen = citizens.filter(function (c) { return String(c.id) === String(user.citizenId); })[0];
          if (citizen) {
            const updCitizen = Object.assign({}, citizen, {
              authProvider: 'google',
              emailVerified: true,
              googleSub: sub,
              updatedAt: nowIso
            });
            await env.DB.prepare(UPSERT_RECORD)
              .bind('citizens', String(updCitizen.id), stamp(updCitizen), JSON.stringify(updCitizen)).run();
          }
        }

        const entry = {
          id: newId('log'),
          complaintId: null,
          userId: updated.id,
          userName: updated.fullName || accountEmail,
          action: 'citizen_link_google',
          provider: 'google',
          email: accountEmail,
          timestamp: nowIso
        };
        await env.DB.prepare(INSERT_RECORD_IGNORE)
          .bind('audit', entry.id, stamp(entry), JSON.stringify(entry)).run();
        await syncRev(env);

        const freshSession = sessionFor(updated);
        const token = await signToken(env, freshSession);
        return json(200, {
          ok: true,
          session: freshSession
        }, { 'Set-Cookie': sessionCookie(token) });
      }

      /* ── حذف سجل حقيقي (حساب، مواطن، طلب) مع ملفاته وإشعاراته ── */
      if (url.pathname === '/api/delete-record' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        // النسخة التجريبية: لا يحذف أحد الحسابات ولا الطلبات، ولو دخل بحساب مدير
        // النظام (كلمة المرور منشورة في الدليل). استعادة البيانات بالتصفير من مالك
        // النسخة وحده، فلا يكسر زائر الدليل بحذف حساب أو طلب.
        if (isDemo(env)) {
          return json(403, {
            ok: false,
            code: 'DEMO_NO_DELETE',
            error: 'الحذف غير متاح في النسخة التجريبية — التصفير من صلاحية مالك النسخة وحده'
          });
        }
        if (session.role !== 'admin' && session.role !== 'mayor') {
          return json(403, { ok: false, error: 'الحذف من صلاحية مدير المصلحة أو مدير النظام' });
        }
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const collection = String((payload && payload.collection) || '');
        const id = String((payload && payload.id) || '');
        // الإشعارات تُسمح بالحذف للمدير وحده (تنظيف تنبيهات الاختبار أو القديمة)
        const allowedCollections = session.role === 'admin'
          ? ['users', 'citizens', 'complaints', 'notifications']
          : ['users', 'citizens', 'complaints'];
        if (allowedCollections.indexOf(collection) === -1 || !id) {
          return json(400, { ok: false, error: 'طلب حذف غير صالح' });
        }
        if (collection === 'users' && id === session.userId) {
          return json(400, { ok: false, error: 'لا يمكنك حذف حسابك الحالي' });
        }

        const row = await env.DB.prepare('SELECT data FROM records WHERE collection = ? AND id = ?')
          .bind(collection, id).first();
        const record = parseRecord(row);
        if (!record) return json(404, { ok: false, error: 'السجل غير موجود' });

        if (collection === 'users' && record.role === 'admin') {
          const admins = (await loadCollection(env, 'users')).filter(function (u) {
            return u.role === 'admin' && u.isActive !== false && String(u.id) !== id;
          });
          if (!admins.length) {
            return json(400, { ok: false, error: 'لا يمكن حذف آخر حساب مدير نظام نشط' });
          }
        }

        const removedFiles = [];
        const collectFiles = function (rec) {
          mediaUrls(rec).forEach(function (value) {
            if (typeof value === 'string' && removedFiles.indexOf(value) === -1) removedFiles.push(value);
          });
        };
        collectFiles(record);

        await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?').bind(collection, id).run();

        // حذف طلب اليوم يفتح اليوم فورًا لصاحبه بدل انتظار مهلة السماح
        if (collection === 'complaints') await releaseDailyClaimsOf(env, id);

        // حذف بطاقة رئيس الحي يحرّر حيّه ليتسنّى لرئيس حي آخر التسجيل
        if (collection === 'citizens' && record.address) {
          await env.DB.prepare('DELETE FROM meta WHERE key = ?')
            .bind('district:' + String(record.address).trim()).run();
        }

        // حذف الحساب يحذف بطاقة المواطن المرتبطة به فلا تبقى سجلات يتيمة
        if (collection === 'users' && record.citizenId) {
          const citizenRow = await env.DB.prepare("SELECT data FROM records WHERE collection = 'citizens' AND id = ?")
            .bind(String(record.citizenId)).first();
          const citizen = parseRecord(citizenRow);
          if (citizen) collectFiles(citizen);
          await env.DB.prepare("DELETE FROM records WHERE collection = 'citizens' AND id = ?")
            .bind(String(record.citizenId)).run();
          if (citizen && citizen.address) {
            await env.DB.prepare('DELETE FROM meta WHERE key = ?')
              .bind('district:' + String(citizen.address).trim()).run();
          }
        }

        // إشعارات السجل تُحذف معه: لا تتراكم إشعارات لمستخدم أو طلب لم يبق له وجود
        const notifications = await loadCollection(env, 'notifications');
        const staleNotes = notifications.filter(function (note) {
          if (collection === 'users' && String(note.userId) === id) return true;
          if (collection === 'complaints' && String(note.complaintId) === id) return true;
          return false;
        });
        for (const note of staleNotes) {
          await env.DB.prepare("DELETE FROM records WHERE collection = 'notifications' AND id = ?")
            .bind(String(note.id)).run();
        }

        // سجل تدقيق الطلب يُحذف معه فلا تتراكم آثار طلبات لم تبقَ
        let removedAudit = 0;
        if (collection === 'complaints') {
          const auditEntries = await loadCollection(env, 'audit');
          for (const entry of auditEntries) {
            if (String(entry.complaintId) !== id) continue;
            await env.DB.prepare("DELETE FROM records WHERE collection = 'audit' AND id = ?")
              .bind(String(entry.id)).run();
            removedAudit += 1;
          }
        }

        if (env.FILES) {
          for (const fileUrl of removedFiles) {
            try { await dropUnusedFile(env, fileUrl); }
            catch (e) { console.error('file cleanup failed:', e && e.message ? e.message : e); }
          }
        }

        await syncRev(env);
        return json(200, { ok: true, collection: collection, id: id, removedNotifications: staleNotes.length, removedAudit: removedAudit });
      }

      /* ── حذف نهائي لطلبات أقدم من شهر بعد أرشفتها PDF على جهاز المصلحة ──
         الحذف من الخادم لا يُنفَّذ إلا لطلب مغلق (محلول باعتماد الرئيس أو مؤرشف)
         وتجاوز عمره مدة الاحتفاظ. تاريخ الإنشاء يُقرأ من السجل نفسه لا من الطلب،
         وتاريخ غير مؤكد لا يُحذف: الخطأ المقبول إبقاء طلب لا حذف طلب حيّ. */
      if (url.pathname === '/api/archive/purge' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        // كما في /api/delete-record: لا حذف في النسخة التجريبية حتى لحساب مدير النظام
        if (isDemo(env)) {
          return json(403, {
            ok: false,
            code: 'DEMO_NO_DELETE',
            error: 'الحذف غير متاح في النسخة التجريبية — التصفير من صلاحية مالك النسخة وحده'
          });
        }
        if (session.role !== 'mayor' && session.role !== 'admin') {
          return json(403, { ok: false, error: 'الحذف النهائي من صلاحية مدير المصلحة أو مدير النظام' });
        }
        const contentType = request.headers.get('content-type') || '';
        if (contentType.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const ids = Array.isArray(payload && payload.ids) ? payload.ids.map(String).filter(Boolean) : [];
        if (!ids.length) return json(400, { ok: false, error: 'حدّد الطلبات المطلوب حذفها' });
        if (ids.length > ARCHIVE_PURGE_BATCH) {
          return json(400, { ok: false, error: 'الحد الأقصى ' + ARCHIVE_PURGE_BATCH + ' طلبًا في الدفعة الواحدة' });
        }

        const cutoff = Date.now() - ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
        const notes = await loadCollection(env, 'notifications');
        const auditEntries = await loadCollection(env, 'audit');
        const removed = [];
        const skipped = [];
        const removedFiles = [];

        for (const id of ids) {
          const row = await env.DB.prepare("SELECT data FROM records WHERE collection = 'complaints' AND id = ?")
            .bind(id).first();
          const complaint = parseRecord(row);
          if (!complaint) { skipped.push({ id: id, reason: 'missing' }); continue; }
          const closed = complaint.status === 'archived' ||
            (complaint.status === 'resolved' && complaint.solutionApproval === 'approved');
          if (!closed) { skipped.push({ id: id, reason: 'open' }); continue; }
          const created = Date.parse(complaint.createdAt || '');
          if (!(created > 0) || created > cutoff) { skipped.push({ id: id, reason: 'recent' }); continue; }

          await env.DB.prepare("DELETE FROM records WHERE collection = 'complaints' AND id = ?").bind(id).run();
          for (const note of notes) {
            if (String(note.complaintId || '') !== id) continue;
            await env.DB.prepare("DELETE FROM records WHERE collection = 'notifications' AND id = ?")
              .bind(String(note.id)).run();
          }
          for (const entry of auditEntries) {
            if (String(entry.complaintId || '') !== id) continue;
            await env.DB.prepare("DELETE FROM records WHERE collection = 'audit' AND id = ?")
              .bind(String(entry.id)).run();
          }
          mediaUrls(complaint).forEach(function (value) {
            if (typeof value === 'string' && removedFiles.indexOf(value) === -1) removedFiles.push(value);
          });
          removed.push({ id: id, referenceNo: complaint.referenceNo || id });
        }

        let files = 0;
        for (const fileUrl of removedFiles) {
          try { if (await dropUnusedFile(env, fileUrl)) files += 1; }
          catch (e) { console.error('archive purge file failed:', e && e.message ? e.message : e); }
        }

        if (removed.length) await syncRev(env);
        return json(200, {
          ok: true,
          cutoff: new Date(cutoff).toISOString(),
          retentionDays: ARCHIVE_RETENTION_DAYS,
          removed: removed.length,
          references: removed,
          skipped: skipped,
          files: files
        });
      }

      /* ── حالة مساحة التخزين (مدير المصلحة أو مدير النظام) ── */
      if (url.pathname === '/api/storage' && request.method === 'GET') {
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (session.role !== 'admin' && session.role !== 'mayor') {
          return json(403, { ok: false, error: 'غير مصرّح' });
        }
        const full = url.searchParams.get('full') === '1';
        const usage = full ? await usageReport(env, STORAGE_QUOTAS) : await quickReport(env, STORAGE_QUOTAS);
        // الحصة السنوية: طلبات السنة الحالية فقط، وما يتبقى منها (يظهر في لوحة المساحة)
        const capYear = complaintYearNow();
        const capLimit = complaintCap(env);
        const capUsed = await countedComplaintsThisYear(env, capYear);
        usage.complaintYear = capYear;
        usage.complaints = capUsed;
        usage.complaintLimit = capLimit;
        usage.complaintRemaining = Math.max(0, capLimit - capUsed);
        return json(200, { ok: true, usage: usage, attachmentLimits: ATTACHMENT_LIMITS });
      }

      /* ── فحص المساحة يدويًا وإرسال التنبيه (مدير المصلحة أو مدير النظام) ──
         quotaD1/quotaR2 اختياريان للفحص التشخيصي بحد أدنى؛ الافتراضي حدود الخطة. */
      if (url.pathname === '/api/storage-check' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (session.role !== 'admin' && session.role !== 'mayor') {
          return json(403, { ok: false, error: 'غير مصرّح' });
        }
        let payload = null;
        try { payload = JSON.parse(await request.text() || '{}'); } catch (e) { payload = null; }
        const quotas = {
          d1: Math.max(1, Number(payload && payload.quotaD1) || STORAGE_QUOTAS.d1),
          r2: Math.max(1, Number(payload && payload.quotaR2) || STORAGE_QUOTAS.r2)
        };
        const report = await usageReport(env, quotas);
        const warned = payload && payload.notify === false ? [] : await warnStorage(env, report);
        if (warned.length) await syncRev(env);
        await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('storage_checked_at', ?)")
          .bind(String(Date.now())).run();
        return json(200, { ok: true, usage: report, warned: warned });
      }

      /* ── نسخة احتياطية كاملة (المدير فقط): تنزيل D1 كملف JSON ──
         info=1 يعيد تاريخ آخر نسخة وأعداد السجلات دون تنزيل. */
      if (url.pathname === '/api/export' && request.method === 'GET') {
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (session.role !== 'admin') return json(403, { ok: false, error: 'غير مصرّح — النسخ الاحتياطي للمدير فقط' });
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مطابق' });
        const lastRow = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_export_at'").first();
        const lastExportAt = lastRow && Number(lastRow.value) ? Number(lastRow.value) : null;

        if (url.searchParams.get('info') === '1') {
          const rows = await env.DB.prepare('SELECT collection, COUNT(*) AS n FROM records GROUP BY collection').all();
          const counts = {};
          for (const name of BACKUP_COLLECTIONS) counts[name] = 0;
          for (const row of rows.results || []) {
            if (counts[row.collection] !== undefined) counts[row.collection] = Number(row.n) || 0;
          }
          // اللقطات التلقائية تُقرأ من R2 نفسها (لا من عدّاد قد يختلف عن الواقع)
          const auto = await listAutoBackups(env);
          return json(200, {
            ok: true,
            lastExportAt: lastExportAt,
            counts: counts,
            intervalDays: BACKUP_INTERVAL_DAYS,
            keepCount: AUTO_BACKUP_KEEP,
            autoBackups: auto
          });
        }

        const payload = await buildBackupBody(env);
        await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_export_at', ?)")
          .bind(String(Date.now())).run();
        return new Response(payload.body, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': 'attachment; filename="sawt-backup-' + payload.exportedAt.slice(0, 10) + '.json"',
            'cache-control': 'no-store'
          }
        });
      }

      /* ── قراءة الحالة (بجلسة فقط) ── */
      /* ── مفاتيح إشعارات الهاتف: المفتاح العام للعميل، والاشتراك مربوط بالحساب ── */
      if (url.pathname === '/api/push/key' && request.method === 'GET') {
        const config = vapidConfig(env);
        return json(200, config
          ? { ok: true, enabled: true, publicKey: config.publicKey }
          : { ok: false, enabled: false });
      }

      if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (!vapidConfig(env)) return json(503, { ok: false, error: 'إشعارات الهاتف غير مهيّأة على الخادم' });
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const sub = payload && payload.subscription ? payload.subscription : null;
        const endpoint = sub && typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
        const p256dh = String((sub && sub.keys && sub.keys.p256dh) || '');
        const auth = String((sub && sub.keys && sub.keys.auth) || '');
        if (!/^https:\/\/\S{8,500}$/.test(endpoint)) return json(400, { ok: false, error: 'رابط الاشتراك غير صالح' });
        if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{10,100}$/.test(auth)) {
          return json(400, { ok: false, error: 'مفاتيح الاشتراك غير صالحة' });
        }
        const mine = (await loadCollection(env, PUSH_COLLECTION)).filter(function (item) {
          return item.userId === session.userId;
        });
        const existing = mine.find(function (item) { return item.endpoint === endpoint; });
        const record = {
          id: existing ? existing.id : 'sub-' + hashPass(endpoint),
          userId: session.userId,
          role: session.role,
          endpoint: endpoint,
          p256dh: p256dh,
          auth: auth,
          createdAt: (existing && existing.createdAt) || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        await env.DB.prepare(UPSERT_RECORD)
          .bind(PUSH_COLLECTION, record.id, stamp(record), JSON.stringify(record)).run();
        // حدّ الأجهزة لكل حساب: الأقدم يُحذف فلا تتراكم اشتراكات ميتة
        const others = mine.filter(function (item) { return item.id !== record.id; })
          .sort(function (a, b) { return stamp(b) - stamp(a); });
        for (const old of others.slice(Math.max(0, PUSH_MAX_PER_USER - 1))) {
          await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
            .bind(PUSH_COLLECTION, old.id).run();
        }
        return json(200, {
          ok: true,
          subscribed: true,
          devices: Math.min(PUSH_MAX_PER_USER, existing ? mine.length : mine.length + 1)
        });
      }

      if (url.pathname === '/api/push/unsubscribe' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        let payload = null;
        try { payload = JSON.parse(await request.text()); } catch (e) { payload = null; }
        const endpoint = String((payload && payload.endpoint) || '');
        const mine = (await loadCollection(env, PUSH_COLLECTION)).filter(function (item) {
          return item.userId === session.userId && (!endpoint || item.endpoint === endpoint);
        });
        for (const item of mine) {
          await env.DB.prepare('DELETE FROM records WHERE collection = ? AND id = ?')
            .bind(PUSH_COLLECTION, item.id).run();
        }
        return json(200, { ok: true, removed: mine.length });
      }

      if (url.pathname === '/api/state' && request.method === 'GET') {
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        try { await maybeEscalateSla(env); } catch (e) { console.error('sla escalation failed:', e && e.message ? e.message : e); }
        const rev = await readRev(env);
        const generation = await dbGeneration(env);
        const since = Number(url.searchParams.get('since') || 0);
        if (since && since >= rev) {
          return json(200, { ok: true, rev: rev, changed: false, generation: generation });
        }
        // since > 0 ⇒ تفاضلي: ما تغيّر فقط؛ since = 0 ⇒ تحميل كامل (أول دخول أو إعادة ضبط)
        const all = since > 0 ? await loadChanged(env, since, rev) : await loadAll(env);
        return json(200, {
          ok: true,
          rev: rev,
          changed: true,
          incremental: since > 0,
          generation: generation,
          updatedAt: new Date().toISOString(),
          role: session.role,
          collections: filterState(session, all)
        });
      }

      /* ── كتابة (بجلسة + فحص صلاحية كل سجل) ── */
      if (url.pathname === '/api/push' && request.method === 'POST') {
        if (!sameOrigin(request, url)) return json(403, { ok: false, error: 'مصدر غير مسموح' });
        const session = await sessionOf(request, env);
        if (!session) return json(401, { ok: false, error: 'يجب تسجيل الدخول' });
        if (isDemo(env) && !(await demoSessionIsLive(env, session))) {
          return json(401, { ok: false, error: 'أُعيد ضبط النسخة التجريبية — سجّل الدخول من جديد' });
        }
        const type = request.headers.get('content-type') || '';
        if (type.indexOf('application/json') === -1) {
          return json(415, { ok: false, error: 'نوع المحتوى غير مدعوم' });
        }
        const raw = await request.text();
        if (raw.length > MAX_BODY) {
          return json(413, { ok: false, error: 'حجم البيانات كبير جدًا' });
        }
        let payload = null;
        try { payload = JSON.parse(raw || '{}'); } catch (e) { payload = null; }
        if (!payload || !payload.collections) {
          return json(400, { ok: false, error: 'صيغة الطلب غير صحيحة' });
        }
        // النسخة التجريبية: عميل من موجة سابقة (جيل مختلف) لا يرفع بياناتها من جديد
        if (isDemo(env)) {
          const currentGeneration = await dbGeneration(env);
          if (String(payload.generation || '') !== currentGeneration) {
            return json(409, {
              ok: false,
              code: 'STALE_CLIENT',
              generation: currentGeneration,
              error: 'أُعيد ضبط النسخة التجريبية — تُحدَّث بيانات جهازك من جديد'
            });
          }
        }

        const before = {};
        for (const name of ['complaints', 'citizens', 'users']) {
          const list = await loadCollection(env, name);
          before[name] = new Map(list.map(function (r) { return [String(r.id), r]; }));
        }

        let accepted = [];
        let skipped = 0;
        COLLECTIONS.forEach(function (name) {
          const list = payload.collections[name];
          if (!Array.isArray(list)) return;
          list.forEach(function (record) {
            if (!record || !record.id) return;
            const existing = before[name] ? before[name].get(String(record.id)) || null : null;
            // النسخة التجريبية: حساب مدير النظام لا يُنشأ ولا يُعدَّل ولا يُعطَّل إلا من مالكه
            if (isDemo(env) && name === 'users' && session.role !== 'admin' &&
                (record.role === 'admin' || (existing && existing.role === 'admin'))) {
              skipped += 1;
              return;
            }
            if (canWrite(session, name, record, existing)) {
              accepted.push({ name: name, record: record, existing: existing });
            } else {
              skipped += 1;
            }
          });
        });

        // رئيس الحي يُدرج مشكلة واحدة في اليوم: الطلب الزائد يُرفض صراحةً
        // برسالة وإشعار للمواطن بدل إسقاطه بصمت. لا تُحفظ أي كتابة في هذه الدفعة،
        // ويُقبل الطلب الأول عند إعادة الإرسال وحده بعد إزالة المرفوض من الجهاز.
        const dailyDay = new Date().toISOString().slice(0, 10);
        const dailyLimit = dailyComplaintLimit(env);
        let dailyTarget = null;
        if (session.role === 'citizen') {
          // النسخة التجريبية: نافذة 5 أيام من إنشاء الحساب، ثم تُقفل الطلبات الجديدة
          if (isDemo(env)) {
            const trialTarget = accepted.find(function (item) {
              return item.name === 'complaints' && !item.existing;
            });
            const account = before.users.get(String(session.userId));
            const trialEndsAt = demoTrialEndsAt(account);
            const trialExpired = !isDemoSeedUser(account) && (!trialEndsAt || Date.now() > trialEndsAt);
            if (trialTarget && trialExpired) {
              return rejectTrialEnded(env, trialTarget.record, trialEndsAt);
            }
          }
          let filedToday = 0;
          before.complaints.forEach(function (c) {
            if (String(c.createdAt || '').slice(0, 10) !== dailyDay) return;
            if (c.citizenId === session.citizenId || c.createdBy === session.userId) filedToday += 1;
          });
          // تُقبل الطلبات الجديدة حتى الحصة فقط، وما بعدها يُرفض برسالة
          accepted = accepted.filter(function (item) {
            if (item.name !== 'complaints' || item.existing) return true;
            if (filedToday >= dailyLimit) { dailyTarget = dailyTarget || item; return false; }
            filedToday += 1;
            return true;
          });
          if (dailyTarget) return rejectDailyLimit(env, dailyTarget.record, dailyDay, dailyLimit);
        }

        // ── السقف السنوي للطلبات: تُحتسب طلبات السنة الحالية فقط ──
        // يُسجَّل للمواطن إشعار رفض صريح بمعرّف ثابت، فلا يتكرر لو أعادت الواجهة المحاولة.
        const capYear = complaintYearNow();
        const capLimit = complaintCap(env);
        const capUsed = await countedComplaintsThisYear(env, capYear);
        const newComplaints = accepted.filter(function (item) {
          return item.name === 'complaints' && !item.existing;
        });
        if (newComplaints.length && capUsed + newComplaints.length > capLimit) {
          const target = newComplaints[0];
          const owner = citizenAccountOf(await loadCollection(env, 'users'), target.record);
          const message = '⛔ رُفض تقديم طلبك: بلغ عدد طلبات سنة ' + capYear + ' السقف السنوي (' +
            capLimit + ' طلبًا)، فلم يُحفظ الطلب في قاعدة المصلحة. يتجدد السقف تلقائيًا مع بداية السنة، ' +
            'ويمكنكم إبلاغ مصلحة الاستقبال.';
          let rev = await readRev(env);
          if (owner) {
            const note = {
              id: 'n-cap-' + capYear + '-' + safeId(target.record.id) + '-' + safeId(owner.id),
              userId: owner.id,
              message: message,
              complaintId: null,
              createdAt: new Date().toISOString(),
              read: false
            };
            const inserted = await env.DB.prepare(INSERT_RECORD_IGNORE)
              .bind('notifications', note.id, stamp(note), JSON.stringify(note)).run();
            if (inserted && inserted.meta && Number(inserted.meta.changes) > 0) rev = await syncRev(env);
          }
          return json(507, {
            ok: false,
            code: 'COMPLAINT_CAP',
            scope: 'year',
            year: capYear,
            error: message,
            limit: capLimit,
            used: capUsed,
            remaining: Math.max(0, capLimit - capUsed),
            complaintId: target.record.id,
            rev: rev
          });
        }

        // حدود المرفقات: تُفحص قبل أي حفظ، فيُرفض الطلب برمته برسالة واضحة
        for (const item of accepted) {
          if (item.name !== 'complaints') continue;
          const limitError = attachmentLimitError(item.record);
          if (limitError) return json(413, { ok: false, error: limitError });
        }

        // حجز اليوم ذرّيًا قبل الكتابة: الفحص السابق وحده لا يكفي، لأن طلبين
        // متزامنين قد يقرآن معًا قبل أن يُحفظ أي منهما. من يخسر الحجز يُرفض صراحةً.
        let dailyClaim = null;
        if (session.role === 'citizen' && newComplaints.length) {
          const target = newComplaints[0];
          const claimKey = session.citizenId || session.userId;
          const claimId = await claimDailySlot(env, claimKey, dailyDay, target.record.id, dailyLimit);
          if (!claimId) {
            return rejectDailyLimit(env, target.record, dailyDay, dailyLimit);
          }
          dailyClaim = { id: claimId };
        }

        // الترقيم المرجعي يولّده الخادم من عدّاد ذرّي، فلا يتكرر بين المواطنين
        // ولا بين رفعين متزامنين
        const references = {};
        const referenceYear = new Date().getFullYear();
        let referenceBase = 0;
        (before.complaints ? Array.from(before.complaints.values()) : []).forEach(function (c) {
          const n = parseInt(String(c.referenceNo || '').split('-')[2], 10) || 0;
          if (n > referenceBase) referenceBase = n;
        });
        for (const item of accepted) {
          if (item.name !== 'complaints' || item.existing) continue;
          const reference = await takeReferenceNumber(env, referenceYear, referenceBase);
          item.record.referenceNo = 'OB-' + referenceYear + '-' + String(reference).padStart(5, '0');
          // الرقم النهائي يعود للعميل في رد الرفع فيعتمده بدل رقمه المحلي
          references[String(item.record.id)] = item.record.referenceNo;
          // المصلحة تُشتق دائمًا من النوع على الخادم (لا يُعتمد على قيمة العميل)،
          // والتعيين يبقى من صلاحية مدير المصلحة وحده
          item.record.department = TYPE_DEPARTMENT[item.record.type] || 'أخرى';
          item.record.assignedTo = null;
        }

        // لا يُقبل حساب موظف أو مواطن بلا بيانات دخول حقيقية (اسم مستخدم فريد + كلمة مرور)،
        // حتى لا يتراكم في قاعدة البيانات حساب وهمي لا يستطيع صاحبه الدخول
        for (let i = accepted.length - 1; i >= 0; i -= 1) {
          const item = accepted[i];
          if (item.name !== 'users' || item.existing) continue;
          const candidate = item.record;
          const username = String(candidate.username || '').trim().toLowerCase();
          const duplicated = Array.from(before.users.values()).some(function (u) {
            return String(u.id) !== String(candidate.id) && String(u.username || '').toLowerCase() === username;
          });
          if (!username || !candidate.passwordHash || duplicated) {
            accepted.splice(i, 1);
            skipped += 1;
          }
        }

        // SLA: ضمان وجود أهداف SLA في كل شكوى (جديدة أو قديمة) قبل الحفظ
        for (const item of accepted) {
          if (item.name === 'complaints') ensureComplaintSla(item.record, item.existing ? item.existing.priority : undefined);
        }

        // الصور تُرفع إلى R2 قبل الحفظ، فيحمل السجل روابطها فقط
        for (const item of accepted) {
          try {
            if (item.name === 'complaints') await storeAttachments(env, item.record);
            else if (item.name === 'users' || item.name === 'citizens') await storeProfilePhoto(env, item.record);
          } catch (e) { console.error('image upload failed:', e && e.message ? e.message : e); }
        }

        const writes = accepted.map(function (item) {
          const data = Object.assign({}, item.record);
          if (item.name === 'users' && !data.passwordHash && item.existing && item.existing.passwordHash) {
            data.passwordHash = item.existing.passwordHash;
          }
          return {
            name: item.name,
            record: item.record,
            existing: item.existing,
            stmt: env.DB.prepare(UPSERT_RECORD)
              .bind(item.name, String(item.record.id), stamp(item.record), JSON.stringify(data))
          };
        });

        let changed = false;
        const appliedComplaints = [];
        // يخبر العميل بما حُفظ فعلًا حتى لا يعلن نجاح إرسال لم يصل للخادم
        const applied = [];
        try {
          for (let i = 0; i < writes.length; i += CHUNK) {
            const slice = writes.slice(i, i + CHUNK);
            const results = await env.DB.batch(slice.map(function (w) { return w.stmt; }));
            (results || []).forEach(function (result, index) {
              if (result && result.meta && result.meta.changes > 0) {
                changed = true;
                const write = slice[index];
                if (!write) return;
                applied.push({ collection: write.name, id: String(write.record.id) });
                if (write.name === 'complaints') appliedComplaints.push(write);
              }
            });
          }
        } catch (error) {
          // فشل الكتابة بعد الحجز: يُحرَّر اليوم فلا يُحجب المواطن بلا طلب محفوظ
          if (dailyClaim) await releaseDailyClaim(env, dailyClaim.id);
          throw error;
        }

        // ملفات السجل السابقة (صورة شخصية أو مرفقات أو صورة حل) تُحذف من R2
        // حين لم يبقَ لها مرجع، فلا تتراكم الملفات المهملة
        for (const item of accepted) {
          if (!item.existing) continue;
          const kept = mediaUrls(item.record);
          for (const previous of mediaUrls(item.existing)) {
            if (kept.indexOf(previous) >= 0) continue;
            try { await dropUnusedFile(env, previous); }
            catch (e) { console.error('file cleanup failed:', e && e.message ? e.message : e); }
          }
        }

        if (appliedComplaints.length) {
          const users = await loadCollection(env, 'users');
          const notes = buildNotifications(session, appliedComplaints, users);
          if (notes.length) {
            await env.DB.batch(notes.map(function (note) {
              return env.DB.prepare(INSERT_RECORD_IGNORE)
                .bind('notifications', note.id, stamp(note), JSON.stringify(note));
            }));
            changed = true;
            // إشعار الهاتف بعد الرد (waitUntil) فلا يبطئ حفظ الطلب ولا ينتظره المستخدم
            const roles = {};
            users.forEach(function (u) { roles[String(u.id)] = u.role; });
            const pushTask = deliverPush(env, notes, roles).catch(function (error) {
              console.error('push delivery failed:', error && error.message ? error.message : error);
            });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pushTask);
            // تنبيه تلغرام لنفس الأحداث، مستقل عن الإشعارات الفورية
            const telegramTask = deliverTelegram(env, session, appliedComplaints)
              .catch(function (error) {
                console.error('telegram delivery failed:', error && error.message ? error.message : error);
              });
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(telegramTask);
          }
        }

        let rev = changed ? await syncRev(env) : await readRev(env);
        if (changed) {
          // فحص مساحة التخزين ذاتيًا (مرة كل ست ساعات) وإنشاء تنبيه لمدير المصلحة
          try {
            const check = await maybeCheckStorage(env);
            if (check) {
              rev = await readRev(env);
              if (check.warned.length) rev = await syncRev(env);
            }
          } catch (e) { console.error('storage check failed:', e && e.message ? e.message : e); }
        }
        // SLA: فحص الشكاوى المتأخرة وتصعيدها (مع throttle 5 دقائق)
        try {
          const sla = await maybeEscalateSla(env);
          if (sla && !sla.skipped) rev = await readRev(env);
        } catch (e) { console.error('sla escalation failed:', e && e.message ? e.message : e); }
        return json(200, { ok: true, rev: rev, changed: changed, skipped: skipped, accepted: applied, references: references });
      }

      return json(404, { ok: false, error: 'مسار غير معروف' });
    } catch (error) {
      console.error('API error:', error && error.message ? error.message : error);
      return json(500, { ok: false, error: 'خطأ داخلي في الخادم' });
    }
  }

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith('/api/')) {
      // الأصول تتعامل مع /guide بنفسها (تحوّل المسار بلا امتداد إلى guide.html)،
      // فلا نعيد كتابة الطلب هنا: إعادة الكتابة كانت ستسبب إعادة توجيه دائرية.
      const assetResponse = await env.ASSETS.fetch(request);
      return servePageHtml(assetResponse, request, env);
    }

    if (!env.DB) {
      return json(503, { ok: false, error: 'قاعدة البيانات غير مربوطة' });
    }

    // جلسة موقّعة (إن وُجدت) لتجديد الكوكي أثناء النشاط
    let authSession = null;
    try { authSession = await sessionOf(request, env); } catch (e) { authSession = null; }

    const response = await handleRequest(request, env, ctx);

    // جلسة متجددة (sliding): كل طلب مصادق يمدّد صلاحية الكوكي،
    // ولا يُطرد المستخدم النشط. تسجيل الخروج يمسح الكوكي فورًا (يُعالَج في handleRequest).
    // ولا نضيف تجديدًا حين يكون الرد نفسه قد حسم هوية الجلسة (دخول/تسجيل/خروج):
    // كوكيان في رد واحد قد يُبقيان الجلسة القديمة بدل الجديدة.
    if (authSession && response && !response.headers.has('set-cookie')) {
      try {
        const token = await signToken(env, authSession);
        if (token) {
          const headers = new Headers(response.headers);
          headers.append('Set-Cookie', sessionCookie(token));
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers: headers });
        }
      } catch (e) { /* لا نعطّل الطلب بسبب فشل التجديد */ }
    }
    return response;
  }
};

// يستعملها الخادم المحلي (server.js) فلا تتكرر القائمة الافتراضية وقواعد التحقق
export { DISTRICTS as DEFAULT_DISTRICTS, MAX_COMPLAINTS_PER_YEAR, complaintCap, complaintYearOf, complaintYearNow, cleanDistricts, planDistrictChanges, districtRenameFor, claimDailySlot, pruneDailyClaims };

// لأجل اختبار التشفير والتوقيع محليًا (scripts/test-webpush.js) دون أي اثر على الواجهة
export const __webpush = { vapidConfig, vapidAuthHeader, encryptPushPayload, b64urlToBytes, hkdfBytes, bytesConcat, sendPushMessage, deliverPush };

// لأجل اختبار صياغة رسالة تلغرام محليًا (scripts/test-telegram.js) دون إرسال شيء
const __telegram = { telegramConfig, buildTelegramDigest, sendTelegram, deliverTelegram };
export { __telegram };
const __sla = { SLA_HOURS, slaTargets, ensureComplaintSla, maybeEscalateSla, addHoursIso };
export { __sla };
// للفحص المحلي: يُحقن مفتاح اختبار مكان مفاتيح Google دون اتصال بالشبكة
const __google = {
  googleClientId,
  verifyGoogleCredential,
  hashPass,
  hashPassStrong,
  verifyPassword,
  needsRehash,
  normalizeName,
  primeCerts: function (keys) { googleCertsCache = { at: Date.now(), keys: keys || [] }; }
};
export { __google };
