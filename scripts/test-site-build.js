/* فحص مخرج البناء (site/) لا مصدره: يُستورد site/worker.js بعد `npm run build:site`
   ويخدم /api/register على القاعدة الوهمية المشتركة، ويرفض مخرجًا قديمًا لا يطابق المصدر.
   إن كان site/ غير مبني أصلًا فالرسالة تقول ذلك صراحةً بدل خطأ Node خام. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_DISTRICTS } from '../workers/api.js';
import { createFakeDb } from './fake-d1.js';
import { toWorkerModule } from './deploy-worker-transform.js';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const WORKER = path.join(SITE, 'worker.js');
const MANIFEST = path.join(SITE, 'manifest.json');
const SOURCE = path.join(SITE, '..', 'workers', 'api.js');

function fail(message) {
  console.log('❌', message);
  console.log('\n1 فحص فاشل');
  process.exit(1);
}

// حارس البداية: لا فحص، بل رسالة صريحة تمنع خطأ fs/import الخام
if (!fs.existsSync(WORKER) || !fs.existsSync(MANIFEST)) {
  fail('site/ غير مبني (ينقص ' + (fs.existsSync(WORKER) ? 'manifest.json' : 'worker.js') +
    ') — شغّل npm run build:site أولًا');
}

const manifest = (function () {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')); }
  catch (e) { return fail('site/manifest.json غير قابل للقراءة: ' + e.message); }
})();

const mod = await import(pathToFileURL(WORKER).href)
  .catch(function (e) { return fail('site/worker.js لا يُستورد: ' + e.message); });
const worker = mod.default;

const db = createFakeDb();
const env = { DB: db, AUTH_SECRET: 'test-auth-secret-1234567890' };

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

check('site/worker.js مطابق لمصدره بعد التحويلة (لا مخرج قديم)',
  fs.readFileSync(WORKER, 'utf8') === toWorkerModule(fs.readFileSync(SOURCE, 'utf8')));
check('site/manifest.json يشير إلى worker.js نفسه',
  manifest.entrypoint === 'worker.js' &&
  Array.isArray(manifest.modules) &&
  manifest.modules[0].path === './worker.js');

const account = {
  fullName: 'مواطن مخرج البناء',
  username: 'build.output.test',
  phone: '0550000999',
  email: 'build.output@example.com',
  address: DEFAULT_DISTRICTS[0],
  password: 'secret123'
};
const res = await worker.fetch(new Request('http://localhost/api/register', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.9.0.1' },
  body: JSON.stringify(account)
}), env, {});
const data = await res.json().catch(function () { return null; });

check('POST /api/register من site/worker.js يعيد 200 ok (' + res.status + ')',
  res.status === 200 && !!data && data.ok === true);
if (res.status !== 200) console.log('   الرد:', JSON.stringify(data));

const citizen = db.records
  .filter(function (r) { return r.collection === 'citizens'; })
  .map(function (r) { return JSON.parse(r.data); })
  .filter(function (c) { return c.email === account.email; })[0] || null;
check('المواطن كُتب في القاعدة الوهمية عبر المخرج', !!citizen);

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
