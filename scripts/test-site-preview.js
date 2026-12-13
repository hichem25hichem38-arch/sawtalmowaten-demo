/* فحص قبل النشر: يشغّل مخرج site/ على workerd الحقيقي (wrangler dev محلي).
   site/manifest.json يُترجم كما هو إلى إعداد Wrangler مؤقت (مدخل، تاريخ التوافق،
   مجلد الأصول) مع D1 محلية فارغة، ثم يُتحقق أن الأصول تُخدم وأن الـWorker يعمل.
   يستعمل wrangler المثبّت في المشروع (devDependency) لا npx، فيعمل دون إنترنت
   وبنفس إصدار workerd كل مرة. لا يحتاج أي حساب. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DISTRICTS } from '../workers/api.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const PORT = Number(process.env.PREVIEW_CHECK_PORT || 8791);
const AUTH_SECRET = 'test-auth-secret-1234567890';
const READY_TIMEOUT_MS = 90000;
const toPosix = (p) => p.replace(/\\/g, '/');

// العنصر القرار: هل إصدار wrangler المثبّت في المشروع يكفي لفحص
// compatibilityDate = 2026-11-01 الموجود في site/manifest.json؟
// 4.157.0 يدعم 2026-11-10، بينما 4.156.0 يتوقف عند 2026-10-30.
const MIN_WRangler_VERSION = '4.157.0';

function getInstalledWranglerVersion() {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('wrangler/package.json');
  const pkgText = fs.readFileSync(pkgPath, 'utf8');
  return JSON.parse(pkgText).version;
}

function fail(message) {
  console.log('❌', message);
  console.log('\n1 فحص فاشل');
  process.exit(1);
}

// 1. المخرج وبيانه
const manifestPath = path.join(SITE, 'manifest.json');
if (!fs.existsSync(manifestPath)) fail('site/ غير مبني — شغّل npm run build:site أولًا');
let manifest;
try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
catch (e) { fail('site/manifest.json غير قابل للقراءة: ' + e.message); }

const workerPath = path.join(SITE, (manifest.modules?.[0]?.path || 'worker.js').replace(/\.\//, ''));
const assetsDir = path.join(SITE, (manifest.assetsDirectory || './public').replace(/\.\//, ''));
if (!fs.existsSync(workerPath) || !fs.existsSync(assetsDir)) fail('مخرج site/ ناقص — شغّل npm run build:site أولًا');

// 2. إعداد Wrangler مؤقت مشتق من البيان (لا يمس site/ ولا إعدادات المشروع)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-preview-'));
const configPath = path.join(tmp, 'wrangler.jsonc');
fs.writeFileSync(configPath, JSON.stringify({
  name: 'sawtalmowaten-preview-check',
  main: toPosix(path.relative(tmp, workerPath)),
  compatibility_date: manifest.compatibilityDate,
  assets: { directory: toPosix(path.relative(tmp, assetsDir)), binding: 'ASSETS' },
  d1_databases: [{ binding: 'DB', database_name: 'sawtalmowaten-preview-check', database_id: '00000000-0000-0000-0000-000000000000' }]
}, null, 2));

// 3. wrangler المحلي لا npx: بلا شبكة وبنسخة workerd ثابتة
const require = createRequire(import.meta.url);
let wranglerBin;
try { wranglerBin = path.join(path.dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js'); }
catch (e) { fail('wrangler غير مثبّت في المشروع — شغّل npm install'); }

let logs = '';
const child = spawn(process.execPath, [
  wranglerBin, 'dev',
  '--config', configPath,
  '--ip', '127.0.0.1',
  '--port', String(PORT),
  '--inspector-port', String(PORT + 1),
  '--persist-to', path.join(tmp, 'state'),
  '--var', 'AUTH_SECRET:' + AUTH_SECRET,
  '--log-level', 'warn',
  '--show-interactive-dev-session', 'false'
], { stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (c) => { logs += c; });
child.stderr.on('data', (c) => { logs += c; });
let exited = null;
child.on('exit', (code) => { exited = code; });

// القتل بالـPID (وشجرته) لا بالاسم، ثم حذف المجلد المؤقت — في كل مسارات الخروج
process.on('exit', () => {
  if (exited === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { child.kill('SIGKILL'); } }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* تجاهل */ }
});

