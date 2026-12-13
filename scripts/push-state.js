#!/usr/bin/env node
/* يرفع حالة الخادم المحلي (data/db.json) إلى المنصة السحابية.
   الاستخدام: node scripts/push-state.js https://your-site.example [username] [password]
   (بدون وسيط = استخدام الرابط المحلي http://localhost:8080 بدون مصادقة)
   على السحابة يلزم حساب إداري لأن /api/push محمي بجلسة. */
'use strict';

const fs = require('fs');
const path = require('path');

const BASE = (process.argv[2] || 'http://localhost:8080').replace(/\/+$/, '');
const USER = process.argv[3] || process.env.SAWT_USER || 'admin';
const PASS = process.argv[4] || process.env.SAWT_PASS || '123456';
const DB_FILE = path.join(__dirname, '..', 'data', 'db.json');
const CHUNK = 40;

async function login() {
  const response = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS, portal: 'staff' })
  });
  if (response.status === 404) return null; // خادم محلي قديم بلا مصادقة
  if (!response.ok) {
    throw new Error('تعذر تسجيل الدخول: HTTP ' + response.status + ' — ' + (await response.text()));
  }
  const cookie = response.headers.get('set-cookie') || '';
  const pair = cookie.split(';')[0];
  if (!pair) throw new Error('لم يصل كوكي الجلسة من الخادم');
  return pair;
}

async function main() {
  let db;
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    console.error('⛔ لا توجد حالة محلية في ' + DB_FILE);
    process.exit(1);
  }

  const cookie = await login();
  if (cookie) console.log('🔐 سجّل الدخول كـ ' + USER);
  else console.log('⚠️ الخادم لا يدعم المصادقة (محلي) — رفع بدون جلسة');

  const collections = db.collections || {};
  const names = Object.keys(collections);
  let total = 0;

  for (const name of names) {
    const list = (collections[name] || []).filter((record) => record && record.id);
    for (let i = 0; i < list.length; i += CHUNK) {
      const slice = list.slice(i, i + CHUNK);
      const headers = { 'Content-Type': 'application/json' };
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(BASE + '/api/push', {
        method: 'POST',
        headers,
        body: JSON.stringify({ collections: { [name]: slice } })
      });
      if (!response.ok) {
        console.error('⛔ فشل رفع ' + name + ': HTTP ' + response.status + ' — ' + (await response.text()));
        process.exit(1);
      }
      total += slice.length;
      const result = await response.json();
      console.log('↑ ' + name + ': ' + slice.length + ' سجلًا' + (result.skipped ? ' — تجاهل الخادم ' + result.skipped + ' غير مصرّح' : ''));
    }
  }

  const health = await fetch(BASE + '/api/health').then((r) => r.json());
  console.log('✅ تم رفع ' + total + ' سجلًا إلى ' + BASE);
  console.log('   rev=' + health.rev + ' ' + JSON.stringify(health.counts));
}

main().catch((error) => {
  console.error('⛔ خطأ: ' + error.message);
  process.exit(1);
});
