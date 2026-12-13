/* اختبار استعادة النسخة الاحتياطية في بيئة محلية منفصلة تمامًا.
   يشغّل site/worker.js على workerd مع D1 وR2 محليين في مجلد مؤقت، يستورد
   مجموعات التصدير، وينسخ ملفات الصور المرجعية، ثم يقارن الأعداد عبر
   /api/health ويقرأ الحالة الكاملة عبر /api/state.
   نسخة البيانات وحدها لا تشمل الحسابات أصلًا (حماية لكلمات المرور):
   لا تثبت الاستعادة الكاملة وحدها. عند وجود accounts-encrypted.json في مجلد
   النسخة، تُفكّ محليًا (scrypt + AES-256-GCM) في الذاكرة فقط داخل البيئة
   المنفصلة، وتُزرع حساباتها ثم يُختبر الدخول بحساب اختبار معروف. بلا الملف
   يبقى تنبيه واضح أن الدخول غير مختبر.
   تُبنى جلسة فحص موقّعة بسرّ محلي مؤقّت لغرض قراءة الحالة كذلك.
   لا يتصل بالإنتاج إطلاقًا، ولا يطبع بيانات شخصية أو أسرارًا. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, scryptSync, createDecipheriv, randomBytes, pbkdf2Sync } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const PORT = Number(process.env.BACKUP_RESTORE_PORT || 8793);
// سرّ محلي مؤقّت ووحده: يُنشئ جلسة الفحص فقط، ولا يُستعمل في أي بيئة حقيقية
const CHECK_SECRET = 'backup-restore-check-secret-1234567890';
const toPosix = (p) => p.replace(/\\/g, '/');
function fail(message) { console.log('❌', message); process.exit(1); }

// 1. النسخة الاحتياطية المطلوب اختبارها
const backupDir = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (!backupDir || !fs.existsSync(path.join(backupDir, 'database-export.json'))) {
  fail('مرّر مجلد نسخة احتياطية صالحًا كوسيط أول — مثال: node scripts/test-backup-restore.js backups/production-...');
}
const backup = JSON.parse(fs.readFileSync(path.join(backupDir, 'database-export.json'), 'utf8'));
const { collections, counts: expected } = backup;
// ⚠️ نسخة البيانات وحدها لا تشمل الحسابات (users) أصلًا: حماية لكلمات المرور المشفّرة.
// لا تكتمل الاستعادة الحقيقية بدون ملف الحسابات المشفّر المنفصل — انظر accounts-encrypted.json أدناه.
if (!Array.isArray(collections?.users)) {
  console.log('⚠️ تنبيه: نسخة البيانات وحدها لا تشمل الحسابات (users) — الاستعادة بدون ملف الحسابات المشفّر ناقصة، والدخول غير مختبر في هذه الحالة');
}
for (const name of ['complaints', 'citizens', 'notifications', 'audit']) {
  if (!Array.isArray(collections?.[name])) fail('مجموعة ناقصة في التصدير: ' + name);
}

// 1ب. ملف الحسابات المشفّر المنفصل (اختياري): يُفكّ محليًا في الذاكرة فقط إن
// وُجد الملف وضُبط BACKUP_ACCOUNTS_PASSPHRASE في البيئة المحلية. يُقرأ عند
// الحاجة فقط ولا يُخزَّن ولا يُطبع — في الاستعادة الحقيقية يدخله المدير من
// مدير كلمات المرور. التنبيه أعلاه أن نسخة البيانات وحدها لا تشمل الحسابات يبقى قائمًا.
let accountsData = null;
{
  const accountsFile = path.join(backupDir, 'accounts-encrypted.json');
  const passphrase = process.env.BACKUP_ACCOUNTS_PASSPHRASE;
  if (fs.existsSync(accountsFile)) {
    if (!passphrase) fail('يوجد ملف حسابات مشفّر لكن BACKUP_ACCOUNTS_PASSPHRASE غير مضبوط — اضبطه في جلستك المحلية قبل التشغيل');
    const enc = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
    const { iv, tag, ciphertext } = enc;
    const kdf = enc.kdf || {};
    const salt = kdf.salt || enc.salt;
    if (!salt || !iv || !tag || !ciphertext || enc.alg !== 'aes-256-gcm+scrypt') fail('ملف الحسابات المشفّر بصيغة غير معروفة');
    const key = scryptSync(passphrase, Buffer.from(salt, 'base64'), 32, { N: kdf.N || 16384, r: kdf.r || 8, p: kdf.p || 1 });
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]);
    accountsData = JSON.parse(plain.toString('utf8'));
    if (!Array.isArray(accountsData.accounts)) fail('ملف الحسابات المفكوك بلا قائمة accounts');
    console.log(`🔓 فُكّ ملف الحسابات المشفّر محليًا في الذاكرة فقط: ${accountsData.accounts.length} حساب (لم يُكتب نصّه الصريح إلى قرص)`);
  }
}

// 2. إعداد Wrangler مؤقت مشتق من site/manifest.json (كفحص المعاينة نفسه)
const manifest = JSON.parse(fs.readFileSync(path.join(SITE, 'manifest.json'), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-restore-'));
const configPath = path.join(tmp, 'wrangler.jsonc');
const stateDir = path.join(tmp, 'state');
fs.writeFileSync(configPath, JSON.stringify({
  name: 'sawtalmowaten-backup-restore-check',
  main: toPosix(path.join(SITE, (manifest.modules?.[0]?.path || './worker.js').replace(/^\.\//, ''))),
  compatibility_date: manifest.compatibilityDate,
  assets: { directory: toPosix(path.join(SITE, (manifest.assetsDirectory || './public').replace(/^\.\//, ''))), binding: 'ASSETS' },
  d1_databases: [{ binding: 'DB', database_name: 'sawt-backup-restore', database_id: '00000000-0000-0000-0000-000000000000' }],
  r2_buckets: [{ binding: 'FILES', bucket_name: 'sawt-backup-restore-files' }]
}, null, 2));

let wranglerBin;
try { wranglerBin = path.join(path.dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js'); }
catch { fail('wrangler غير مثبّت — شغّل npm install'); }
function wrangler(args) { return spawnSync(process.execPath, [wranglerBin, ...args], { encoding: 'utf8', cwd: ROOT }); }

// 3. استيراد المجموعات ونسخ الملفات إلى الحالة المحلية قبل تشغيل الخادم.
// الحسابات تُزرع من ملف الحسابات المشفّر المفكوك في الذاكرة إن وُجد؛
// وإلا يُزرع حساب اختبار محلي معروف وحده لاختبار آلية الدخول نفسها.
const sqlStr = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const TEST_USER = { id: 'u-backup-restore-check', username: 'backup.restore.check', password: 'Rest0re-Check-Only-123', role: 'mayor' };
function insertSql(collection, row) {
  const updated = Math.floor((Date.parse(row.updatedAt || row.createdAt || '') || 0) / 1000);
  return `INSERT OR REPLACE INTO records VALUES (${sqlStr(collection)}, ${sqlStr(row.id)}, ${updated}, 1, ${sqlStr(JSON.stringify(row))});`;
}
let sql = [
  'CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, PRIMARY KEY (collection, id));',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
  "INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '1');"
].join('\n');
for (const [name, rows] of Object.entries(collections)) {
  for (const row of rows) {
    if (!row?.id) continue;
    sql += '\n' + insertSql(name, row);
  }
}
if (accountsData) {
  for (const acc of accountsData.accounts) {
    if (!acc?.id) continue;
    // تُستبعد الحقول غير المناسبة للقاعدة (كلمة المرور الصريحة إن وُجدت خطأً لا تُزرع نصًا)
    const { password, ...safe } = acc;
    sql += '\n' + insertSql('users', safe);
  }
}
// حساب اختبار محلي معروف يُزرع دائمًا (مع الملف أو بدونه) لاختبار آلية الدخول:
// بصمة بنفس صيغة الخادم (pbkdf2$60000$<ملح>$<مشتق>)، بلا أي كلمة مرور حقيقية.
// عند وجود ملف حسابات يبقى مجموع الحسابات = حسابات الملف + حساب الاختبار هذا.
{
  const now = new Date().toISOString();
  const salt = randomBytes(16);
  const bits = pbkdf2Sync(TEST_USER.password, salt, 60000, 32, 'sha256');
  const hash = 'pbkdf2$60000$' + salt.toString('base64url') + '$' + bits.toString('base64url');
  const testRow = {
    id: TEST_USER.id, username: TEST_USER.username, fullName: 'حساب فحص الاستعادة (محلي)',
    role: TEST_USER.role, passwordHash: hash, passwordDefault: false,
    isActive: true, status: 'active', createdAt: now, updatedAt: now
  };
  sql += '\n' + insertSql('users', testRow);
}
const sqlPath = path.join(tmp, 'restore.sql');
fs.writeFileSync(sqlPath, sql, 'utf8');
const execRes = wrangler(['d1', 'execute', 'sawt-backup-restore', '--config', configPath, '--local', '--persist-to', stateDir, '--file', sqlPath]);
if (execRes.status !== 0) fail('فشلت استعادة قاعدة البيانات المحلية\n' + (execRes.stdout || '') + (execRes.stderr || ''));
console.log('✅ استُوردت مجموعات النسخة إلى قاعدة محلية منفصلة');

const filesDir = path.join(backupDir, 'files');
const localFiles = fs.existsSync(filesDir) ? fs.readdirSync(filesDir) : [];
let copied = 0;
for (const name of localFiles) {
  const res = wrangler(['r2', 'object', 'put', 'sawt-backup-restore-files/' + name.replace(/__/g, '/'),
    '--config', configPath, '--local', '--persist-to', stateDir, '--file', path.join(filesDir, name)]);
  if (res.status === 0) copied++;
}
console.log(`✅ نُسخت ملفات الصور المحلية إلى R2 المحلي: ${copied} من ${localFiles.length}`);

// 4. تشغيل الخادم المحلي بسرّ الفحص وحده، ثم مقارنة الأعداد وقراءة الحالة
let logs = '';
const child = spawn(process.execPath, [
  wranglerBin, 'dev', '--config', configPath, '--ip', '127.0.0.1',
  '--port', String(PORT), '--inspector-port', String(PORT + 1),
  '--persist-to', stateDir, '--var', 'AUTH_SECRET:' + CHECK_SECRET,
  '--log-level', 'warn', '--show-interactive-dev-session', 'false'
], { stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (c) => { logs += c; });
child.stderr.on('data', (c) => { logs += c; });
let exited = null;
child.on('exit', (code) => { exited = code; });
process.on('exit', () => {
  if (exited === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* تجاهل */ }
});