const base = 'http://127.0.0.1:' + PORT;

// الجهوزية = أول استجابة ناجحة للصفحة، وتُستعمل نفسها في الفحص (لا طلب مكرر)
async function waitReadyPage() {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited !== null) fail('wrangler dev خرج قبل الجهوزية (الرمز ' + exited + ')\n' + logs.trim());
    try {
      const res = await fetch(base + '/index.html');
      if (res.ok) return res;
    } catch (e) { /* لم يجهز بعد */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  fail('wrangler dev لم يجهز خلال ' + (READY_TIMEOUT_MS / 1000) + ' ثانية\n' + logs.trim());
}

// عنصر القرار: هل إصدار wrangler المثبّت في المشروع يكفي لفحص compatibilityDate في site/manifest.json؟
try {
  const installedVersion = getInstalledWranglerVersion();
  if (installedVersion < MIN_WRangler_VERSION) {
    console.log('❌ يحتاج فحص الـworkerd إصدار wrangler >= ' + MIN_WRangler_VERSION + '، لكن المثبّت في المشروع هو ' + installedVersion + '.');
    console.log('   رتبّب عنا التحديث في الاعتمادات: يُغيّر الحقل devDependencies.wrangler في package.json إلى "4.170.0" (بدون ^).');
    console.log('   وبعد تحديث الاعتمادات شغّل npm install، ثم أعد تشغيل هذا الفحص ليتسنّى لمحاكي workerd دعم compatibilityDate في site/manifest.json.');
    process.exit(1);
  }
  console.log('✅ إصدار wrangler المثبّت (' + installedVersion + ') يكفي لفحص compatibilityDate في site/manifest.json.');
} catch (e) {
  console.log('❌ لا يمكن قراءة إصدار wrangler المثبّت في المشروع: ' + e.message);
  process.exit(1);
}

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

// 3. الأصول الثابتة
const page = await waitReadyPage();
const pageBody = await page.text();
check('الصفحة الرئيسية تُخدم من site/public (200 html)',
  /text\/html/.test(page.headers.get('content-type') || '') && /<html/i.test(pageBody));

const asset = await fetch(base + '/assets/js/portal-core.js');
const assetBody = await asset.text();
check('أصل داخل assets/ يُخدم كـJavaScript لا كصفحة',
  asset.status === 200 && /javascript/.test(asset.headers.get('content-type') || '') && assetBody.length > 0);

// 4. الـWorker على workerd مع D1 المحلية
const reg = await fetch(base + '/api/register', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-connecting-ip': '127.0.0.9' },
  body: JSON.stringify({
    fullName: 'مواطن فحص الـworkerd',
    username: 'preview.check.user',
    phone: '0550000777',
    email: 'preview.check@example.com',
    address: DEFAULT_DISTRICTS[0],
    password: 'secret123'
  })
});
const regData = await reg.json().catch(() => null);
check('POST /api/register على workerd يعيد 200 ok (' + reg.status + ')',
  reg.status === 200 && regData?.ok === true);
if (reg.status !== 200) console.log('   الرد:', JSON.stringify(regData));

// الأصول لا تبتلع مسارات /api (fallback للصفحة) — ما يثبته workerd وحده
const miss = await fetch(base + '/api/__missing_check');
check('مسار /api مجهول يعيد JSON لا صفحة HTML',
  miss.status === 404 && /json/.test(miss.headers.get('content-type') || ''));

if (failures) console.log('\nسجل wrangler:\n' + logs.trim());
console.log(failures ? '\n' + failures + ' فحص فاشل' : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
