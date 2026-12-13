#!/usr/bin/env node
/* تصفير النسخة التجريبية: يحذف حسابات وطلبات المتجرّبين وصورهم،
   ثم يعيد البيانات التجريبية إلى حالتها الأولى.
   الاستعمال: DEMO_URL=https://site-xxxx-preview.freebuff.site npm run demo:reset
   الرمز يُقرأ من DEMO_RESET_TOKEN أو من الملف .demo-reset-token في جذر المشروع. */
'use strict';

const fs = require('fs');
const path = require('path');

const BASE = String(process.env.DEMO_URL || '').replace(/\/+$/, '');
const TOKEN_FILE = path.join(__dirname, '..', '.demo-reset-token');
const TOKEN = String(process.env.DEMO_RESET_TOKEN || '').trim() ||
  (fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');

if (!BASE) {
  console.error('⛔ ضع عنوان النسخة التجريبية في DEMO_URL');
  process.exit(1);
}
if (!TOKEN) {
  console.error('⛔ لا يوجد رمز تصفير: ضع DEMO_RESET_TOKEN أو أنشئ ملف .demo-reset-token');
  process.exit(1);
}

async function main() {
  const response = await fetch(BASE + '/api/demo/reset', {
    method: 'POST',
    headers: { 'x-demo-token': TOKEN }
  });
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok) {
    console.error('⛔ HTTP ' + response.status + ' — ' + (data.error || 'فشل التصفير'));
    process.exit(1);
  }
  console.log('✅ ' + (data.message || 'تم التصفير'));
  const health = await fetch(BASE + '/api/health').then(function (r) { return r.json(); }).catch(function () { return null; });
  if (health && health.counts) console.log('   ' + JSON.stringify(health.counts));
}

main().catch(function (error) {
  console.error('⛔ ' + error.message);
  process.exit(1);
});