const base = 'http://127.0.0.1:' + PORT;
let health = null;
for (let i = 0; i < 180 && !health; i++) {
  if (exited !== null) fail('wrangler dev خرج قبل الجهوزية (الرمز ' + exited + ')\n' + logs.trim());
  try {
    const res = await fetch(base + '/api/health');
    if (res.status === 200) health = await res.json().catch(() => null);
  } catch { /* لم يجهز بعد */ }
  if (!health) await new Promise((r) => setTimeout(r, 500));
}
if (!health?.ok) fail('الخادم المحلي لم يجهز أو /api/health لم يرد بنجاح\n' + logs.trim());
console.log('✅ البيئة المحلية المنفصلة تعمل (بلا اتصال بالإنتاج)');
// المجموع المتوقع = حسابات الملف (إن وُجدت) + حساب الاختبار المحلي الواحد المزروع دائمًا
const expectedUsersTotal = (accountsData ? accountsData.accounts.length : 0) + 1;
let ok = true;
if (health.counts && health.counts.users !== undefined) {
  console.log(`   users: متوقع ${expectedUsersTotal} — وُجد ${health.counts.users}`);
  if (health.counts.users !== expectedUsersTotal) ok = false;
}

for (const name of Object.keys(expected)) {
  const got = health.counts?.[name];
  if (got !== expected[name]) ok = false;
  console.log(`   ${name}: متوقع ${expected[name]} — وُجد ${got}`);
}

