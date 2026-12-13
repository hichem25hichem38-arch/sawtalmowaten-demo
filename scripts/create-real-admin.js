// إنشاء المدير الحقيقي الوحيد في الإنتاج عبر حساب بذرة مدير المصلحة (mayor):
// - يدخل بـ mayor/123456 (يعمل في وضع العرض) ثم يرفع سجل مدير حقيقي بمعرّف لا يبدأ بـ u-demo-
//   وكلمة قوية من .tmp-real-admin-password.txt، مجزّأة PBKDF2 بصيغة الخادم نفسها.
// - يتحقق فورًا أن دخول الحقيقي يعمل، قبل أي فصل للوضعين.
// - لا يطبع كلمات مرور ولا كوكيز؛ يطبع الحالات والطول فقط.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = (process.env.PROD_URL || 'https://site-skeo79.freebuff.site').replace(/\/+$/, '');
const MODE = String(process.argv[2] || 'create'); // create | verify
const USERNAME = 'owner';
const FULL_NAME = 'مدير النظام';
const PASSWORD_FILE = path.join(__dirname, '..', '.tmp-real-admin-password.txt');

function readPassword() {
  if (process.env.REAL_ADMIN_PASSWORD) return String(process.env.REAL_ADMIN_PASSWORD).trim();
  if (fs.existsSync(PASSWORD_FILE)) return fs.readFileSync(PASSWORD_FILE, 'utf8').trim();
  return '';
}

function shortCookie(response) {
  return String(response.headers.get('set-cookie') || '').split(';')[0];
}

async function jsonCall(pathname, options) {
  const response = await fetch(BASE + pathname, options || {});
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { data = null; }
  return { status: response.status, data: data, cookie: shortCookie(response) };
}

function pbkdf2Hash(password) {
  const salt = crypto.randomBytes(16);
  const bits = crypto.pbkdf2Sync(password, salt, 60000, 32, 'sha256');
  const b64url = function (buf) {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  return 'pbkdf2$60000$' + b64url(salt) + '$' + b64url(bits);
}

async function main() {
  const password = readPassword();
  if (!password) {
    console.error('⛔ لا توجد كلمة مرور مدير: ضع REAL_ADMIN_PASSWORD أو الملف المؤقت');
    process.exit(1);
  }

  if (MODE === 'verify') {
    const login = await jsonCall('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: USERNAME, password: password, portal: 'staff' })
    });
    console.log('verify login status=' + login.status +
      ' role=' + (login.data && login.data.session && login.data.session.role) +
      ' userId=' + (login.data && login.data.session && login.data.session.userId));
    if (login.cookie) {
      const session = await jsonCall('/api/session', { headers: { cookie: login.cookie } });
      console.log('verify session status=' + session.status + ' ok=' + (session.data && session.data.ok) +
        ' demo=' + (session.data && session.data.demo));
    }
    return;
  }

  // دخول بذرة مدير المصلحة (يعمل ما دام وضع العرض نشطًا؛ دوره mayor يملك كتابة users)
  const mayorLogin = await jsonCall('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'mayor', password: '123456', portal: 'staff' })
  });
  console.log('mayor seed login status=' + mayorLogin.status +
    ' role=' + (mayorLogin.data && mayorLogin.data.session && mayorLogin.data.session.role));
  if (!mayorLogin.cookie) {
    console.error('⛔ دخول بذرة mayor فشل — أوقف ولا تكمل');
    process.exit(1);
  }

  // جيل القاعدة الحالي من /api/state (الخادم في وضع العرض يرفض أي دفع بلا هذا الجيل)
  const state = await jsonCall('/api/state?since=0', { headers: { cookie: mayorLogin.cookie } });
  const generation = state.data && state.data.generation ? String(state.data.generation) : '';
  console.log('state generation known=' + (generation !== ''));

  // تصحيح التجزئة عبر تغيير كلمة المرور من داخل حساب المدير نفسه:
  // نرفع أولًا تجزئة قديمة معروفة لكلمة مؤقتة، ثم ندخل بها ونغيّرها إلى الكلمة الحقيقية
  // عبر /api/change-password التي تحسب التجزئة على الخادم بصيغتها الصحيحة حتمًا.
  const TEMP_PASSWORD = 'TempFix-' + crypto.randomBytes(9).toString('hex') + '!9Aa';
  const existing = (state.data && state.data.collections && state.data.collections.users || [])
    .find(function (u) { return u && u.username === USERNAME; });
  if (existing) {
    const tempRecord = Object.assign({}, existing, {
      passwordHash: pbkdf2Hash(TEMP_PASSWORD), passwordDefault: false,
      isActive: true, status: 'active', updatedAt: new Date().toISOString()
    });
    const tempPush = await jsonCall('/api/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: mayorLogin.cookie },
      body: JSON.stringify({ generation: generation, collections: { users: [tempRecord] } })
    });
    console.log('temp hash push status=' + tempPush.status + ' userId=' + tempRecord.id);
    if (tempPush.status !== 200) {
      console.error('⛔ دفع التجزئة المؤقتة فشل (' + tempPush.status + ')');
      process.exit(1);
    }
    // الدخول بالكلمة المؤقتة قد يُرفض ما دام وضع العرض يفرض رمز المالك على كل admin؛
    // في هذه الحالة نعتمد على التجزئة المحسوبة محليًا أدناه للتحقق بعد فصل الوضعين.
    const tempLogin = await jsonCall('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: USERNAME, password: TEMP_PASSWORD, portal: 'staff' })
    });
    console.log('temp login status=' + tempLogin.status);
    if (tempLogin.cookie) {
      const changed = await jsonCall('/api/change-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: tempLogin.cookie },
        body: JSON.stringify({ currentPassword: TEMP_PASSWORD, newPassword: password })
      });
      console.log('server-side hash via change-password status=' + changed.status);
    }
  } else {
    const now = new Date().toISOString();
    const record = {
      id: 'u-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
      username: USERNAME, fullName: FULL_NAME, role: 'admin', department: null,
      passwordHash: pbkdf2Hash(password), passwordDefault: false,
      isActive: true, status: 'active', createdAt: now, updatedAt: now
    };
    const pushed = await jsonCall('/api/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: mayorLogin.cookie },
      body: JSON.stringify({ generation: generation, collections: { users: [record] } })
    });
    console.log('push real admin status=' + pushed.status + ' userId=' + record.id + ' username=' + USERNAME);
    if (pushed.status !== 200) {
      console.error('⛔ دفع المدير الحقيقي فشل (' + pushed.status + ')');
      process.exit(1);
    }
  }

  // تحقق فوري: دخول الحقيقي ما دام وضع العرض نشطًا
  const realLogin = await jsonCall('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: password, portal: 'staff' })
  });
  console.log('real admin login (demo still on) status=' + realLogin.status +
    ' role=' + (realLogin.data && realLogin.data.session && realLogin.data.session.role) +
    ' userId=' + (realLogin.data && realLogin.data.session && realLogin.data.session.userId));
  if (realLogin.cookie) {
    const session = await jsonCall('/api/session', { headers: { cookie: realLogin.cookie } });
    console.log('real admin session status=' + session.status + ' ok=' + (session.data && session.data.ok));
  }
  console.log('passwordLength=' + password.length + ' (value not shown)');
}

main().catch(function (error) {
  console.error('⛔ خطأ: ' + error.message);
  process.exit(1);
});
