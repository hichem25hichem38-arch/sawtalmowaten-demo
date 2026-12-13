#!/usr/bin/env node
/* يبني مجلد site/ الجاهز للنشر السحابي:
   site/worker.js + site/manifest.json + site/public/<الصفحات والأصول> */
'use strict';

const fs = require('fs');
const path = require('path');
const { toWorkerModule } = require('./deploy-worker-transform.js');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'site');
const PUB = path.join(OUT, 'public');
const PAGES = ['index.html', 'citizen.html', 'employee.html', 'guide.html'];
// ملفات التطبيق القابل للتثبيت: Service Worker في الجذر + بيانا التثبيت + الأيقونات
const APP_FILES = ['sw.js', 'app-citizen.webmanifest', 'app-employee.webmanifest'];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(PUB, { recursive: true });

PAGES.forEach((file) => {
  fs.copyFileSync(path.join(ROOT, file), path.join(PUB, file));
});

fs.cpSync(path.join(ROOT, 'assets'), path.join(PUB, 'assets'), { recursive: true });
fs.cpSync(path.join(ROOT, 'icons'), path.join(PUB, 'icons'), { recursive: true });
APP_FILES.forEach((file) => {
  fs.copyFileSync(path.join(ROOT, file), path.join(PUB, file));
});
// الـWorker يُنشر بلا تصديرات مسمّاة: workerd يرفض غير الـdefault (انظر التحويلة)
fs.writeFileSync(
  path.join(OUT, 'worker.js'),
  toWorkerModule(fs.readFileSync(path.join(ROOT, 'workers', 'api.js'), 'utf8'))
);

const manifest = {
  entrypoint: 'worker.js',
  compatibilityDate: '2026-11-01',
  modules: [{ name: 'worker.js', type: 'esm', path: './worker.js' }],
  assetsDirectory: './public'
};

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});
const files = walk(PUB);
const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);

console.log('✅ site/ جاهز — ' + files.length + ' ملفًا، ' + (bytes / 1024).toFixed(0) + ' KB');
files.forEach((file) => console.log('   ' + path.relative(OUT, file).replace(/\\/g, '/')));