// 5. قراءة الحالة الكاملة عبر API: جلسة فحص موقّعة بسرّ الاختبار المحلي وحده.
// الدور admin يرى كل الطلبات والمواطنين في filterState، فنقارن المحتوى المستعاد
// بالمصدري مجموعةً مجموعة دون طباعة أي اسم أو هاتف أو محتوى.
function checkCookie() {
  const now = Math.floor(Date.now() / 1000);
  const payload = { u: 'u-backup-restore-check', n: 'فحص الاستعادة', r: 'admin', un: 'backup-restore-check', d: null, c: null, iat: now, exp: now + 3600 };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', CHECK_SECRET).update(body).digest('base64url');
  return 'sawt_session=' + body + '.' + sig;
}
const stateRes = await fetch(base + '/api/state', { headers: { cookie: checkCookie() } });
const stateJson = await stateRes.json().catch(() => null);
const state = stateJson && stateJson.collections ? stateJson.collections : null;
let stateOk = stateRes.status === 200 && !!stateJson && stateJson.ok === true && !!state;
if (!stateOk) {
  console.log(`❌ قراءة /api/state في البيئة المستعادة فشلت: الحالة ${stateRes.status}`);
} else {
  for (const name of ['complaints', 'citizens', 'notifications', 'audit']) {
    const want = expected[name] ?? 0;
    const got = Array.isArray(state[name]) ? state[name].length : -1;
    if (got !== want) stateOk = false;
    console.log(`   الحالة ${name}: متوقع ${want} — قُرئ ${got}`);
  }
  if (Array.isArray(state.users)) {
    const seededRoles = {};
    for (const u of state.users) seededRoles[u.role] = (seededRoles[u.role] || 0) + 1;
    const rolesText = Object.entries(seededRoles).map(([r, n]) => `${r}:${n}`).join('، ') || 'لا حسابات';
    console.log(`ℹ️ حالة المدير تضم ${state.users.length} حسابًا في القاعدة المحلية المستعادة — الأدوار: ${rolesText}`);
    if (accountsData) {
      if (state.users.length !== expectedUsersTotal) stateOk = false;
      // مقارنة الأدوار بالأعداد فقط، دون أسماء أو كلمات مرور:
      // أدوار الملف كما هي، زائد دور حساب الاختبار المحلي الواحد (mayor)
      const wantRoles = {};
      for (const a of accountsData.accounts) wantRoles[a.role] = (wantRoles[a.role] || 0) + 1;
      wantRoles[TEST_USER.role] = (wantRoles[TEST_USER.role] || 0) + 1;
      for (const [r, n] of Object.entries(wantRoles)) {
        if (seededRoles[r] !== n) stateOk = false;
      }
      // لا أدوار زائدة عن المتوقع أيضًا
      for (const [r, n] of Object.entries(seededRoles)) {
        if (wantRoles[r] !== n) stateOk = false;
      }
    }
  }
}

// 6. الدخول بحساب معروف داخل البيئة المنفصلة: يثبت آلية الدخول وسلامة بصمة
// كلمة المرور للحساب المزروع. بلا ملف حسابات: الحساب المزروع هو حساب الاختبار
// المحلي وحده. مع الملف: حساب الاختبار يُزرع أيضًا للفحص، ويُتحقق من عدد
// الحسابات والأدوار أعلاه من الملف نفسه.
const loginRes = await fetch(base + '/api/login', {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base },
  body: JSON.stringify({ username: TEST_USER.username, password: TEST_USER.password, portal: 'staff' })
});
const loginJson = await loginRes.json().catch(() => null);
const loginOk = loginRes.status === 200 && !!loginJson && loginJson.ok === true && loginJson.session && loginJson.session.role === TEST_USER.role;
console.log(loginOk
  ? `✅ الدخول بحساب الاختبار المعروف نجح في البيئة المنفصلة (الدور ${TEST_USER.role})`
  : `❌ الدخول بحساب الاختبار في البيئة المنفصلة فشل: الحالة ${loginRes.status}`);
if (!loginOk) ok = false;
if (!stateOk) ok = false;
console.log(ok
  ? '\n✅ نجحت استعادة النسخة الاحتياطية في بيئة منفصلة (أعداد مطابقة وحالة كاملة مقروءة ودخول مجرّب)\n⚠️ تذكير ضروري: نسخة البيانات وحدها لا تشمل الحسابات — بدون ملف الحسابات المشفّر تبقى الاستعادة الحقيقية ناقصة'
  : '\n❌ فشل اختبار الاستعادة — انظر التفاصيل أعلاه');
process.exit(ok ? 0 : 1);
